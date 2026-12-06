import { DlsiteRouter, isGeoblockRedirect } from "./proxy/router.js";
import { ProxyPool, isProbeResponseUnblocked } from "./proxy/pool.js";
import { proxyKey } from "./proxy/sources.js";
import { filterSafeCookies, upgradeHttpToHttps } from "./proxy/security.js";

const STORAGE_KEY_CONFIG = "dlsite_config_v1";

export const DEFAULT_CONFIG = {
  enabled: true,
  mode: "auto", // "auto" | "always"
  showToast: true,
  probeTimeoutMs: 4500,
  probeConcurrency: 12,
  probeProductId: "RJ265004",
  maxRetries: 2,
  passLoginCookies: false,
  customProxy: ""
};

let config = { ...DEFAULT_CONFIG };
let bypassCount = 0;
/** @type {Map<string, object>} requestId -> proxy used */
const proxiedRequests = new Map();

const MAX_LOGS = 500;
const MAX_PROXY_FAILOVERS = 3;
const RACE_SWITCH_GRACE_MS = 1500;
const PAGE_LOAD_TIMEOUT_MS = 20000;
const logs = [];
let logSeq = 0;
/** @type {Map<string, number>} normalizedUrl -> consecutive network/proxy failover count */
const failoverCounts = new Map();
/** @type {Map<string, { tabId: number, url: string, startAt: number, switched: boolean, timeoutId: any }>} */
const pendingMainFrames = new Map();
/** @type {Set<number>} Tabs just switched by background proxy race */
const raceSwitchedTabs = new Set();

function pushLog(category, level, message, detail = "", resourceType = "") {
  logs.push({
    id: ++logSeq,
    ts: new Date().toISOString(),
    category, // "probe" | "proxy" | "direct" | "system"
    level,    // "info" | "ok" | "warn" | "error"
    resourceType,
    message,
    detail
  });
  if (logs.length > MAX_LOGS) {
    logs.splice(0, logs.length - MAX_LOGS);
  }
}

function isDlsiteDomain(url) {
  return /^https?:\/\/([^/]+\.)?dlsite\.(com|jp)(\/|$)/i.test(url || "");
}

const getConfig = () => config;

let router;

const pool = new ProxyPool({
  storage: browser.storage.local,
  getConfig,
  probeFn: async (proxy, probeUrl, timeoutMs, productId) => {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const proxyLabel = `${proxy.type}://${proxy.host}:${proxy.port}`;
    pushLog("probe", "info", proxyLabel, `probing (${proxy.source || "memory"})`, "probe");
    router.setProbeOverride(probeUrl, proxy);
    try {
      const res = await fetch(probeUrl, {
        signal: controller.signal,
        cache: "no-store",
        credentials: "omit"
      });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        pushLog("probe", "warn", proxyLabel, `HTTP ${res.status} (${latencyMs}ms)`, "probe");
        return { ok: false, latencyMs, reason: `HTTP ${res.status}` };
      }
      const text = await res.text();
      const unblocked = isProbeResponseUnblocked(text, productId);
      pushLog(
        "probe",
        unblocked ? "ok" : "warn",
        proxyLabel,
        `${unblocked ? "UNBLOCKED" : "GEOBLOCKED"} (${latencyMs}ms)`,
        "probe"
      );
      return {
        ok: unblocked,
        latencyMs,
        reason: unblocked ? "ok" : "geoblocked"
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      pushLog("probe", "error", proxyLabel, `${err.message} (${latencyMs}ms)`, "probe");
      return { ok: false, latencyMs, reason: err.message };
    } finally {
      clearTimeout(timer);
      router.clearProbeOverride(probeUrl);
    }
  }
});

router = new DlsiteRouter({ pool, getConfig });

async function loadConfig() {
  try {
    const data = await browser.storage.local.get(STORAGE_KEY_CONFIG);
    if (data?.[STORAGE_KEY_CONFIG]) {
      config = { ...DEFAULT_CONFIG, ...data[STORAGE_KEY_CONFIG] };
    }
  } catch {
    // Use defaults
  }
}

