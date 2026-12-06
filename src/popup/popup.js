const enabledToggle = document.getElementById("enabledToggle");
const activeProxyEl = document.getElementById("activeProxy");
const poolCountsEl = document.getElementById("poolCounts");
const bypassCountEl = document.getElementById("bypassCount");
const refreshBtn = document.getElementById("refreshBtn");
const clearMemoryBtn = document.getElementById("clearMemoryBtn");
const debugBtn = document.getElementById("debugBtn");

const alwaysProxyToggle = document.getElementById("alwaysProxyToggle");
const showToastToggle = document.getElementById("showToastToggle");
const passLoginCookiesToggle = document.getElementById("passLoginCookiesToggle");
const probeTimeoutInput = document.getElementById("probeTimeoutInput");
const maxRetriesInput = document.getElementById("maxRetriesInput");
const customProxyInput = document.getElementById("customProxyInput");
const saveConfigBtn = document.getElementById("saveConfigBtn");
const saveStatusEl = document.getElementById("saveStatus");

const rememberedListEl = document.getElementById("rememberedList");
const sourceListEl = document.getElementById("sourceList");

function formatProxy(p) {
  if (!p) return "None";
  const lat = p.lastLatencyMs ? ` (${p.lastLatencyMs}ms)` : "";
  return `${p.type}://${p.host}:${p.port}${lat}`;
}

function renderStatus(data) {
  const { config, pool, bypassCount } = data;

  enabledToggle.checked = Boolean(config.enabled);
  alwaysProxyToggle.checked = config.mode === "always";
  showToastToggle.checked = config.showToast !== false;
  passLoginCookiesToggle.checked = Boolean(config.passLoginCookies);
  probeTimeoutInput.value = config.probeTimeoutMs || 3000;
  maxRetriesInput.value = config.maxRetries ?? 2;
  customProxyInput.value = config.customProxy || "";

  if (config.customProxy?.trim()) {
    activeProxyEl.textContent = `Custom: ${config.customProxy.trim()}`;
  } else {
    activeProxyEl.textContent = pool.isRefreshing ? "Probing JP proxies..." : formatProxy(pool.activeProxy);
  }

  poolCountsEl.textContent = `${pool.verifiedCount} / ${pool.rememberedCount}`;
  bypassCountEl.textContent = String(bypassCount || 0);

  // Remembered proxies
  rememberedListEl.replaceChildren();
  if (!pool.remembered || pool.remembered.length === 0) {
    rememberedListEl.classList.add("empty");
    const li = document.createElement("li");
    li.textContent = "No remembered proxies yet.";
    rememberedListEl.appendChild(li);
  } else {
    rememberedListEl.classList.remove("empty");
    for (const p of pool.remembered) {
      const li = document.createElement("li");
      const left = document.createElement("span");
      left.className = "mono";
      left.textContent = `${p.type}://${p.host}:${p.port}`;
      const right = document.createElement("span");
      right.textContent = `ok:${p.successCount || 0} ${p.lastLatencyMs ? p.lastLatencyMs + "ms" : ""}`;
      li.append(left, right);
      rememberedListEl.appendChild(li);
    }
  }

  // Source stats
  sourceListEl.replaceChildren();
  if (pool.isRefreshing) {
    sourceListEl.classList.add("empty");
    const li = document.createElement("li");
    li.textContent = "Fetching & probing proxy sources...";
    sourceListEl.appendChild(li);
  } else if (!pool.sourceStats || pool.sourceStats.length === 0) {
    sourceListEl.classList.add("empty");
    const li = document.createElement("li");
    li.textContent = "Not fetched yet.";
    sourceListEl.appendChild(li);
  } else {
    sourceListEl.classList.remove("empty");
    for (const s of pool.sourceStats) {
      const li = document.createElement("li");
      const left = document.createElement("span");
      left.textContent = s.name;
      const right = document.createElement("span");
      right.textContent = s.ok ? `${s.count} JP` : `err: ${s.error}`;
      li.append(left, right);
      sourceListEl.appendChild(li);
    }
  }
}

async function loadStatus() {
  const data = await browser.runtime.sendMessage({ type: "GET_STATUS" });
  renderStatus(data);
}

enabledToggle.addEventListener("change", async () => {
  const data = await browser.runtime.sendMessage({
    type: "UPDATE_CONFIG",
    patch: { enabled: enabledToggle.checked }
  });
  renderStatus({ ...data, bypassCount: Number(bypassCountEl.textContent) || 0 });
});

alwaysProxyToggle.addEventListener("change", async () => {
  const data = await browser.runtime.sendMessage({
    type: "UPDATE_CONFIG",
    patch: { mode: alwaysProxyToggle.checked ? "always" : "auto" }
  });
  renderStatus({ ...data, bypassCount: Number(bypassCountEl.textContent) || 0 });
});

saveConfigBtn.addEventListener("click", async () => {
  const patch = {
    mode: alwaysProxyToggle.checked ? "always" : "auto",
    showToast: showToastToggle.checked,
    passLoginCookies: passLoginCookiesToggle.checked,
    probeTimeoutMs: Math.max(1000, Number(probeTimeoutInput.value) || 3000),
    maxRetries: Math.max(1, Number(maxRetriesInput.value) || 2),
    customProxy: customProxyInput.value.trim()
  };
  const data = await browser.runtime.sendMessage({ type: "UPDATE_CONFIG", patch });
  renderStatus({ ...data, bypassCount: Number(bypassCountEl.textContent) || 0 });
  saveStatusEl.textContent = "Settings saved.";
  setTimeout(() => {
    saveStatusEl.textContent = "";
  }, 2000);
});

refreshBtn.addEventListener("click", async () => {
  refreshBtn.disabled = true;
  refreshBtn.textContent = "Probing...";
  activeProxyEl.textContent = "Probing JP proxies...";
  sourceListEl.replaceChildren();
  sourceListEl.classList.add("empty");
  const li = document.createElement("li");
  li.textContent = "Fetching & probing proxy sources...";
  sourceListEl.appendChild(li);
  try {
    const data = await browser.runtime.sendMessage({ type: "REFRESH_PROXIES" });
    renderStatus({ ...data, bypassCount: Number(bypassCountEl.textContent) || 0 });
  } finally {
    refreshBtn.disabled = false;
    refreshBtn.textContent = "Refresh Proxy Pool";
  }
});

clearMemoryBtn.addEventListener("click", async () => {
  const data = await browser.runtime.sendMessage({ type: "CLEAR_MEMORY" });
  renderStatus({ ...data, bypassCount: Number(bypassCountEl.textContent) || 0 });
});

debugBtn.addEventListener("click", () => {
  browser.tabs.create({ url: browser.runtime.getURL("src/debug/debug.html") });
});

loadStatus();
