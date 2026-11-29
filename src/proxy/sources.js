/**
 * Public Japanese proxy source fetchers & parsers with uptime/quality scoring.
 */

export const PROXY_SOURCES = [
  {
    id: "proxyscrape-v4",
    name: "ProxyScrape v4 (Uptime)",
    url: "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=jp&proxy_format=protocolipport&format=json",
    kind: "proxyscrape-v4"
  },
  {
    id: "geonode",
    name: "GeoNode JP (Uptime)",
    url: "https://proxylist.geonode.com/api/proxy-list?limit=50&page=1&sort_by=upTime&sort_type=desc&country=JP",
    kind: "geonode"
  },
  {
    id: "proxifly",
    name: "Proxifly JP (jsDelivr)",
    url: "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/JP/data.json",
    kind: "proxifly"
  },
  {
    id: "proxyscrape-v2-http",
    name: "ProxyScrape v2 HTTP",
    url: "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=5000&country=JP&ssl=yes&anonymity=all",
    kind: "text-http"
  },
  {
    id: "proxyscrape-v2-socks5",
    name: "ProxyScrape v2 SOCKS5",
    url: "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&timeout=5000&country=JP",
    kind: "text-socks5"
  }
];

/**
 * Canonical proxy key used for deduplication and persistent memory.
 * @param {{ type: string, host: string, port: number }} p
 * @returns {string}
 */
export function proxyKey(p) {
  return `${p.type}://${p.host}:${p.port}`;
}

/**
 * Normalizes protocol string to "http" or "socks5". Returns null for unsupported (e.g. socks4).
 * @param {string} proto
 * @returns {"http" | "socks5" | null}
 */
export function normalizeProtocol(proto) {
  const p = String(proto || "").toLowerCase();
  if (p === "http" || p === "https") return "http";
  if (p === "socks5" || p === "socks5h" || p === "socks") return "socks5";
  return null;
}

export function parseProxyScrapeV4(json) {
  const list = Array.isArray(json?.proxies) ? json.proxies : [];
  const results = [];
  for (const item of list) {
    if (item.alive === false) continue;
    const type = normalizeProtocol(item.protocol);
    if (!type) continue;
    // HTTP proxies must support SSL CONNECT for https://www.dlsite.com
    if (type === "http" && item.ssl === false) continue;
    if (!item.ip || !item.port) continue;
    results.push({
      type,
      host: String(item.ip).trim(),
      port: Number(item.port),
      uptime: typeof item.uptime === "number" ? item.uptime : 50,
      latency: typeof item.timeout === "number" ? item.timeout : (item.average_timeout || 2000),
      source: "proxyscrape-v4",
      isp: item.ip_data?.org || item.ip_data?.isp || ""
    });
  }
  return results;
}

export function parseGeoNode(json) {
  const list = Array.isArray(json?.data) ? json.data : [];
  const results = [];
  for (const item of list) {
    const protos = Array.isArray(item.protocols) ? item.protocols : [];
    const type = protos.map(normalizeProtocol).find(Boolean);
    if (!type || !item.ip || !item.port) continue;
    results.push({
      type,
      host: String(item.ip).trim(),
      port: Number(item.port),
      uptime: typeof item.upTime === "number" ? item.upTime : 50,
      latency: typeof item.responseTime === "number" ? item.responseTime : (item.latency || 2000),
      source: "geonode",
      isp: item.org || item.isp || ""
    });
  }
  return results;
}

export function parseProxifly(json) {
  const list = Array.isArray(json) ? json : [];
  const results = [];
  for (const item of list) {
    const type = normalizeProtocol(item.protocol);
    if (!type || !item.ip || !item.port) continue;
    results.push({
      type,
      host: String(item.ip).trim(),
      port: Number(item.port),
      uptime: typeof item.score === "number" ? Math.min(100, item.score * 10) : 60,
      latency: 1500,
      source: "proxifly",
      isp: ""
    });
  }
  return results;
}

export function parseTextList(text, type, sourceId) {
  const results = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes(":")) continue;
    const [host, portStr] = line.split(":");
    const port = Number(portStr);
    if (!host || !port || port <= 0 || port > 65535) continue;
    results.push({
      type,
      host: host.trim(),
      port,
      uptime: 40,
      latency: 2500,
      source: sourceId,
      isp: ""
    });
  }
  return results;
}

/**
 * Deduplicates proxy candidates, keeping the entry with higher uptime / richer metadata,
 * and sorts by uptime descending, then latency ascending.
 * @param {Array} proxies
 * @returns {Array}
 */
export function mergeAndRankProxies(proxies) {
  const map = new Map();
  for (const p of proxies) {
    const key = proxyKey(p);
    const existing = map.get(key);
    if (!existing || (p.uptime ?? 0) > (existing.uptime ?? 0)) {
      map.set(key, p);
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    const uptimeDiff = (b.uptime ?? 0) - (a.uptime ?? 0);
    if (Math.abs(uptimeDiff) > 5) return uptimeDiff;
    return (a.latency ?? 9999) - (b.latency ?? 9999);
  });
}

/**
 * Fetches all configured JP proxy sources in parallel.
 * @param {typeof fetch} [fetchFn=fetch]
 * @param {number} [timeoutMs=8000]
 * @returns {Promise<{ proxies: Array, sourceStats: Array }>}
 */
export async function fetchAllJpProxies(fetchFn = fetch, timeoutMs = 8000) {
  const all = [];
  const sourceStats = [];

  const tasks = PROXY_SOURCES.map(async (src) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(src.url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let parsed = [];
      if (src.kind === "proxyscrape-v4") {
        parsed = parseProxyScrapeV4(await res.json());
      } else if (src.kind === "geonode") {
        parsed = parseGeoNode(await res.json());
      } else if (src.kind === "proxifly") {
        parsed = parseProxifly(await res.json());
      } else if (src.kind === "text-http") {
        parsed = parseTextList(await res.text(), "http", src.id);
      } else if (src.kind === "text-socks5") {
        parsed = parseTextList(await res.text(), "socks5", src.id);
      }
      all.push(...parsed);
      sourceStats.push({ id: src.id, name: src.name, ok: true, count: parsed.length });
    } catch (err) {
      sourceStats.push({ id: src.id, name: src.name, ok: false, count: 0, error: err.message });
    } finally {
      clearTimeout(timer);
    }
  });

  await Promise.allSettled(tasks);
  return {
    proxies: mergeAndRankProxies(all),
    sourceStats
  };
}
