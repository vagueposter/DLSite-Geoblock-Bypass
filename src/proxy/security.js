/**
 * Security helpers for proxied DLSite requests:
 * - Allowlists only non-sensitive preference cookies (adult check, locale, currency).
 * - Strips session, auth, and tracking cookies before sending through public proxies.
 * - Upgrades plain HTTP DLSite URLs to HTTPS.
 */

export const SAFE_COOKIE_ALLOWLIST = new Set([
  "adultchecked",
  "locale",
  "currency",
  "display_currency"
]);

/**
 * Filters a Cookie header string to retain only safe preference cookies.
 * Returns "" if no allowlisted cookies are present.
 * @param {string} cookieHeader
 * @param {Set<string>} [allowlist=SAFE_COOKIE_ALLOWLIST]
 * @returns {string}
 */
export function filterSafeCookies(cookieHeader, allowlist = SAFE_COOKIE_ALLOWLIST) {
  if (!cookieHeader || typeof cookieHeader !== "string") {
    return "";
  }
  const kept = [];
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    if (allowlist.has(name.toLowerCase())) {
      kept.push(trimmed);
    }
  }
  return kept.join("; ");
}

/**
 * Returns an HTTPS-upgraded URL if the input is plain http://www.dlsite.com, else null.
 * @param {string} url
 * @returns {string | null}
 */
export function upgradeHttpToHttps(url) {
  if (typeof url === "string" && /^http:\/\/www\.dlsite\.com(\/|$)/i.test(url)) {
    return url.replace(/^http:\/\//i, "https://");
  }
  return null;
}
