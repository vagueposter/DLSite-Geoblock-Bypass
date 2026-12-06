/**
 * Content script for www.dlsite.com
 * Detects geoblocked product pages (.p-restricted) and coordinates JP proxy reload.
 */
(function () {
  const RESTRICTED_SELECTOR = 'section.p-restricted, [data-component="work-restricted-message"]';

  function isLoginRequiredNotice(el) {
    if (!el) return false;
    const text = el.textContent || "";
    return text.includes("ユーザー限定") || /exclusive to dlsite users/i.test(text);
  }

  function isGeoblockedPage() {
    const restrictedEl = document.querySelector(RESTRICTED_SELECTOR);
    if (!restrictedEl) return false;
    return !isLoginRequiredNotice(restrictedEl);
  }

  function ensureToastStyles() {
    if (document.getElementById("dlsite-passthrough-styles")) return;
    const style = document.createElement("style");
    style.id = "dlsite-passthrough-styles";
    style.textContent = `
      @keyframes dlsite-passthrough-spin {
        to { transform: rotate(360deg); }
      }
      @keyframes dlsite-passthrough-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.45; }
      }
      .dlsite-pt-spinner {
        width: 14px;
        height: 14px;
        border: 2px solid rgba(245, 245, 245, 0.25);
        border-top-color: #e5e5e5;
        border-radius: 50%;
        flex-shrink: 0;
        animation: dlsite-passthrough-spin 0.8s linear infinite;
      }
      .dlsite-pt-dot-ok {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #4ade80;
        flex-shrink: 0;
      }
      .dlsite-pt-dot-err {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #f87171;
        flex-shrink: 0;
        animation: dlsite-passthrough-pulse 1.4s ease-in-out infinite;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  let dismissTimer = null;

  function showToast(message, { isError = false, isLoading = false, showRetry = false } = {}) {
    ensureToastStyles();
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }

    const existing = document.getElementById("dlsite-passthrough-toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.id = "dlsite-passthrough-toast";
    Object.assign(toast.style, {
      position: "fixed",
      bottom: "16px",
      right: "16px",
      zIndex: "2147483647",
      background: isError ? "#3b1818" : "#1f1f1f",
      color: "#f5f5f5",
      padding: "10px 14px",
      borderRadius: "8px",
      fontSize: "13px",
      fontFamily: "system-ui, -apple-system, sans-serif",
      boxShadow: "0 4px 14px rgba(0,0,0,0.35)",
      display: "flex",
      alignItems: "center",
      gap: "10px",
      maxWidth: "380px",
      border: "1px solid rgba(255,255,255,0.15)",
      transition: "opacity 0.25s ease"
    });

    const indicator = document.createElement("span");
    if (isLoading) {
      indicator.className = "dlsite-pt-spinner";
    } else if (isError) {
      indicator.className = "dlsite-pt-dot-err";
    } else {
      indicator.className = "dlsite-pt-dot-ok";
    }
    toast.appendChild(indicator);

    const span = document.createElement("span");
    span.textContent = message;
    toast.appendChild(span);

    if (showRetry) {
      const btn = document.createElement("button");
      btn.textContent = "Retry";
      Object.assign(btn.style, {
        background: "#3a3a3a",
        color: "#f5f5f5",
        border: "1px solid #525252",
        borderRadius: "5px",
        padding: "4px 10px",
        cursor: "pointer",
        fontSize: "12px",
        fontWeight: "600",
        flexShrink: "0"
      });
      btn.addEventListener("click", async () => {
        showToast("Searching for a working JP proxy...", { isLoading: true });
        const res = await browser.runtime.sendMessage({
          type: "RETRY_URL",
          url: window.location.href
        });
        if (res?.action === "reload") {
          showToast("JP proxy found — reloading page...", { isLoading: true });
          window.location.reload();
        } else {
          showToast("No working JP proxies found right now. Try Refresh in popup.", {
            isError: true,
            showRetry: true
          });
        }
      });
      toast.appendChild(btn);
    }

    document.body.appendChild(toast);
    // Keep toast visible while loading or when waiting for user retry
    if (!isLoading && !showRetry) {
      dismissTimer = setTimeout(() => {
        toast.style.opacity = "0";
        setTimeout(() => toast.remove(), 250);
      }, 4500);
    }
  }

  async function checkPage() {
    const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
    const showToastEnabled = status?.config?.showToast !== false;

    if (isGeoblockedPage()) {
      if (showToastEnabled) {
        showToast("Geoblock detected — finding JP proxy...", { isLoading: true });
      }
      const res = await browser.runtime.sendMessage({
        type: "BLOCK_DETECTED",
        url: window.location.href
      });

      if (res?.action === "reload") {
        if (showToastEnabled) {
          const via = res.proxy?.host ? ` (${res.proxy.host})` : "";
          showToast(`Routing via JP proxy${via} — reloading...`, { isLoading: true });
        }
        window.location.reload();
      } else if (res?.action === "exhausted" || res?.action === "no_proxy") {
        if (showToastEnabled) {
          showToast("JP proxy bypass failed after retries.", {
            isError: true,
            showRetry: true
          });
        }
      } else if (res?.action === "disabled") {
        const existing = document.getElementById("dlsite-passthrough-toast");
        if (existing) existing.remove();
      }
    } else {
      const restrictedEl = document.querySelector(RESTRICTED_SELECTOR);
      const loginRequired = Boolean(restrictedEl && isLoginRequiredNotice(restrictedEl));
      const res = await browser.runtime.sendMessage({
        type: "UNBLOCKED_LOADED",
        url: window.location.href,
        loginRequired
      });
      if (res?.wasProxied && showToastEnabled) {
        if (loginRequired) {
          showToast("DLSite login required for this work. Enable 'Pass login cookies' in popup if logged in.", {
            isError: true
          });
        } else {
          showToast("Loaded via DLSite Geoblock Bypass");
        }
      }
    }
  }

  // Listen for background failover exhaustion so the loading toast doesn't stay stuck
  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "PROXY_FAILED") {
      showToast("Proxy connection failed. Click Retry to try another JP proxy.", {
        isError: true,
        showRetry: true
      });
    }
  });

  // Run on initial load and watch for Nuxt client-side route changes
  let lastHref = window.location.href;
  checkPage();

  const observer = new MutationObserver(() => {
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      setTimeout(checkPage, 400);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