async function saveConfig(patch) {
  config = { ...config, ...patch };
  try {
    await browser.storage.local.set({ [STORAGE_KEY_CONFIG]: config });
  } catch {
    // Ignore storage errors
  }
}

function buildRaceUrl(url, nonce) {
  try {
    const u = new URL(url);
    u.searchParams.set("_pt_race", nonce);
    return u.toString();
  } catch {
    return `${url}${url.includes("?") ? "&" : "?"}_pt_race=${nonce}`;
  }
}

async function raceRememberedProxies(details, activeProxy) {
  if (
    details.type !== "main_frame" ||
    typeof details.tabId !== "number" ||
    details.tabId < 0 ||
    config.customProxy?.trim()
  ) {
    return;
  }
  if (raceSwitchedTabs.delete(details.tabId)) {
    return;
  }

  const activeKey = proxyKey(activeProxy);
  const candidates = pool
    ._getSortedMemoryEntries()
    .filter((p) => proxyKey(p) !== activeKey && !pool.isInCooldown(p))
    .slice(0, 8);

  if (candidates.length === 0) {
    return;
  }

  const timeoutMs = PAGE_LOAD_TIMEOUT_MS;
  const controller = new AbortController();
  let winnerFound = false;

  await Promise.allSettled(
    candidates.map(async (candidate, i) => {
      const nonce = `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;
      const raceUrl = buildRaceUrl(details.url, nonce);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const start = Date.now();
      router.setProbeOverride(raceUrl, candidate);
      try {
        const res = await fetch(raceUrl, {
          signal: controller.signal,
          cache: "no-store",
          credentials: "omit",
          redirect: "manual"
        });
        const latencyMs = Date.now() - start;
        const loc = res.headers.get("location") || "";
        const blockedRedirect = isGeoblockRedirect(details.url, res.status, loc);
        if (!res.ok || blockedRedirect) {
          return;
        }
        if (winnerFound) {
          return;
        }
        winnerFound = true;
        controller.abort();
        await pool.markSuccess(candidate, latencyMs);

        const pending = pendingMainFrames.get(details.requestId);
        if (!pending || pending.switched) {
          return;
        }
        const elapsed = Date.now() - pending.startAt;
        if (elapsed < RACE_SWITCH_GRACE_MS) {
          await new Promise((r) => setTimeout(r, RACE_SWITCH_GRACE_MS - elapsed));
        }
        const stillPending = pendingMainFrames.get(details.requestId);
        if (stillPending && !stillPending.switched) {
          stillPending.switched = true;
          clearTimeout(stillPending.timeoutId);
          pendingMainFrames.delete(details.requestId);
          raceSwitchedTabs.add(details.tabId);
          pushLog(
            "proxy",
            "info",
            details.url,
            `switching to faster remembered proxy ${candidate.type}://${candidate.host}:${candidate.port} (${latencyMs}ms)`,
            details.type
          );
          browser.tabs.update(details.tabId, { url: details.url }).catch(() => {});
        }
      } catch {
        // Ignore aborted or failed race candidate
      } finally {
        clearTimeout(timer);
        router.clearProbeOverride(raceUrl);
      }
    })
  );
}

