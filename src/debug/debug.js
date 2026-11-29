const tableWrap = document.getElementById("tableWrap");
const logBody = document.getElementById("logBody");
const activeBadge = document.getElementById("activeBadge");
const filterProbe = document.getElementById("filterProbe");
const filterProxy = document.getElementById("filterProxy");
const filterDirect = document.getElementById("filterDirect");
const searchInput = document.getElementById("searchInput");
const autoScrollToggle = document.getElementById("autoScrollToggle");
const pauseBtn = document.getElementById("pauseBtn");
const refreshPoolBtn = document.getElementById("refreshPoolBtn");
const clearBtn = document.getElementById("clearBtn");
const headerCols = Array.from(document.querySelectorAll(".log-table thead th[data-sort]"));

let allLogs = [];
let lastId = 0;
let paused = false;
let sortKey = "ts";
let sortDir = "asc"; // "asc" | "desc"

function formatTime(iso) {
  try {
    return iso.slice(11, 23);
  } catch {
    return "";
  }
}

function getSortValue(entry, key) {
  if (key === "ts") return entry.id;
  if (key === "category") return entry.category === "proxy" ? "PROXIED" : entry.category.toUpperCase();
  return String(entry[key] || "").toLowerCase();
}

function updateSortIndicators() {
  for (const th of headerCols) {
    const ind = th.querySelector(".sort-ind");
    if (th.dataset.sort === sortKey) {
      ind.textContent = sortDir === "asc" ? "▲" : "▼";
    } else {
      ind.textContent = "";
    }
  }
}

function renderLogs() {
  const showProbe = filterProbe.checked;
  const showProxy = filterProxy.checked;
  const showDirect = filterDirect.checked;
  const query = searchInput.value.trim().toLowerCase();

  const filtered = [];
  for (const entry of allLogs) {
    if (entry.category === "probe" && !showProbe) continue;
    if (entry.category === "proxy" && !showProxy) continue;
    if (entry.category === "direct" && !showDirect) continue;
    if (query) {
      const hay = `${entry.resourceType || ""} ${entry.message} ${entry.detail}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    filtered.push(entry);
  }

  filtered.sort((a, b) => {
    const va = getSortValue(a, sortKey);
    const vb = getSortValue(b, sortKey);
    let cmp = 0;
    if (typeof va === "number" && typeof vb === "number") {
      cmp = va - vb;
    } else {
      cmp = String(va).localeCompare(String(vb));
    }
    return sortDir === "asc" ? cmp : -cmp;
  });

  logBody.replaceChildren();
  const frag = document.createDocumentFragment();

  for (const entry of filtered) {
    const row = document.createElement("tr");
    row.className = `log-row cat-${entry.category} lvl-${entry.level}`;

    const ts = document.createElement("td");
    ts.className = "log-ts";
    ts.textContent = formatTime(entry.ts);

    const cat = document.createElement("td");
    cat.className = "log-cat";
    cat.textContent = entry.category === "proxy" ? "PROXIED" : entry.category.toUpperCase();

    const rtype = document.createElement("td");
    rtype.className = "log-type";
    rtype.textContent = entry.resourceType || "-";

    const msg = document.createElement("td");
    msg.className = "log-msg";
    msg.textContent = entry.message;

    const detail = document.createElement("td");
    detail.className = "log-detail";
    detail.textContent = entry.detail || "";

    row.append(ts, cat, rtype, msg, detail);
    frag.appendChild(row);
  }

  logBody.appendChild(frag);
  if (autoScrollToggle.checked && sortKey === "ts" && sortDir === "asc") {
    tableWrap.scrollTop = tableWrap.scrollHeight;
  }
}

headerCols.forEach((th) => {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    if (sortKey === key) {
      sortDir = sortDir === "asc" ? "desc" : "asc";
    } else {
      sortKey = key;
      sortDir = "asc";
    }
    updateSortIndicators();
    renderLogs();
  });
});

async function poll() {
  if (paused) return;
  try {
    const res = await browser.runtime.sendMessage({ type: "GET_LOGS", sinceId: lastId });
    if (res?.pool) {
      const p = res.pool.activeProxy;
      activeBadge.textContent = p
        ? `Active: ${p.type}://${p.host}:${p.port} (${res.pool.verifiedCount} verified)`
        : "Active: None";
    }
    if (Array.isArray(res?.logs) && res.logs.length > 0) {
      allLogs.push(...res.logs);
      if (allLogs.length > 1000) {
        allLogs = allLogs.slice(-1000);
      }
      lastId = res.logs[res.logs.length - 1].id;
      renderLogs();
    }
  } catch {
    // Ignore transient errors
  }
}

[filterProbe, filterProxy, filterDirect].forEach((el) => el.addEventListener("change", renderLogs));
searchInput.addEventListener("input", renderLogs);

pauseBtn.addEventListener("click", () => {
  paused = !paused;
  pauseBtn.textContent = paused ? "Resume" : "Pause";
});

refreshPoolBtn.addEventListener("click", async () => {
  refreshPoolBtn.disabled = true;
  refreshPoolBtn.textContent = "Probing...";
  try {
    await browser.runtime.sendMessage({ type: "REFRESH_PROXIES" });
    await poll();
  } finally {
    refreshPoolBtn.disabled = false;
    refreshPoolBtn.textContent = "Refresh Proxies";
  }
});

clearBtn.addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "CLEAR_LOGS" });
  allLogs = [];
  lastId = 0;
  renderLogs();
});

updateSortIndicators();
poll();
setInterval(poll, 1000);
