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
    colorBtns: document.querySelectorAll(".color-btn"),
  };

  let currentSettings = await loadSettings();
  applyToUI(currentSettings);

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
      chrome.tabs.sendMessage(tab.id, { type: "SETTINGS_UPDATED", settings: currentSettings });
      elements.scanNow.textContent = "Scan lance !";
      setTimeout(() => {
        elements.scanNow.textContent = "Scanner cette page";
      }, 1500);
    } else {
      elements.scanNow.textContent = "Ouvrez Solscan d'abord";
      setTimeout(() => {
        elements.scanNow.textContent = "Scanner cette page";
      }, 2000);
    }
  });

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