// Register Firefox proxy listener
browser.proxy.onRequest.addListener(
  async (details) => {
    if (
      config.enabled &&
      config.mode === "always" &&
      !config.customProxy?.trim() &&
      !router.probeOverrides.has(details.url) &&
      isDlsiteDomain(details.url) &&
      !pool.getActiveProxy()
    ) {
      await pool.ensureActiveProxy();
    }
    const decision = router.handleProxyRequest(details);
    if (isDlsiteDomain(details.url) && !router.probeOverrides.has(details.url)) {
      if (decision && decision.type !== "direct") {
        const proxyEntry = {
          type: decision.type === "socks" ? "socks5" : decision.type,
          host: decision.host,
          port: decision.port
        };
        if (details.requestId) {
          proxiedRequests.set(details.requestId, proxyEntry);
          if (details.type === "main_frame" && typeof details.tabId === "number" && details.tabId >= 0) {
            const timeoutId = setTimeout(async () => {
              const pending = pendingMainFrames.get(details.requestId);
              if (!pending || pending.switched) return;
              pending.switched = true;
              pendingMainFrames.delete(details.requestId);
              proxiedRequests.delete(details.requestId);

              const proxyLabel = `${proxyEntry.type}://${proxyEntry.host}:${proxyEntry.port}`;
              pushLog("probe", "error", proxyLabel, `page load timed out after ${PAGE_LOAD_TIMEOUT_MS}ms`, details.type);
              await pool.markFailed(proxyEntry);

              const failovers = (failoverCounts.get(details.url) || 0) + 1;
              failoverCounts.set(details.url, failovers);
              if (failovers > MAX_PROXY_FAILOVERS) {
                pushLog("probe", "warn", details.url, `max proxy failovers (${MAX_PROXY_FAILOVERS}) reached`, details.type);
                browser.tabs.sendMessage(details.tabId, { type: "PROXY_FAILED" }).catch(() => {});
                return;
              }

              const nextProxy = await pool.ensureActiveProxy();
              if (nextProxy) {
                pushLog("probe", "info", `${nextProxy.type}://${nextProxy.host}:${nextProxy.port}`, `timed out, failing over (${failovers}/${MAX_PROXY_FAILOVERS}) & reloading tab`, details.type);
                router.markTabProxied(details.tabId, details.url);
                browser.tabs.update(details.tabId, { url: details.url }).catch(() => {});
              } else {
                pushLog("probe", "warn", details.url, "no backup JP proxy available", details.type);
                browser.tabs.sendMessage(details.tabId, { type: "PROXY_FAILED" }).catch(() => {});
              }
            }, PAGE_LOAD_TIMEOUT_MS);

            pendingMainFrames.set(details.requestId, {
              tabId: details.tabId,
              url: details.url,
              startAt: Date.now(),
              switched: false,
              timeoutId
            });
            raceRememberedProxies(details, proxyEntry).catch(() => {});
          }
        }
        pushLog(
          "proxy",
          "ok",
          details.url,
          `via ${decision.type}://${decision.host}:${decision.port}`,
          details.type
        );
      } else {
        pushLog(
          "direct",
          "info",
          details.url,
          config.enabled ? "excluded or not blocked" : "extension disabled",
          details.type
        );
      }
    }
    return decision;
  },
  { urls: ["<all_urls>"] }
);

browser.proxy.onError.addListener(async (error) => {
  console.warn("[DLSitePassthrough] Proxy error:", error?.message || error);
  const active = pool.getActiveProxy();
  pushLog("probe", "error", `Runtime proxy error: ${error?.message || error}`, active ? `${active.host}:${active.port}` : "", "probe");
  if (active) {
    await pool.markFailed(active);
  }
});

browser.webRequest.onBeforeRequest.addListener(
  (details) => {
    const upgraded = upgradeHttpToHttps(details.url);
    if (upgraded) {
      return { redirectUrl: upgraded };
    }
  },
  { urls: ["http://www.dlsite.com/*"] },
  ["blocking"]
);

browser.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (
      config.passLoginCookies ||
      !proxiedRequests.has(details.requestId) ||
      !Array.isArray(details.requestHeaders)
    ) {
      return;
    }
    const headers = [];
    for (const h of details.requestHeaders) {
      if (h.name.toLowerCase() === "cookie") {
        const filtered = filterSafeCookies(h.value);
        if (filtered) {
          headers.push({ name: h.name, value: filtered });
        }
      } else {
        headers.push(h);
      }
    }
    return { requestHeaders: headers };
  },
  { urls: ["https://www.dlsite.com/*"] },
  ["blocking", "requestHeaders"]
);

