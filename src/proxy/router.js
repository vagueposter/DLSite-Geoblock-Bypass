/**
 * URL matching and Firefox proxy.onRequest routing logic.
 * Pure functions are exported for unit testing in Node.js.
 */

export const INCLUDE_HOST_REGEX = /^https:\/\/www\.dlsite\.com(\/|$)/i;

export const EXCLUDE_URL_REGEXES = [
  /^https?:\/\/ci-en\.dlsite\.com/i,
  /^https?:\/\/img\.dlsite\.jp/i,
  /^https?:\/\/(trial|play|media)\.dlsite\.com/i,
  /^https?:\/\/www\.dlsite\.com\/.*\.(png|jpe?g|mp4|webp|webm|ico|js|css|gif|cur|woff2?|svg|ttf)(\?.*)?$/i
];

export const PROXIED_DOCUMENT_TYPES = new Set([
  "main_frame",
  "sub_frame"
]);

export const PROXIED_XHR_REGEXES = [
  /\/product\/info\/ajax(\?|$)/i,
  /\/api\/=\/product\.json(\?|$)/i,
  /_payload\.json(\?|$)/i
];

/**
 * Determines whether a request URL + resource type is eligible for JP proxying.
 * Proxies only HTML document requests and the specific product JSON/AJAX endpoints
 * that are geoblocked, keeping all other APIs and static assets direct.
 * @param {string} url
 * @param {string} [type="main_frame"]
 * @returns {boolean}
 */
export function isEligibleDlsiteUrl(url, type = "main_frame") {
  if (!url || !INCLUDE_HOST_REGEX.test(url)) {
    return false;
  }
  for (const re of EXCLUDE_URL_REGEXES) {
    if (re.test(url)) {
      return false;
    }
  }
  if (!type || PROXIED_DOCUMENT_TYPES.has(type)) {
    return true;
  }
  if (type === "xmlhttprequest") {
    return PROXIED_XHR_REGEXES.some((re) => re.test(url));
  }
  return false;
}

/**
 * Determines whether an HTTP redirect from a DLSite product/floor URL back to
 * the generic home page (/ or /home/) is a server-side geoblock redirect.
 * @param {string} requestUrl
 * @param {number} statusCode
 * @param {string} locationHeader
 * @returns {boolean}
 */
export function isGeoblockRedirect(requestUrl, statusCode, locationHeader) {
  if (!requestUrl || !locationHeader) return false;
  if (![301, 302, 303, 307, 308].includes(statusCode)) return false;
  if (!/\/(work|announce)\/=\/|product_id=|\/[RBV]J\d+|\/aix(\/|$)/i.test(requestUrl)) {
    return false;
  }
  try {
    const target = new URL(locationHeader, requestUrl);
    if (!/^(www\.)?dlsite\.com$/i.test(target.host)) return false;
    return /^\/(home\/?)?$/i.test(target.pathname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a DLSite URL to a canonical cache key (pathname + search, https).
 * @param {string} url
 * @returns {string}
 */
export function normalizeUrlKey(url) {
  try {
    const u = new URL(url);
    return `https://${u.host}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

/**
 * Converts an internal proxy entry into Firefox's browser.proxy.ProxyInfo object.
 * @param {{ type: string, host: string, port: number }} proxy
 * @returns {{ type: string, host: string, port: number, proxyDNS?: boolean }}
 */
export function toFirefoxProxyInfo(proxy) {
  if (!proxy) {
    return { type: "direct" };
  }
  if (proxy.type === "socks" || proxy.type === "socks5") {
    return {
      type: "socks",
      host: proxy.host,
      port: Number(proxy.port),
      proxyDNS: true
    };
  }
  return {
    type: "http",
    host: proxy.host,
    port: Number(proxy.port)
  };
}

/**
 * Creates the Firefox proxy.onRequest handler and tab/URL passthrough state.
 */
export class DlsiteRouter {
  constructor({ pool, getConfig }) {
    this.pool = pool;
    this.getConfig = getConfig;
    /** @type {Set<number>} Tabs where geoblock was detected */
    this.proxiedTabs = new Set();
    /** @type {Set<string>} Specific normalized URLs flagged as geoblocked */
    this.proxiedUrls = new Set();
    /** @type {Map<string, number>} Active probe requests: requestUrl -> proxyKey override */
    this.probeOverrides = new Map();
    /** @type {Map<string, number>} Retry counts per normalized URL */
    this.retryCounts = new Map();
  }

  markTabProxied(tabId, url) {
    if (typeof tabId === "number" && tabId >= 0) {
      this.proxiedTabs.add(tabId);
    }
    if (url) {
      this.proxiedUrls.add(normalizeUrlKey(url));
    }
  }

  clearTab(tabId) {
    this.proxiedTabs.delete(tabId);
  }

  unmarkTabProxied(tabId, url) {
    this.clearTab(tabId);
    if (url) {
      this.proxiedUrls.delete(normalizeUrlKey(url));
    }
  }

  incrementRetry(url) {
    const key = normalizeUrlKey(url);
    const next = (this.retryCounts.get(key) || 0) + 1;
    this.retryCounts.set(key, next);
    return next;
  }

  resetRetry(url) {
    this.retryCounts.delete(normalizeUrlKey(url));
  }

  /**
   * Registers a temporary single-URL proxy override for background health probes.
   * @param {string} probeUrl
   * @param {{ type: string, host: string, port: number }} proxy
   */
  setProbeOverride(probeUrl, proxy) {
    this.probeOverrides.set(probeUrl, proxy);
  }

  clearProbeOverride(probeUrl) {
    this.probeOverrides.delete(probeUrl);
  }

  /**
   * Synchronous/async handler compatible with browser.proxy.onRequest.
   * @param {{ url: string, type: string, tabId: number }} details
   */
  handleProxyRequest(details) {
    const { url, type, tabId } = details;

    // 1. Probe override (used by pool health-checker)
    if (this.probeOverrides.has(url)) {
      return toFirefoxProxyInfo(this.probeOverrides.get(url));
    }

    const config = this.getConfig();
    if (!config.enabled) {
      return { type: "direct" };
    }

    if (!isEligibleDlsiteUrl(url, type)) {
      return { type: "direct" };
    }

    const shouldProxy =
      config.mode === "always" ||
      this.proxiedTabs.has(tabId) ||
      this.proxiedUrls.has(normalizeUrlKey(url));

    if (!shouldProxy) {
      return { type: "direct" };
    }

    // If user configured a custom proxy, use it first
    if (config.customProxy && config.customProxy.trim()) {
      const parsed = parseCustomProxyString(config.customProxy.trim());
      if (parsed) {
        return toFirefoxProxyInfo(parsed);
      }
    }

    const active = this.pool.getActiveProxy();
    if (!active) {
      return { type: "direct" };
    }

    return toFirefoxProxyInfo(active);
  }
}

/**
 * Parses a user-entered proxy string like "socks5://1.2.3.4:1080" or "1.2.3.4:3128".
 * @param {string} raw
 * @returns {{ type: string, host: string, port: number } | null}
 */
export function parseCustomProxyString(raw) {
  if (!raw) return null;
  const match = raw.match(/^(?:(https?|socks5?):\/\/)?([^:\s/]+):(\d{1,5})$/i);
  if (!match) return null;
  const proto = (match[1] || "http").toLowerCase();
  const host = match[2];
  const port = Number(match[3]);
  if (!port || port > 65535) return null;
  return {
    type: proto.startsWith("socks") ? "socks" : "http",
    host,
    port
  };
}
