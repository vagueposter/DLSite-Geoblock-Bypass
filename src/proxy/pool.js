import { fetchAllJpProxies, proxyKey } from "./sources.js";

const STORAGE_KEY_MEMORY = "dlsite_proxy_memory_v1";
const STORAGE_KEY_SOURCES = "dlsite_source_stats_v1";
const MAX_REMEMBERED = 30;
const COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Checks whether a DLSite product/info/ajax JSON response is unblocked.
 * Blocked IPs return `[]`; unblocked JP IPs return an object keyed by product ID.
 * @param {string} text
 * @param {string} productId
 * @returns {boolean}
 */
export function isProbeResponseUnblocked(text, productId) {
  if (!text) return false;
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return false;
    return Boolean(parsed && typeof parsed === "object" && parsed[productId]);
  } catch {
    return false;
  }
}

export class ProxyPool {
  /**
   * @param {object} opts
   * @param {object} opts.storage - browser.storage.local compatible { get, set }
   * @param {function} opts.getConfig - returns current extension config
   * @param {function} [opts.probeFn] - async (proxy, probeUrl, timeoutMs) => { ok, latencyMs, reason }
   * @param {function} [opts.fetchSourcesFn] - async () => { proxies, sourceStats }
   */
  constructor({ storage, getConfig, probeFn, fetchSourcesFn }) {
    this.storage = storage;
    this.getConfig = getConfig;
    this.probeFn = probeFn;
    this.fetchSourcesFn = fetchSourcesFn || (() => fetchAllJpProxies());

    /** @type {Map<string, object>} Remembered proxies that worked previously */
    this.memory = new Map();
    /** @type {Array<object>} Currently verified & ready proxies, ordered best-first */
    this.verified = [];
    /** @type {Map<string, number>} key -> cooldownUntil epoch ms */
    this.cooldowns = new Map();
    /** @type {Array<object>} Last fetched source stats */
    this.sourceStats = [];
    /** @type {Promise<void> | null} */
    this._replenishPromise = null;
    this.lastUpdatedAt = null;
  }

  async init() {
    if (!this.storage) return;
    try {
      const data = await this.storage.get([STORAGE_KEY_MEMORY, STORAGE_KEY_SOURCES]);
      const saved = Array.isArray(data?.[STORAGE_KEY_MEMORY]) ? data[STORAGE_KEY_MEMORY] : [];
      for (const entry of saved) {
        if (entry?.host && entry?.port && entry?.type) {
          this.memory.set(proxyKey(entry), entry);
        }
      }
      if (Array.isArray(data?.[STORAGE_KEY_SOURCES])) {
        this.sourceStats = data[STORAGE_KEY_SOURCES];
      }
      // Pre-populate verified list with remembered proxies (sorted by recency & successCount)
      // so the first request can try remembered proxies immediately without waiting for a full scan.
      this.verified = this._getSortedMemoryEntries().filter((p) => !this.isInCooldown(p));
    } catch {
      // Ignore storage read errors on startup
    }
  }

  _getSortedMemoryEntries() {
    return Array.from(this.memory.values()).sort((a, b) => {
      const scoreA = (a.successCount || 0) * 10 - (a.failCount || 0) * 15;
      const scoreB = (b.successCount || 0) * 10 - (b.failCount || 0) * 15;
      if (scoreA !== scoreB) return scoreB - scoreA;
      const latA = a.lastLatencyMs ?? 99999;
      const latB = b.lastLatencyMs ?? 99999;
      if (latA !== latB) return latA - latB;
      return (b.lastSuccessAt || 0) - (a.lastSuccessAt || 0);
    });
  }

  async _saveMemory() {
    if (!this.storage) return;
    try {
      const sorted = this._getSortedMemoryEntries().slice(0, MAX_REMEMBERED);
      this.memory = new Map(sorted.map((p) => [proxyKey(p), p]));
      await this.storage.set({ [STORAGE_KEY_MEMORY]: sorted });
    } catch {
      // Ignore storage write errors
    }
  }

  isInCooldown(proxy) {
    const until = this.cooldowns.get(proxyKey(proxy));
    if (!until) return false;
    if (Date.now() >= until) {
      this.cooldowns.delete(proxyKey(proxy));
      return false;
    }
    return true;
  }

  getActiveProxy() {
    for (const p of this.verified) {
      if (!this.isInCooldown(p)) {
        return p;
      }
    }
    return null;
  }

  /**
   * Marks a proxy as having succeeded on a real request or probe.
   */
  async markSuccess(proxy, latencyMs = null) {
    if (!proxy) return;
    const key = proxyKey(proxy);
    this.cooldowns.delete(key);
    const existing = this.memory.get(key) || { ...proxy, successCount: 0, failCount: 0 };
    const updated = {
      ...existing,
      ...proxy,
      successCount: (existing.successCount || 0) + 1,
      failCount: Math.max(0, (existing.failCount || 0) - 1),
      lastSuccessAt: Date.now(),
      lastLatencyMs: latencyMs ?? existing.lastLatencyMs ?? null
    };
    this.memory.set(key, updated);

    if (!this.verified.some((v) => proxyKey(v) === key)) {
      this.verified.push(updated);
    } else {
      this.verified = this.verified.map((v) => (proxyKey(v) === key ? updated : v));
    }
    this.verified.sort((a, b) => {
      const scoreA = (a.successCount || 0) * 10 - (a.failCount || 0) * 15;
      const scoreB = (b.successCount || 0) * 10 - (b.failCount || 0) * 15;
      if (scoreA !== scoreB) return scoreB - scoreA;
      return (a.lastLatencyMs ?? 99999) - (b.lastLatencyMs ?? 99999);
    });
    await this._saveMemory();
  }

