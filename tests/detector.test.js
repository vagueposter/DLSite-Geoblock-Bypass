import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const detectorSource = fs.readFileSync(
  path.resolve(import.meta.dirname, "../src/content/detector.js"),
  "utf8"
);

function createMockEnv({ url, htmlState = {}, isTabProxied = false, mode = "auto", blockAction = "reload" }) {
  const messages = [];
  const toasts = [];
  let reloadCount = 0;

  const state = {
    restricted: Boolean(htmlState.restricted),
    restrictedText: htmlState.restrictedText || "",
    restrictedComponent: Boolean(htmlState.restrictedComponent),
    errorContainer: Boolean(htmlState.errorContainer)
  };

  const makeEl = (tag) => ({
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    style: {},
    children: [],
    appendChild(child) {
      this.children.push(child);
      if (child.id === "dlsite-passthrough-toast") {
        toasts.push(child);
      }
    },
    append(...kids) {
      for (const k of kids) this.appendChild(k);
    },
    addEventListener() {},
    remove() {}
  });

  const document = {
    head: makeEl("HEAD"),
    body: makeEl("BODY"),
    documentElement: makeEl("HTML"),
    getElementById() {
      return null;
    },
    querySelector(sel) {
      if (sel.includes("section.p-restricted") && state.restricted) {
        const el = makeEl("SECTION");
        el.textContent = state.restrictedText;
        return el;
      }
      if (sel.includes('[data-component="work-restricted-message"]') && state.restrictedComponent) {
        const el = makeEl("DIV");
        el.textContent = state.restrictedText;
        return el;
      }
      if (sel.includes(".error_container") && state.errorContainer) {
        return makeEl("DIV");
      }
      return null;
    },
    createElement(tag) {
      return makeEl(tag.toUpperCase());
    }
  };

  const browser = {
    runtime: {
      onMessage: { addListener() {} },
      async sendMessage(msg) {
        messages.push(msg);
        if (msg.type === "GET_STATUS") {
          return {
            config: { enabled: true, mode, showToast: true }
          };
        }
        if (msg.type === "BLOCK_DETECTED") {
          return { action: blockAction, proxy: { host: "1.2.3.4" } };
        }
        if (msg.type === "UNBLOCKED_LOADED") {
          return { ok: true, wasProxied: isTabProxied || mode === "always" };
        }
        return {};
      }
    }
  };

  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  const sandbox = {
    globalThis: null,
    browser,
    document,
    window: {
      location: {
        href: url,
        reload() {
          reloadCount += 1;
        }
      }
    },
    MutationObserver: MockMutationObserver,
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;

  return {
    messages,
    toasts,
    getReloadCount: () => reloadCount,
    run: () => vm.runInNewContext(detectorSource, sandbox)
  };
}

test("detector detects section.p-restricted geoblock on work and announce pages", async () => {
  for (const url of [
    "https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html",
    "https://www.dlsite.com/maniax/announce/=/product_id/RJ01622268.html"
  ]) {
    const env = createMockEnv({
      url,
      blockAction: "reload",
      htmlState: { restricted: true }
    });
    env.run();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(env.messages.some((m) => m.type === "BLOCK_DETECTED"), true);
    assert.equal(env.messages.some((m) => m.type === "UNBLOCKED_LOADED"), false);
    assert.equal(env.getReloadCount(), 1);
  }
});

test("detector does not treat login-required notice (ユーザー限定) as a geoblock", async () => {
  const env = createMockEnv({
    url: "https://www.dlsite.com/aix/work/=/product_id/RJ01622268.html",
    isTabProxied: true,
    htmlState: {
      restricted: true,
      restrictedText: "この作品はDLsiteユーザー限定コンテンツです。"
    }
  });

  env.run();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(env.messages.some((m) => m.type === "BLOCK_DETECTED"), false);
  const unblockedMsg = env.messages.find((m) => m.type === "UNBLOCKED_LOADED");
  assert.equal(Boolean(unblockedMsg), true);
  assert.equal(unblockedMsg.loginRequired, true);
  const toastTexts = env.toasts.map((t) => t.children.map((c) => c.textContent).join(" "));
  assert.equal(toastTexts.some((txt) => txt.includes("Pass login cookies")), true);
});

test("detector ignores generic error container without restriction marker", async () => {
  const env = createMockEnv({
    url: "https://www.dlsite.com/maniax/work/=/product_id/RJ000000.html",
    isTabProxied: false,
    htmlState: { errorContainer: true }
  });

  env.run();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(env.messages.some((m) => m.type === "BLOCK_DETECTED"), false);
  const unblockedMsg = env.messages.find((m) => m.type === "UNBLOCKED_LOADED");
  assert.equal(Boolean(unblockedMsg), true);
  assert.equal(unblockedMsg.loginRequired, false);
});
