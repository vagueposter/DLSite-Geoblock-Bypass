# DLSite Geoblock Bypass

Zero-config Firefox extension that bypasses DLSite regional geoblocks by routing only blocked HTML/API requests through verified public Japanese proxies.

<p align="center">
  <img src=".github/popup.png" alt="Configuration Popup" />
</p>

## How It Works
1. Browse DLSite normally — unblocked pages, images, scripts, and other assets load directly from your connection.
2. When you open a geoblocked product page, the extension detects the restriction notice and finds a working Japanese proxy (checking remembered proxies first, then public proxy lists).
3. Only the blocked page HTML (and product metadata JSON if requested) is routed through the Japanese proxy and the page reloads automatically.
4. Working proxies are saved locally for instant reuse on future visits, with automatic failover if a proxy stops responding.

## Features
- **Minimal proxying:** Proxies only `www.dlsite.com` HTML (`main_frame`/`sub_frame`) and geoblocked product JSON endpoints (`/product/info/ajax`, `/api/=/product.json`, `_payload.json`).
- **Browse mode toggle:** Enable **Proxy All DLSite Pages** in the configuration menu to also route search, category, and listing pages through Japan so region-hidden works appear.
- **Zero startup traffic:** Proxy probing runs only when a blocked DLSite page is encountered (or manually refreshed).
- **Persistent memory & failover:** Ranks public sources (ProxyScrape, GeoNode, Proxifly) by uptime/latency, remembers working proxies, and rotates on errors.
- **Debug Console:** Live, sortable table of proxy probes, proxied requests, and direct requests.

## Security
- **HTTPS-only proxying:** Plain `http://` requests to `www.dlsite.com` are upgraded to `https://` before routing. Proxies only tunnel encrypted TLS traffic (`HTTP CONNECT` / `SOCKS5`) and cannot read page content or headers; invalid/MITM certificates are rejected by Firefox.
- **Minimal cookie isolation:** Proxied requests strip all session, auth, and tracking cookies, sending only safe preference cookies (`adultchecked`, `locale`, `currency`, `display_currency`). `Set-Cookie` headers on proxied responses are also stripped to protect your session.
- **No background leaks:** Proxy probing only runs when a blocked DLSite page is encountered or manually triggered.

## Build
- **OS:** Windows, macOS, or Linux.
- **Requirements:** [Node.js](https://nodejs.org/) `>= 20.0.0` (built with `v24.21.0`; no `npm install` or third-party dependencies required).
- **Steps:**
  1. Clone or extract the source repository.
  2. Run `npm run build` (executes `scripts/build.mjs`).
  3. Output package is written to `dist/dlsite-geoblock-bypass-1.0.1.zip`.
