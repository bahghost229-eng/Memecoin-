document.addEventListener("DOMContentLoaded", async () => {
  const el = {
    enabled: document.getElementById("enabled"),
    heliusApiKey: document.getElementById("heliusApiKey"),
    toggleKeyVisibility: document.getElementById("toggleKeyVisibility"),
    apiKeyStatus: document.getElementById("apiKeyStatus"),
    maxAgeDays: document.getElementById("maxAgeDays"),
    maxAgeDaysValue: document.getElementById("maxAgeDaysValue"),
    notifyClusterSize: document.getElementById("notifyClusterSize"),
    notifyClusterSizeValue: document.getElementById("notifyClusterSizeValue"),
    showBadge: document.getElementById("showBadge"),
    autoScan: document.getElementById("autoScan"),
    scanNow: document.getElementById("scanNow"),
    exportCsv: document.getElementById("exportCsv"),
    exportStatus: document.getElementById("exportStatus"),
    clusterInfo: document.getElementById("clusterInfo"),
    bundlingInfo: document.getElementById("bundlingInfo"),
    funderAddress: document.getElementById("funderAddress"),
    profileBtn: document.getElementById("profileBtn"),
    funderResult: document.getElementById("funderResult"),
    refreshAnalysis: document.getElementById("refreshAnalysis"),
    blacklistAddress: document.getElementById("blacklistAddress"),
    addBlacklist: document.getElementById("addBlacklist"),
    blacklistList: document.getElementById("blacklistList"),
    historyCount: document.getElementById("historyCount"),
    clearHistory: document.getElementById("clearHistory"),
    historyList: document.getElementById("historyList"),
    colorBtns: document.querySelectorAll(".color-btn"),
    tabs: document.querySelectorAll(".tab"),
    tabContents: document.querySelectorAll(".tab-content"),
  };

  let currentSettings = await loadSettings();
  applyToUI(currentSettings);

  // ── Tabs ──
  el.tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      el.tabs.forEach((t) => t.classList.remove("active"));
      el.tabContents.forEach((c) => c.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(`tab-${tab.dataset.tab}`).classList.add("active");

      if (tab.dataset.tab === "analysis") {
        refreshClusterInfo();
        refreshBundlingInfo();
      } else if (tab.dataset.tab === "blacklist") {
        refreshBlacklist();
      } else if (tab.dataset.tab === "history") {
        refreshHistory();
      }
    });
  });

  // ── Settings Events ──
  el.enabled.addEventListener("change", () => save());
  el.showBadge.addEventListener("change", () => save());
  el.autoScan.addEventListener("change", () => save());

  let apiKeyTimer = null;
  el.heliusApiKey.addEventListener("input", () => {
    clearTimeout(apiKeyTimer);
    apiKeyTimer = setTimeout(() => save(), 800);
  });

  el.toggleKeyVisibility.addEventListener("click", () => {
    el.heliusApiKey.type = el.heliusApiKey.type === "password" ? "text" : "password";
  });

  el.maxAgeDays.addEventListener("input", () => {
    el.maxAgeDaysValue.textContent = el.maxAgeDays.value;
  });
  el.maxAgeDays.addEventListener("change", () => save());

  el.notifyClusterSize.addEventListener("input", () => {
    el.notifyClusterSizeValue.textContent = el.notifyClusterSize.value;
  });
  el.notifyClusterSize.addEventListener("change", () => save());

  el.colorBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      el.colorBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      save();
    });
  });

  // ── Scan Button ──
  el.scanNow.addEventListener("click", async () => {
    if (!currentSettings.heliusApiKey) {
      flashText(el.scanNow, "Entrez la cle API d'abord", "Scanner cette page");
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url?.includes("solscan.io")) {
      chrome.tabs.sendMessage(tab.id, { type: "SETTINGS_UPDATED", settings: currentSettings });
      flashText(el.scanNow, "Scan lance !", "Scanner cette page", 3000);
    } else {
      flashText(el.scanNow, "Ouvrez Solscan d'abord", "Scanner cette page");
    }
  });

  // ── Export CSV ──
  el.exportCsv.addEventListener("click", async () => {
    const results = await msg({ type: "GET_SCAN_RESULTS" });
    if (!results || results.length === 0) {
      showStatus(el.exportStatus, "Aucun resultat a exporter", "warning");
      return;
    }

    const header = "Adresse,Age (jours),Premiere TX,Est Nouveau,Score Risque,Financeur,Montant (SOL),Cluster Size,Tokens Crees,Blackliste,Tokens (details)\n";
    const rows = results.map((r) => {
      const firstTx = r.firstTxTime ? new Date(r.firstTxTime).toISOString() : "";
      const tokens = (r.tokensCreated || []).map((t) => `${t.mint}(${t.source || t.type})`).join("; ");
      return [
        r.address, r.ageDays ?? "", firstTx, r.isNew ? "Oui" : "Non",
        r.riskScore || 0, r.funder || "", r.funderAmount ?? "",
        r.clusterSize || 0, r.tokenCount || 0, r.isBlacklisted ? "Oui" : "Non",
        `"${tokens}"`,
      ].join(",");
    });

    downloadCSV(header + rows.join("\n"), `solscan-wallets-${dateStr()}.csv`);
    showStatus(el.exportStatus, `${results.length} wallets exportes`, "ok");
  });

  // ── Profiling ──
  el.profileBtn.addEventListener("click", async () => {
    const addr = el.funderAddress.value.trim();
    if (!addr || addr.length < 30) {
      el.funderResult.innerHTML = '<p class="error-text">Adresse invalide</p>';
      return;
    }
    el.funderResult.innerHTML = '<p class="loading-text">Profiling en cours...</p>';
    const profile = await msg({ type: "PROFILE_FUNDER", address: addr });

    if (profile.error) {
      el.funderResult.innerHTML = `<p class="error-text">${profile.error}</p>`;
      return;
    }

    el.funderResult.innerHTML = `
      <div class="profile-card">
        <div class="profile-row"><span>Adresse</span><span class="mono" title="${profile.address}">${shortAddr(profile.address)}</span></div>
        <div class="profile-row"><span>Age</span><span>${profile.funderAgeDays !== null ? Math.round(profile.funderAgeDays) + " jours" : "Inconnu"}</span></div>
        <div class="profile-row"><span>Wallets finances</span><span class="highlight">${profile.totalWalletsFunded}</span></div>
        <div class="profile-row"><span>Montant total envoye</span><span>${profile.totalAmountSent} SOL</span></div>
        <div class="profile-row"><span>Destinataires uniques</span><span>${profile.uniqueRecipients}</span></div>
        <div class="profile-row"><span>Blackliste</span><span class="${profile.isBlacklisted ? "danger" : ""}">${profile.isBlacklisted ? "OUI" : "Non"}</span></div>
        ${profile.isBlacklisted ? "" : `<button class="btn-blacklist-small" data-addr="${profile.address}">Blacklister</button>`}
      </div>
    `;

    const blBtn = el.funderResult.querySelector(".btn-blacklist-small");
    if (blBtn) {
      blBtn.addEventListener("click", async () => {
        await msg({ type: "ADD_BLACKLIST", address: blBtn.dataset.addr });
        blBtn.textContent = "Blackliste !";
        blBtn.disabled = true;
      });
    }
  });

  // ── Refresh Analysis ──
  el.refreshAnalysis.addEventListener("click", () => {
    refreshClusterInfo();
    refreshBundlingInfo();
  });

  // ── Blacklist ──
  el.addBlacklist.addEventListener("click", async () => {
    const addr = el.blacklistAddress.value.trim();
    if (!addr || addr.length < 30) return;
    await msg({ type: "ADD_BLACKLIST", address: addr });
    el.blacklistAddress.value = "";
    refreshBlacklist();
  });

  // ── History ──
  el.clearHistory.addEventListener("click", async () => {
    await msg({ type: "CLEAR_SCAN_HISTORY" });
    refreshHistory();
  });

  // ── Data refresh functions ──

  async function refreshClusterInfo() {
    const data = await msg({ type: "GET_CLUSTER_DATA" });
    if (!data || !data.clusters || data.totalClusters === 0) {
      el.clusterInfo.innerHTML = '<p class="cluster-empty">Aucun cluster detecte</p>';
      return;
    }

    let html = `<div class="cluster-stats">
      <span class="stat">${data.totalClusters} cluster${data.totalClusters > 1 ? "s" : ""}</span>
      <span class="stat-sep">&bull;</span>
      <span class="stat">${data.totalWalletsInClusters} wallets lies</span>
    </div>`;

    for (const [funder, wallets] of Object.entries(data.clusters)) {
      const short = shortAddr(funder);
      html += `<div class="cluster-card">
        <div class="cluster-header">
          <span class="cluster-funder" title="${funder}">Financeur: ${short}</span>
          <span class="cluster-count">${wallets.length} wallets</span>
        </div>
        <div class="cluster-wallets">`;
      for (const w of wallets) {
        const wShort = shortAddr(w.address);
        const ageLabel = w.ageDays !== null ? `${Math.round(w.ageDays)}j` : "?";
        html += `<span class="cluster-wallet" title="${w.address}">${wShort} (${ageLabel})</span>`;
      }
      html += `</div>
        <div class="cluster-actions">
          <button class="btn-profile-cluster" data-funder="${funder}">Profiler</button>
          <button class="btn-blacklist-cluster" data-funder="${funder}">Blacklister</button>
        </div>
      </div>`;
    }

    el.clusterInfo.innerHTML = html;

    el.clusterInfo.querySelectorAll(".btn-profile-cluster").forEach((btn) => {
      btn.addEventListener("click", () => {
        el.funderAddress.value = btn.dataset.funder;
        el.profileBtn.click();
      });
    });

    el.clusterInfo.querySelectorAll(".btn-blacklist-cluster").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await msg({ type: "ADD_BLACKLIST", address: btn.dataset.funder });
        btn.textContent = "Blackliste !";
        btn.disabled = true;
      });
    });
  }

  async function refreshBundlingInfo() {
    const data = await msg({ type: "DETECT_BUNDLING" });
    if (!data || data.totalBundles === 0) {
      el.bundlingInfo.innerHTML = '<p class="cluster-empty">Aucun bundling detecte</p>';
      return;
    }

    let html = `<div class="cluster-stats">
      <span class="stat">${data.totalBundles} bundle${data.totalBundles > 1 ? "s" : ""}</span>
      <span class="stat-sep">&bull;</span>
      <span class="stat">${data.totalWalletsInBundles} wallets impliques</span>
    </div>`;

    for (const bundle of data.bundles.slice(0, 10)) {
      const mintShort = shortAddr(bundle.mint);
      const timeStr = bundle.timeSpanSec < 60
        ? `${bundle.timeSpanSec}s`
        : `${Math.round(bundle.timeSpanSec / 60)}min`;

      html += `<div class="bundle-card">
        <div class="bundle-header">
          <span class="bundle-token" title="${bundle.mint}">Token: ${mintShort}</span>
          <span class="bundle-meta">${bundle.count} wallets en ${timeStr}</span>
        </div>
        <div class="cluster-wallets">`;
      for (const w of bundle.wallets) {
        html += `<span class="cluster-wallet" title="${w.address}">${shortAddr(w.address)}</span>`;
      }
      html += `</div></div>`;
    }

    el.bundlingInfo.innerHTML = html;
  }

  async function refreshBlacklist() {
    const list = await msg({ type: "GET_BLACKLIST" });
    if (!list || list.length === 0) {
      el.blacklistList.innerHTML = '<p class="cluster-empty">Aucun financeur blackliste</p>';
      return;
    }

    let html = "";
    for (const addr of list) {
      html += `<div class="blacklist-item">
        <span class="mono" title="${addr}">${shortAddr(addr)}</span>
        <button class="btn-remove-blacklist" data-addr="${addr}" title="Retirer">&times;</button>
      </div>`;
    }
    el.blacklistList.innerHTML = html;

    el.blacklistList.querySelectorAll(".btn-remove-blacklist").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await msg({ type: "REMOVE_BLACKLIST", address: btn.dataset.addr });
        refreshBlacklist();
      });
    });
  }

  async function refreshHistory() {
    const history = await msg({ type: "GET_SCAN_HISTORY" });
    el.historyCount.textContent = `${history.length} wallets`;

    if (!history || history.length === 0) {
      el.historyList.innerHTML = '<p class="cluster-empty">Aucun scan dans l\'historique</p>';
      return;
    }

    let html = "";
    const grouped = {};
    for (const entry of history.slice(0, 100)) {
      const date = new Date(entry.scannedAt).toLocaleDateString();
      if (!grouped[date]) grouped[date] = [];
      grouped[date].push(entry);
    }

    for (const [date, entries] of Object.entries(grouped)) {
      html += `<div class="history-date">${date}</div>`;
      for (const e of entries) {
        const riskClass = e.riskScore >= 70 ? "high" : e.riskScore >= 40 ? "medium" : e.riskScore >= 20 ? "low" : "safe";
        html += `<div class="history-item">
          <span class="mono" title="${e.address}">${shortAddr(e.address)}</span>
          <span class="risk-dot risk-${riskClass}" title="Score: ${e.riskScore || 0}">${e.riskScore || 0}</span>
          <span class="history-age">${e.ageDays !== null ? Math.round(e.ageDays) + "j" : "?"}</span>
          ${e.isBlacklisted ? '<span class="history-bl">BL</span>' : ""}
        </div>`;
      }
    }

    el.historyList.innerHTML = html;
  }

  // ── Helpers ──

  function msg(data) {
    return chrome.runtime.sendMessage(data);
  }

  function shortAddr(addr) {
    if (!addr || addr.length < 10) return addr || "?";
    return addr.slice(0, 4) + "..." + addr.slice(-4);
  }

  function dateStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function flashText(btn, text, original, delay = 2000) {
    btn.textContent = text;
    setTimeout(() => { btn.textContent = original; }, delay);
  }

  function showStatus(elem, text, type) {
    elem.textContent = text;
    elem.className = `export-status ${type}`;
    setTimeout(() => { elem.textContent = ""; }, 3000);
  }

  function downloadCSV(content, filename) {
    const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function applyToUI(s) {
    el.enabled.checked = s.enabled;
    el.heliusApiKey.value = s.heliusApiKey || "";
    el.maxAgeDays.value = s.maxAgeDays;
    el.maxAgeDaysValue.textContent = s.maxAgeDays;
    el.notifyClusterSize.value = s.notifyClusterSize || 5;
    el.notifyClusterSizeValue.textContent = s.notifyClusterSize || 5;
    el.showBadge.checked = s.showBadge;
    el.autoScan.checked = s.autoScan;
    updateApiKeyStatus(s.heliusApiKey);

    el.colorBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.color === s.highlightColor);
    });
  }

  function updateApiKeyStatus(key) {
    if (key && key.length > 10) {
      el.apiKeyStatus.textContent = "Cle API configuree";
      el.apiKeyStatus.className = "api-status ok";
    } else if (key && key.length > 0) {
      el.apiKeyStatus.textContent = "Cle API trop courte";
      el.apiKeyStatus.className = "api-status error";
    } else {
      el.apiKeyStatus.textContent = "Cle API requise pour le scan";
      el.apiKeyStatus.className = "api-status warning";
    }
  }

  function getFromUI() {
    const activeColor = document.querySelector(".color-btn.active");
    return {
      enabled: el.enabled.checked,
      heliusApiKey: el.heliusApiKey.value.trim(),
      maxAgeDays: parseInt(el.maxAgeDays.value, 10),
      highlightColor: activeColor ? activeColor.dataset.color : "#ff4444",
      showBadge: el.showBadge.checked,
      autoScan: el.autoScan.checked,
      notifyClusterSize: parseInt(el.notifyClusterSize.value, 10),
    };
  }

  async function save() {
    currentSettings = getFromUI();
    updateApiKeyStatus(currentSettings.heliusApiKey);
    await msg({ type: "SAVE_SETTINGS", settings: currentSettings });
  }

  async function loadSettings() {
    return await msg({ type: "GET_SETTINGS" });
  }
});
