<p align="center">
  <img src="./icons/icon-128.png" alt="DLSite Geoblock Bypass" />
</p>

<h1 align="center">DLSite Geoblock Bypass</h1>

<div align="center">

Zero-config Firefox extension that bypasses DLSite regional geoblocks by routing blocked requests through verified public Japanese proxies.

### Install
[![Firefox][Firefox-image]][Firefox-url]

[Firefox-image]: https://img.shields.io/badge/-Firefox-orange?logo=firefox-browser&logoColor=white
[Firefox-url]: https://addons.mozilla.org/en-US/firefox/addon/dlsite-geoblock-bypass/
</div>

## How It Works
1. Browse DLSite normally — unblocked pages, images, scripts, and other assets load directly from your connection.
2. When you open a geoblocked product page, the extension detects it and routes through a verified Japanese proxy.
3. Only the blocked page HTML and geoblocked product metadata JSON are proxied, and the page reloads automatically.
4. Working proxies are saved locally and raced in the background to switch to faster peers.

## Features
- **Minimal proxying:** Proxies only `www.dlsite.com` HTML (`main_frame`/`sub_frame`) and geoblocked product JSON endpoints (`/product/info/ajax`, `/api/=/product.json`, `_payload.json`).
- **Browse mode toggle:** Enable **Proxy All DLSite Pages** in the configuration menu to also route search, category, and listing pages through Japan so region-hidden works appear.
- **Login-exclusive support:** Optional **Pass login cookies** toggle forwards session cookies through the proxy for user-exclusive works (e.g. AI works).
- **Zero startup traffic:** Proxy probing runs only when a blocked DLSite page is encountered (or manually refreshed).
- **Debug Console:** Live, sortable table of proxy probes, proxied requests, and direct requests.

## Security
- **HTTPS-only proxying:** Plain `http://` requests to `www.dlsite.com` are upgraded to `https://` before routing. Proxies only tunnel encrypted TLS traffic (`HTTP CONNECT` / `SOCKS5`) and cannot read page content or headers; invalid/MITM certificates are rejected by Firefox.
- **Minimal cookie isolation:** By default, proxied requests strip all session, auth, and tracking cookies. `Set-Cookie` headers on proxied responses are stripped to protect your session.
- **No background leaks:** Proxy probing only runs when a blocked DLSite page is encountered or manually triggered.

## Screenshot

<p align="center">
  <img src=".github/popup.png" alt="Configuration Popup" />
</p>

## Build
- **OS:** Windows, macOS, or Linux.
- **Requirements:** [Node.js](https://nodejs.org/) `>= 20.0.0` (built with `v24.21.0`; no `npm install` or third-party dependencies required).
- **Steps:**
  1. Clone or extract the source repository.
  2. Run `npm run build` (executes `scripts/build.mjs`).
  3. Output package is written to `dist/` directory.
