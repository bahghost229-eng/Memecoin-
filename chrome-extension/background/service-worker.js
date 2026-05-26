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

    const data = await fetchWalletFirstTxHelius(address, apiKey);
    walletCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address };
  }
}

async function fetchWalletFirstTxHelius(address, apiKey) {
  const signatures = await getOldestSignatures(address, apiKey);

  if (!signatures || signatures.length === 0) {
    return {
      address,
      firstTxTime: null,
      ageDays: null,
      isNew: false,
      status: "no_transactions",
    };
  }

  const oldest = signatures[signatures.length - 1];
  const blockTime = oldest.blockTime;

  if (!blockTime) {
    return {
      address,
      firstTxTime: null,
      ageDays: null,
      isNew: false,
      status: "no_timestamp",
    };
  }

  const firstTxMs = blockTime * 1000;
  const ageDays = (Date.now() - firstTxMs) / (1000 * 60 * 60 * 24);

  return {
    address,
    firstTxTime: firstTxMs,
    ageDays: Math.round(ageDays * 10) / 10,
    isNew: null,
    status: "ok",
  };
}

async function getOldestSignatures(address, apiKey) {
  const url = `https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${apiKey}&limit=1&type=TRANSFER&sortOrder=asc`;

  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (response.ok) {
    const txs = await response.json();
    if (txs.length > 0) {
      return [{ blockTime: txs[0].timestamp }];
    }
  }

  const rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${apiKey}`;
  let allSigs = [];
  let before = undefined;
  let keepGoing = true;

  while (keepGoing) {
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "getSignaturesForAddress",
      params: [address, { limit: 1000 }],
    };
    if (before) {
      body.params[1].before = before;
    }

    const rpcResponse = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!rpcResponse.ok) {
      throw new Error(`Helius RPC error: ${rpcResponse.status}`);
    }

    const rpcJson = await rpcResponse.json();
    if (rpcJson.error) {
      throw new Error(`Helius RPC: ${rpcJson.error.message}`);
    }

    const sigs = rpcJson.result || [];
    if (sigs.length === 0) {
      keepGoing = false;
    } else {
      allSigs = sigs;
      if (sigs.length < 1000) {
        keepGoing = false;
      } else {
        before = sigs[sigs.length - 1].signature;
      }
    }
  }

  return allSigs;
}
