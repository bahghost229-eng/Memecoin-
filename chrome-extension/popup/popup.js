document.addEventListener("DOMContentLoaded", async () => {
  const elements = {
    enabled: document.getElementById("enabled"),
    heliusApiKey: document.getElementById("heliusApiKey"),
    toggleKeyVisibility: document.getElementById("toggleKeyVisibility"),
    apiKeyStatus: document.getElementById("apiKeyStatus"),
    maxAgeDays: document.getElementById("maxAgeDays"),
    maxAgeDaysValue: document.getElementById("maxAgeDaysValue"),
    showBadge: document.getElementById("showBadge"),
    autoScan: document.getElementById("autoScan"),
    scanNow: document.getElementById("scanNow"),
    exportCsv: document.getElementById("exportCsv"),
    exportStatus: document.getElementById("exportStatus"),
    clusterInfo: document.getElementById("clusterInfo"),
    colorBtns: document.querySelectorAll(".color-btn"),
  };

  let currentSettings = await loadSettings();
  applyToUI(currentSettings);
  refreshClusterInfo();

  elements.enabled.addEventListener("change", () => save());
  elements.showBadge.addEventListener("change", () => save());
  elements.autoScan.addEventListener("change", () => save());

  let apiKeyTimer = null;
  elements.heliusApiKey.addEventListener("input", () => {
    clearTimeout(apiKeyTimer);
    apiKeyTimer = setTimeout(() => save(), 800);
  });

  elements.toggleKeyVisibility.addEventListener("click", () => {
    const input = elements.heliusApiKey;
    input.type = input.type === "password" ? "text" : "password";
  });

  elements.maxAgeDays.addEventListener("input", () => {
    elements.maxAgeDaysValue.textContent = elements.maxAgeDays.value;
  });
  elements.maxAgeDays.addEventListener("change", () => save());

  elements.colorBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      elements.colorBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      save();
    });
  });

  elements.scanNow.addEventListener("click", async () => {
    if (!currentSettings.heliusApiKey) {
      elements.scanNow.textContent = "Entrez la cle API d'abord";
      setTimeout(() => {
        elements.scanNow.textContent = "Scanner cette page";
      }, 2000);
      return;
    }

    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tab && tab.url && tab.url.includes("solscan.io")) {
      chrome.tabs.sendMessage(tab.id, {
        type: "SETTINGS_UPDATED",
        settings: currentSettings,
      });
      elements.scanNow.textContent = "Scan lance !";
      setTimeout(() => {
        elements.scanNow.textContent = "Scanner cette page";
        refreshClusterInfo();
      }, 3000);
    } else {
      elements.scanNow.textContent = "Ouvrez Solscan d'abord";
      setTimeout(() => {
        elements.scanNow.textContent = "Scanner cette page";
      }, 2000);
    }
  });

  // Export CSV
  elements.exportCsv.addEventListener("click", async () => {
    const results = await chrome.runtime.sendMessage({
      type: "GET_SCAN_RESULTS",
    });

    if (!results || results.length === 0) {
      elements.exportStatus.textContent = "Aucun resultat a exporter";
      elements.exportStatus.className = "export-status warning";
      setTimeout(() => {
        elements.exportStatus.textContent = "";
      }, 3000);
      return;
    }

    const csvHeader =
      "Adresse,Age (jours),Premiere TX,Est Nouveau,Financeur,Montant Financement (SOL),Tokens Crees,Tokens (details)\n";
    const csvRows = results.map((r) => {
      const firstTx = r.firstTxTime
        ? new Date(r.firstTxTime).toISOString()
        : "";
      const tokenDetails = (r.tokensCreated || [])
        .map((t) => `${t.mint}(${t.source || t.type})`)
        .join("; ");
      return [
        r.address,
        r.ageDays ?? "",
        firstTx,
        r.isNew ? "Oui" : "Non",
        r.funder || "",
        r.funderAmount ?? "",
        r.tokenCount || 0,
        `"${tokenDetails}"`,
      ].join(",");
    });

    const csvContent = csvHeader + csvRows.join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `solscan-wallets-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    elements.exportStatus.textContent = `${results.length} wallets exportes`;
    elements.exportStatus.className = "export-status ok";
    setTimeout(() => {
      elements.exportStatus.textContent = "";
    }, 3000);
  });

  async function refreshClusterInfo() {
    const clusterData = await chrome.runtime.sendMessage({
      type: "GET_CLUSTER_DATA",
    });

    if (
      !clusterData ||
      !clusterData.clusters ||
      clusterData.totalClusters === 0
    ) {
      elements.clusterInfo.innerHTML =
        '<p class="cluster-empty">Aucun cluster detecte pour le moment</p>';
      return;
    }

    let html = `<div class="cluster-stats">
      <span class="stat">${clusterData.totalClusters} cluster${clusterData.totalClusters > 1 ? "s" : ""}</span>
      <span class="stat-sep">&bull;</span>
      <span class="stat">${clusterData.totalWalletsInClusters} wallets lies</span>
    </div>`;

    for (const [funder, wallets] of Object.entries(clusterData.clusters)) {
      const short = funder.slice(0, 4) + "..." + funder.slice(-4);
      html += `<div class="cluster-card">
        <div class="cluster-header">
          <span class="cluster-funder" title="${funder}">Financeur: ${short}</span>
          <span class="cluster-count">${wallets.length} wallets</span>
        </div>
        <div class="cluster-wallets">`;

      for (const w of wallets) {
        const wShort = w.address.slice(0, 4) + "..." + w.address.slice(-4);
        const ageLabel =
          w.ageDays !== null ? `${Math.round(w.ageDays)}j` : "?";
        html += `<span class="cluster-wallet" title="${w.address}">${wShort} (${ageLabel})</span>`;
      }

      html += `</div></div>`;
    }

    elements.clusterInfo.innerHTML = html;
  }

  function applyToUI(s) {
    elements.enabled.checked = s.enabled;
    elements.heliusApiKey.value = s.heliusApiKey || "";
    elements.maxAgeDays.value = s.maxAgeDays;
    elements.maxAgeDaysValue.textContent = s.maxAgeDays;
    elements.showBadge.checked = s.showBadge;
    elements.autoScan.checked = s.autoScan;
    updateApiKeyStatus(s.heliusApiKey);

    elements.colorBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.color === s.highlightColor);
    });
  }

  function updateApiKeyStatus(key) {
    if (key && key.length > 10) {
      elements.apiKeyStatus.textContent = "Cle API configuree";
      elements.apiKeyStatus.className = "api-status ok";
    } else if (key && key.length > 0) {
      elements.apiKeyStatus.textContent = "Cle API trop courte";
      elements.apiKeyStatus.className = "api-status error";
    } else {
      elements.apiKeyStatus.textContent = "Cle API requise pour le scan";
      elements.apiKeyStatus.className = "api-status warning";
    }
  }

  function getFromUI() {
    const activeColor = document.querySelector(".color-btn.active");
    return {
      enabled: elements.enabled.checked,
      heliusApiKey: elements.heliusApiKey.value.trim(),
      maxAgeDays: parseInt(elements.maxAgeDays.value, 10),
      highlightColor: activeColor ? activeColor.dataset.color : "#ff4444",
      showBadge: elements.showBadge.checked,
      autoScan: elements.autoScan.checked,
    };
  }

  async function save() {
    currentSettings = getFromUI();
    updateApiKeyStatus(currentSettings.heliusApiKey);
    await chrome.runtime.sendMessage({
      type: "SAVE_SETTINGS",
      settings: currentSettings,
    });
  }

  async function loadSettings() {
    return await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  }
});