browser.webRequest.onHeadersReceived.addListener(
  async (details) => {
    const headers = Array.isArray(details.responseHeaders) ? details.responseHeaders : [];
    const wasProxied = proxiedRequests.has(details.requestId);

    // Intercept server-side geoblock redirects (e.g. /aix/work/... -> 302 /home/)
    if (
      config.enabled &&
      details.type === "main_frame" &&
      !router.probeOverrides.has(details.url)
    ) {
      const locHeader = headers.find((h) => h.name.toLowerCase() === "location");
      if (locHeader && isGeoblockRedirect(details.url, details.statusCode, locHeader.value)) {
        pushLog(
          "proxy",
          "info",
          details.url,
          `geoblock redirect (${details.statusCode} -> ${locHeader.value}) detected`,
          details.type
        );
        const attempt = router.incrementRetry(details.url);
        if (wasProxied) {
          const failedProxy = proxiedRequests.get(details.requestId);
          proxiedRequests.delete(details.requestId);
          if (failedProxy) {
            await pool.markFailed(failedProxy);
          }
        }
        if (attempt <= (config.maxRetries ?? 2)) {
          const active = await pool.ensureActiveProxy();
          if (active || config.customProxy?.trim()) {
            router.markTabProxied(details.tabId, details.url);
            pushLog(
              "proxy",
              "info",
              details.url,
              `reloading via JP proxy (${active ? `${active.type}://${active.host}:${active.port}` : "custom"})`,
              details.type
            );
            if (typeof details.tabId === "number" && details.tabId >= 0) {
              const pending = pendingMainFrames.get(details.requestId);
              if (pending) {
                clearTimeout(pending.timeoutId);
                pendingMainFrames.delete(details.requestId);
              }
              browser.tabs.update(details.tabId, { url: details.url }).catch(() => {});
              return { cancel: true };
            }
            return { redirectUrl: details.url };
          }
          pushLog("proxy", "warn", details.url, "no working JP proxy available for redirect retry", details.type);
        }
      }
    }

    if (!wasProxied || !Array.isArray(details.responseHeaders)) {
      return;
    }
    const responseHeaders = details.responseHeaders.filter(
      (h) => h.name.toLowerCase() !== "set-cookie"
    );
    return { responseHeaders };
  },
  { urls: ["https://www.dlsite.com/*"] },
  ["blocking", "responseHeaders"]
);

browser.webRequest.onCompleted.addListener(
  (details) => {
    proxiedRequests.delete(details.requestId);
    const pending = pendingMainFrames.get(details.requestId);
    if (pending) {
      clearTimeout(pending.timeoutId);
      pendingMainFrames.delete(details.requestId);
    }
    if (details.type === "main_frame") {
      failoverCounts.delete(details.url);
    }
  },
  { urls: ["*://www.dlsite.com/*"] }
);

browser.webRequest.onErrorOccurred.addListener(
  async (details) => {
    const failedProxy = proxiedRequests.get(details.requestId);
    proxiedRequests.delete(details.requestId);
    const pending = pendingMainFrames.get(details.requestId);
    if (pending) {
      clearTimeout(pending.timeoutId);
      pendingMainFrames.delete(details.requestId);
    }
    if (!failedProxy || router.probeOverrides.has(details.url)) {
      return;
    }

    const proxyLabel = `${failedProxy.type}://${failedProxy.host}:${failedProxy.port}`;
    pushLog("probe", "error", proxyLabel, `request failed: ${details.error}`, details.type);

    await pool.markFailed(failedProxy);

    if (details.type !== "main_frame" || details.tabId < 0) {
      return;
    }

    const failovers = (failoverCounts.get(details.url) || 0) + 1;
    failoverCounts.set(details.url, failovers);

    if (failovers > MAX_PROXY_FAILOVERS) {
      pushLog("probe", "warn", details.url, `max proxy failovers (${MAX_PROXY_FAILOVERS}) reached`, details.type);
      browser.tabs.sendMessage(details.tabId, { type: "PROXY_FAILED" }).catch(() => {});
      return;
    }

    const nextProxy = await pool.ensureActiveProxy();
    if (nextProxy) {
      pushLog("probe", "info", `${nextProxy.type}://${nextProxy.host}:${nextProxy.port}`, `failing over (${failovers}/${MAX_PROXY_FAILOVERS}) & reloading tab`, details.type);
      router.markTabProxied(details.tabId, details.url);
      browser.tabs.update(details.tabId, { url: details.url }).catch(() => {});
    } else {
      pushLog("probe", "warn", details.url, "no backup JP proxy available", details.type);
      browser.tabs.sendMessage(details.tabId, { type: "PROXY_FAILED" }).catch(() => {});
    }
  },
  { urls: ["*://www.dlsite.com/*"] }
);

