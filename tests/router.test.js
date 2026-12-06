import test from "node:test";
import assert from "node:assert/strict";
import {
  isEligibleDlsiteUrl,
  isGeoblockRedirect,
  toFirefoxProxyInfo,
  parseCustomProxyString,
  DlsiteRouter
} from "../src/proxy/router.js";

test("isEligibleDlsiteUrl includes www.dlsite.com HTML and geoblocked product APIs only", () => {
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html", "main_frame"), true);
  assert.equal(isEligibleDlsiteUrl("http://www.dlsite.com/home/", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/maniax/product/info/ajax?product_id=RJ265004", "xmlhttprequest"), true);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/maniax/api/=/product.json?workno=RJ265004", "xmlhttprequest"), true);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html/_payload.json", "xmlhttprequest"), true);

  // Non-geoblocked XHR/fetch endpoints should go direct
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/api/site/maniax/fetchConditionCoupons", "xmlhttprequest"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/api/product/maniax/fetchReview?product_id=RJ265004", "xmlhttprequest"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/maniax/load/member/status?v=2", "xmlhttprequest"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/_i18n/Hx0HWgtb/en-us/messages.json", "xmlhttprequest"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/_nuxt/builds/meta/abc.json", "xmlhttprequest"), false);
});

test("isEligibleDlsiteUrl excludes ci-en, img.dlsite.jp, media subdomains, and static assets", () => {
  assert.equal(isEligibleDlsiteUrl("https://ci-en.dlsite.com/creator/123", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://img.dlsite.jp/modpub/images2/work/doujin/RJ01637000/RJ01636910_img_main.jpg", "image"), false);
  assert.equal(isEligibleDlsiteUrl("https://trial.dlsite.com/doujin/RJ01637000/RJ01636910_trial.zip", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/images/web/home/pic_not_found_01.png", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/js/cookie.js?v=1", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/css/app.css", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/video/sample.mp4", "main_frame"), false);
  assert.equal(isEligibleDlsiteUrl("https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html", "image"), false);
});

test("toFirefoxProxyInfo maps http and socks5 with proxyDNS", () => {
  assert.deepEqual(toFirefoxProxyInfo({ type: "http", host: "1.2.3.4", port: 3128 }), {
    type: "http",
    host: "1.2.3.4",
    port: 3128
  });
  assert.deepEqual(toFirefoxProxyInfo({ type: "socks5", host: "5.6.7.8", port: 1080 }), {
    type: "socks",
    host: "5.6.7.8",
    port: 1080,
    proxyDNS: true
  });
});

test("parseCustomProxyString parses http, socks5, and bare host:port", () => {
  assert.deepEqual(parseCustomProxyString("socks5://10.0.0.1:1080"), { type: "socks", host: "10.0.0.1", port: 1080 });
  assert.deepEqual(parseCustomProxyString("10.0.0.2:3128"), { type: "http", host: "10.0.0.2", port: 3128 });
  assert.equal(parseCustomProxyString("not-a-proxy"), null);
});

test("DlsiteRouter routes auto vs always mode and probe overrides", () => {
  const active = { type: "http", host: "140.227.61.201", port: 3128 };
  const config = { enabled: true, mode: "auto", customProxy: "" };
  const router = new DlsiteRouter({
    pool: { getActiveProxy: () => active },
    getConfig: () => config
  });

  const url = "https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html";
  assert.deepEqual(router.handleProxyRequest({ url, type: "main_frame", tabId: 7 }), { type: "direct" });

  router.markTabProxied(7, url);
  assert.deepEqual(router.handleProxyRequest({ url, type: "main_frame", tabId: 7 }), {
    type: "http",
    host: "140.227.61.201",
    port: 3128
  });

  // Static asset on proxied tab still goes direct
  assert.deepEqual(
    router.handleProxyRequest({ url: "https://www.dlsite.com/js/cookie.js", type: "script", tabId: 7 }),
    { type: "direct" }
  );

  // Probe override works even on unmarked tab
  const probeUrl = "https://www.dlsite.com/maniax/product/info/ajax?product_id=RJ265004&_probe=1";
  router.setProbeOverride(probeUrl, { type: "socks5", host: "140.238.43.53", port: 54322 });
  assert.deepEqual(router.handleProxyRequest({ url: probeUrl, type: "xmlhttprequest", tabId: -1 }), {
    type: "socks",
    host: "140.238.43.53",
    port: 54322,
    proxyDNS: true
  });
  // Unmarking tab/URL stops proxying in auto mode
  router.unmarkTabProxied(7, url);
  assert.deepEqual(router.handleProxyRequest({ url, type: "main_frame", tabId: 7 }), { type: "direct" });
});

test("isGeoblockRedirect detects /aix/ and product redirects to /home/ without matching normal redirects", () => {
  assert.equal(
    isGeoblockRedirect("https://www.dlsite.com/aix/work/=/product_id/RJ01622268.html", 302, "https://www.dlsite.com/home/"),
    true
  );
  assert.equal(
    isGeoblockRedirect("https://www.dlsite.com/maniax/announce/=/product_id/RJ01622268.html", 302, "/"),
    true
  );
  // Floor-to-floor product redirect is NOT a geoblock redirect
  assert.equal(
    isGeoblockRedirect("https://www.dlsite.com/maniax/work/=/product_id/RJ01622268.html", 301, "/aix/work/=/product_id/RJ01622268.html"),
    false
  );
  // Age check / login redirects are NOT geoblock redirects
  assert.equal(
    isGeoblockRedirect("https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html", 302, "https://www.dlsite.com/maniax/age_check"),
    false
  );
});
