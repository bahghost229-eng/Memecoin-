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
    const data = await fetchWalletFirstTx(address);
    walletCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address };
  }
}

async function fetchWalletFirstTx(address) {
  const url =
    `https://api-v2.solscan.io/v2/account/transfer?address=${address}` +
    `&page=1&page_size=1&sort_by=block_time&sort_order=asc`;

  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Origin: "https://solscan.io",
      Referer: "https://solscan.io/",
    },
  });

  if (!response.ok) {
    const proUrl =
      `https://pro-api.solscan.io/v2.0/account/transfer?address=${address}` +
      `&page=1&page_size=1&sort_by=block_time&sort_order=asc`;

    const proResponse = await fetch(proUrl, {
      headers: {
        Accept: "application/json",
        Origin: "https://solscan.io",
        Referer: "https://solscan.io/",
      },
    });

    if (!proResponse.ok) {
      throw new Error(`API error: ${response.status}`);
    }

    return parseTransferResponse(await proResponse.json(), address);
  }

  return parseTransferResponse(await response.json(), address);
}

function parseTransferResponse(json, address) {
  const transfers = json.data?.items || json.data || [];

  if (!transfers.length) {
    return {
      address,
      firstTxTime: null,
      ageDays: null,
      isNew: false,
      status: "no_transactions",
    };
  }

  const firstTx = transfers[0];
  const firstTxTime = firstTx.block_time || firstTx.blockTime;

  if (!firstTxTime) {
    return {
      address,
      firstTxTime: null,
      ageDays: null,
      isNew: false,
      status: "no_timestamp",
    };
  }

  const firstTxMs = firstTxTime * 1000;
  const ageDays = (Date.now() - firstTxMs) / (1000 * 60 * 60 * 24);

  return {
    address,
    firstTxTime: firstTxMs,
    ageDays: Math.round(ageDays * 10) / 10,
    isNew: null, // will be determined by content script based on settings
    status: "ok",
  };
}