browser.tabs.onRemoved.addListener((tabId) => {
  router.clearTab(tabId);
});

browser.runtime.onMessage.addListener((msg, sender) => {
  return handleMessage(msg, sender);
});

async function handleMessage(msg, sender) {
  if (!msg || !msg.type) return;

  switch (msg.type) {
    case "GET_STATUS": {
      return {
        config,
        pool: pool.getStatus(),
        bypassCount
      };
    }

    case "GET_LOGS": {
      const sinceId = Number(msg.sinceId) || 0;
      return {
        logs: sinceId > 0 ? logs.filter((l) => l.id > sinceId) : logs,
        pool: pool.getStatus()
      };
    }

    case "CLEAR_LOGS": {
      logs.length = 0;
      return { ok: true };
    }

    case "UPDATE_CONFIG": {
      await saveConfig(msg.patch || {});
      return { config, pool: pool.getStatus() };
    }

    case "REFRESH_PROXIES": {
      await pool.ensureActiveProxy({ forceRefresh: true });
      return { config, pool: pool.getStatus() };
    }

    case "CLEAR_MEMORY": {
      await pool.clearMemory();
      return { config, pool: pool.getStatus() };
    }

    case "BLOCK_DETECTED": {
      if (!config.enabled) {
        return { action: "disabled" };
      }
      const tabId = sender?.tab?.id;
      const url = msg.url || sender?.tab?.url;
      const attempt = router.incrementRetry(url);

      // If we already tried proxying and it still showed the restricted/error page,
      // the current proxy is either non-JP or blocked -> mark it failed so we rotate.
      if (attempt > 1 || (typeof tabId === "number" && router.proxiedTabs.has(tabId))) {
        const current = pool.getActiveProxy();
        if (current) {
          await pool.markFailed(current);
        }
      }

      if (attempt > (config.maxRetries ?? 2)) {
        return { action: "exhausted", attempt };
      }

      const active = await pool.ensureActiveProxy();
      if (!active && !config.customProxy?.trim()) {
        return { action: "no_proxy", attempt };
      }

      router.markTabProxied(tabId, url);
      return {
        action: "reload",
        attempt,
        proxy: active || { type: "custom", host: config.customProxy, port: "" }
      };
    }

    case "UNBLOCKED_LOADED": {
      const tabId = sender?.tab?.id;
      const url = msg.url || sender?.tab?.url;
      const wasProxied = router.proxiedTabs.has(tabId) || config.mode === "always";
      router.resetRetry(url);
      if (msg.loginRequired && !config.passLoginCookies) {
        router.unmarkTabProxied(tabId, url);
        return { ok: true, wasProxied };
      }
      if (wasProxied) {
        bypassCount += 1;
        const active = pool.getActiveProxy();
        if (active) {
          await pool.markSuccess(active);
        }
      }
      return { ok: true, wasProxied };
    }

    case "RETRY_URL": {
      const tabId = sender?.tab?.id;
      const url = msg.url || sender?.tab?.url;
      router.resetRetry(url);
      const current = pool.getActiveProxy();
      if (current) await pool.markFailed(current);
      const active = await pool.ensureActiveProxy({ forceRefresh: true });
      if (!active) return { action: "no_proxy" };
      router.markTabProxied(tabId, url);
      return { action: "reload", proxy: active };
    }

    default:
      return;
  }
}

// Startup initialization: load saved config & proxy memory only (no network requests until DLSite is accessed)
(async () => {
  await loadConfig();
  await pool.init();
})();
