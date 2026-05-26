const CACHE_DURATION_MS = 10 * 60 * 1000; // 10 minutes
const walletCache = new Map();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "CHECK_WALLET_AGE") {
    checkWalletAge(message.address).then(sendResponse);
    return true;
  }
  if (message.type === "GET_SETTINGS") {
    getSettings().then(sendResponse);
    return true;
  }
  if (message.type === "SAVE_SETTINGS") {
    saveSettings(message.settings).then(sendResponse);
    return true;
  }
});

async function getSettings() {
  const result = await chrome.storage.local.get("settings");
  return result.settings || getDefaultSettings();
}

function getDefaultSettings() {
  return {
    enabled: true,
    maxAgeDays: 7,
    highlightColor: "#ff4444",
    showBadge: true,
    autoScan: true,
    heliusApiKey: "",
  };
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
  const tabs = await chrome.tabs.query({ url: "https://solscan.io/*" });
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, {
      type: "SETTINGS_UPDATED",
      settings,
    });
  }
  return { success: true };
}

async function checkWalletAge(address) {
  const cached = walletCache.get(address);
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION_MS) {
    return cached.data;
  }

  try {
    const settings = await getSettings();
    const apiKey = settings.heliusApiKey;

    if (!apiKey) {
      return { error: "Cle API Helius manquante", address, status: "no_api_key" };
    }

    const data = await fetchWalletAge(address, apiKey);
    walletCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address };
  }
}

async function fetchWalletAge(address, apiKey) {
  const oldestBlockTime = await findOldestTransaction(address, apiKey);

  if (oldestBlockTime === null) {
    return {
      address,
      firstTxTime: null,
      ageDays: null,
      isNew: false,
      status: "no_transactions",
    };
  }

  const firstTxMs = oldestBlockTime * 1000;
  const ageDays = (Date.now() - firstTxMs) / (1000 * 60 * 60 * 24);

  return {
    address,
    firstTxTime: firstTxMs,
    ageDays: Math.round(ageDays * 10) / 10,
    isNew: null,
    status: "ok",
  };
}

async function findOldestTransaction(address, apiKey) {
  const rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${apiKey}`;
  let oldestBlockTime = null;
  let before = undefined;

  while (true) {
    const params = { limit: 1000 };
    if (before) {
      params.before = before;
    }

    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getSignaturesForAddress",
        params: [address, params],
      }),
    });

    if (!response.ok) {
      throw new Error(`Helius RPC error: ${response.status}`);
    }

    const json = await response.json();
    if (json.error) {
      throw new Error(`Helius RPC: ${json.error.message}`);
    }

    const sigs = json.result || [];
    if (sigs.length === 0) {
      break;
    }

    const lastSig = sigs[sigs.length - 1];
    if (lastSig.blockTime) {
      oldestBlockTime = lastSig.blockTime;
    }

    if (sigs.length < 1000) {
      break;
    }

    before = lastSig.signature;
  }

  return oldestBlockTime;
}
