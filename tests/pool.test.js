import test from "node:test";
import assert from "node:assert/strict";
import {
  parseProxyScrapeV4,
  parseGeoNode,
  parseProxifly,
  parseVakhov,
  parseMonosans,
  parseSunny9577,
  mergeAndRankProxies
} from "../src/proxy/sources.js";
import { ProxyPool, isProbeResponseUnblocked } from "../src/proxy/pool.js";

test("isProbeResponseUnblocked distinguishes blocked [] from unblocked object", () => {
  assert.equal(isProbeResponseUnblocked("[]", "RJ265004"), false);
  assert.equal(isProbeResponseUnblocked('{"RJ265004":{"work_name":"test"}}', "RJ265004"), true);
  assert.equal(isProbeResponseUnblocked("not json", "RJ265004"), false);
});

test("source parsers filter unsupported protocols and rank by uptime", () => {
  const ps4 = parseProxyScrapeV4({
    proxies: [
      { alive: true, protocol: "http", ssl: false, ip: "1.1.1.1", port: 80, uptime: 99 },
      { alive: true, protocol: "http", ssl: true, ip: "2.2.2.2", port: 3128, uptime: 85, timeout: 500 },
      { alive: true, protocol: "socks4", ssl: true, ip: "3.3.3.3", port: 1080, uptime: 99 }
    ]
  });
  assert.equal(ps4.length, 1);
  assert.equal(ps4[0].host, "2.2.2.2");

  const gn = parseGeoNode({
    data: [{ ip: "4.4.4.4", port: "1080", protocols: ["socks5"], upTime: 98, responseTime: 120 }]
  });
  assert.equal(gn.length, 1);
  assert.equal(gn[0].uptime, 98);

  const pf = parseProxifly([{ ip: "2.2.2.2", port: 3128, protocol: "http", score: 5 }]);
  const ranked = mergeAndRankProxies([...ps4, ...gn, ...pf]);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].host, "4.4.4.4");
  assert.equal(ranked[1].uptime, 85);
});

test("vakhov, monosans, and sunny9577 parsers filter JP and supported protocols", () => {
  const vk = parseVakhov([
    { ip: "1.1.1.1", port: "80", country_code: "JP", http: "1", ssl: "0", socks5: "0", checks_up: "10", checks_down: "0" },
    { ip: "2.2.2.2", port: "1080", country_code: "JP", http: "0", ssl: "0", socks5: "1", checks_up: "9", checks_down: "1", delay: 500 },
    { ip: "3.3.3.3", port: "3128", country_code: "US", http: "1", ssl: "1", socks5: "0", checks_up: "10", checks_down: "0" }
  ]);
  assert.equal(vk.length, 1);
  assert.equal(vk[0].type, "socks5");
  assert.equal(vk[0].uptime, 90);

  const ms = parseMonosans([
    { protocol: "socks5", host: "4.4.4.4", port: 1080, username: "u", password: "p", geolocation: { country: { iso_code: "JP" } } },
    { protocol: "socks4", host: "5.5.5.5", port: 1080, geolocation: { country: { iso_code: "JP" } } },
    { protocol: "http", host: "6.6.6.6", port: 8080, timeout: 1.5, geolocation: { country: { iso_code: "JP" } } }
  ]);
  assert.equal(ms.length, 1);
  assert.equal(ms[0].host, "6.6.6.6");
  assert.equal(ms[0].latency, 1500);

  const sn = parseSunny9577([
    { ip: "7.7.7.7", port: "8080", country: "Japan - Tokyo", type: "HTTP/HTTPS" },
    { ip: "8.8.8.8", port: "8080", country: "France - Paris", type: "HTTP/HTTPS" }
  ]);
  assert.equal(sn.length, 1);
  assert.equal(sn[0].type, "http");
});

test("ProxyPool remembers working proxies across restarts and fails over cleanly", async () => {
  const store = {};
  const mockStorage = {
    async get(keys) {
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) out[k] = store[k];
        return out;
      }
      return { [keys]: store[keys] };
    },
    async set(obj) {
      Object.assign(store, obj);
    }
  };

  const pool1 = new ProxyPool({
    storage: mockStorage,
    getConfig: () => ({ probeTimeoutMs: 3000, probeConcurrency: 2, probeProductId: "RJ265004" }),
    fetchSourcesFn: async () => ({
      proxies: [
        { type: "http", host: "10.0.0.1", port: 3128, uptime: 90 },
        { type: "socks5", host: "10.0.0.2", port: 1080, uptime: 80 }
      ],
      sourceStats: []
    }),
    probeFn: async (proxy) => ({ ok: true, latencyMs: proxy.host === "10.0.0.1" ? 200 : 300 })
  });

  await pool1.init();
  const active1 = await pool1.ensureActiveProxy();
  assert.equal(active1.host, "10.0.0.1");

  // Simulate browser restart with a new ProxyPool instance reading same storage
  const pool2 = new ProxyPool({
    storage: mockStorage,
    getConfig: () => ({ probeTimeoutMs: 3000, probeConcurrency: 2, probeProductId: "RJ265004" }),
    fetchSourcesFn: async () => ({ proxies: [], sourceStats: [] })
  });
  await pool2.init();
  assert.equal(pool2.getActiveProxy().host, "10.0.0.1");

  // Failover to second remembered proxy
  const next = await pool2.markFailed(active1);
  assert.equal(next.host, "10.0.0.2");
});
