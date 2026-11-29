import test from "node:test";
import assert from "node:assert/strict";
import {
  parseProxyScrapeV4,
  parseGeoNode,
  parseProxifly,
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