  /**
   * Marks a proxy as failed and promotes the next verified proxy.
   * Returns the new active proxy (if any).
   */
  async markFailed(proxy) {
    if (!proxy) return this.getActiveProxy();
    const key = proxyKey(proxy);
    this.cooldowns.set(key, Date.now() + COOLDOWN_MS);
    this.verified = this.verified.filter((v) => proxyKey(v) !== key);

    const existing = this.memory.get(key);
    if (existing) {
      existing.failCount = (existing.failCount || 0) + 1;
      if (existing.failCount >= 5 && existing.successCount <= 1) {
        this.memory.delete(key);
      } else {
        this.memory.set(key, existing);
      }
      await this._saveMemory();
    }

    return this.getActiveProxy();
  }

  /**
   * Ensures at least one verified proxy is available; if not, probes memory + fresh sources.
   */
  async ensureActiveProxy({ forceRefresh = false } = {}) {
    if (!forceRefresh) {
      const current = this.getActiveProxy();
      if (current) {
        this.warmBackupInBackground();
        return current;
      }
    }
    await this.replenish({ forceRefresh });
    return this.getActiveProxy();
  }

  /**
   * If fewer than 2 verified proxies are ready, probes in the background
   * so a fast fallback is ready if the active proxy fails mid-request.
   */
  warmBackupInBackground(minReady = 2) {
    const readyCount = this.verified.filter((p) => !this.isInCooldown(p)).length;
    if (readyCount >= minReady || this._replenishPromise) {
      return;
    }
    this.replenish({ forceRefresh: false }).catch(() => {});
  }

  async replenish({ forceRefresh = false } = {}) {
    if (this._replenishPromise) {
      return this._replenishPromise;
    }
    this._replenishPromise = this._doReplenish(forceRefresh).finally(() => {
      this._replenishPromise = null;
    });
    return this._replenishPromise;
  }

  async _doReplenish(forceRefresh) {
    const config = this.getConfig();
    const targetCount = 3;
    const concurrency = Math.max(2, Math.min(15, config.probeConcurrency || 12));
    const timeoutMs = Math.max(1000, config.probeTimeoutMs || 4500);
    const productId = config.probeProductId || "RJ265004";

    if (forceRefresh) {
      this.verified = [];
      this.cooldowns.clear();
    }

    // 1. Probe remembered proxies first (unless already verified in this session)
    const remembered = this._getSortedMemoryEntries().filter((p) => !this.isInCooldown(p));
    if (remembered.length > 0 && this.probeFn) {
      await this._probeBatch(remembered, targetCount, concurrency, timeoutMs, productId);
      if (this.verified.length >= targetCount && !forceRefresh) {
        this.lastUpdatedAt = Date.now();
        return;
      }
    }

    // 2. Fetch fresh JP proxies from all public sources
    const { proxies, sourceStats } = await this.fetchSourcesFn();
    this.sourceStats = sourceStats;
    this.lastUpdatedAt = Date.now();
    if (this.storage && Array.isArray(sourceStats)) {
      this.storage.set({ [STORAGE_KEY_SOURCES]: sourceStats }).catch(() => {});
    }

    const seen = new Set(remembered.map(proxyKey));
    const fresh = proxies.filter((p) => !seen.has(proxyKey(p)) && !this.isInCooldown(p));

    if (this.probeFn && fresh.length > 0) {
      await this._probeBatch(fresh.slice(0, 250), targetCount, concurrency, timeoutMs, productId);
    }
  }

  async _probeBatch(candidates, targetCount, concurrency, timeoutMs, productId) {
    let idx = 0;
    const worker = async () => {
      while (idx < candidates.length && this.verified.length < targetCount) {
        const candidate = candidates[idx++];
        const nonce = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const probeUrl = `https://www.dlsite.com/maniax/product/info/ajax?product_id=${encodeURIComponent(productId)}&_probe=${nonce}`;
        const res = await this.probeFn(candidate, probeUrl, timeoutMs, productId);
        if (res.ok) {
          await this.markSuccess(candidate, res.latencyMs);
        } else {
          this.cooldowns.set(proxyKey(candidate), Date.now() + COOLDOWN_MS);
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker());
    await Promise.all(workers);
  }

  async clearMemory() {
    this.memory.clear();
    this.verified = [];
    this.cooldowns.clear();
    if (this.storage) {
      await this.storage.set({ [STORAGE_KEY_MEMORY]: [] });
    }
  }

  getStatus() {
    return {
      activeProxy: this.getActiveProxy(),
      verifiedCount: this.verified.filter((p) => !this.isInCooldown(p)).length,
      rememberedCount: this.memory.size,
      remembered: this._getSortedMemoryEntries().slice(0, 10),
      sourceStats: this.sourceStats,
      lastUpdatedAt: this.lastUpdatedAt,
      isRefreshing: Boolean(this._replenishPromise)
    };
  }
}
