const CACHE_DURATION_MS = 10 * 60 * 1000; // 10 minutes
const walletCache = new Map();
const funderCache = new Map();
const tokenHistoryCache = new Map();
const scanResults = new Map();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "CHECK_WALLET_AGE") {
    checkWalletAge(message.address).then(sendResponse);
    return true;
  }
  if (message.type === "CHECK_WALLET_FUNDER") {
    checkWalletFunder(message.address).then(sendResponse);
    return true;
  }
  if (message.type === "CHECK_TOKEN_HISTORY") {
    checkTokenHistory(message.address).then(sendResponse);
    return true;
  }
  if (message.type === "STORE_SCAN_RESULT") {
    scanResults.set(message.result.address, message.result);
    sendResponse({ success: true });
    return true;
  }
  if (message.type === "GET_SCAN_RESULTS") {
    sendResponse(Array.from(scanResults.values()));
    return true;
  }
  if (message.type === "CLEAR_SCAN_RESULTS") {
    scanResults.clear();
    sendResponse({ success: true });
    return true;
  }
  if (message.type === "GET_CLUSTER_DATA") {
    getClusterData().then(sendResponse);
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

// ── Wallet Age ──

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

// ── Wallet Funder (Cluster Detection) ──

async function checkWalletFunder(address) {
  const cached = funderCache.get(address);
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION_MS) {
    return cached.data;
  }

  try {
    const settings = await getSettings();
    const apiKey = settings.heliusApiKey;

    if (!apiKey) {
      return { error: "Cle API Helius manquante", address, status: "no_api_key" };
    }

    const data = await fetchWalletFunder(address, apiKey);
    funderCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address, funder: null };
  }
}

async function fetchWalletFunder(address, apiKey) {
  const url = `https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${apiKey}&limit=100&type=TRANSFER`;

  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    return await fetchWalletFunderRpc(address, apiKey);
  }

  const txs = await response.json();
  if (!Array.isArray(txs) || txs.length === 0) {
    return { address, funder: null, funderAmount: null, status: "no_funding" };
  }

  // Look through transactions (newest first) for SOL transfers IN to this wallet
  // We want the earliest one, so check all and pick the oldest
  let earliestFunder = null;
  let earliestTime = Infinity;
  let funderAmount = 0;

  for (const tx of txs) {
    const timestamp = tx.timestamp || 0;
    const nativeTransfers = tx.nativeTransfers || [];

    for (const transfer of nativeTransfers) {
      if (
        transfer.toUserAccount === address &&
        transfer.fromUserAccount !== address &&
        transfer.fromUserAccount !== "11111111111111111111111111111111" &&
        transfer.amount > 0 &&
        timestamp < earliestTime
      ) {
        earliestFunder = transfer.fromUserAccount;
        earliestTime = timestamp;
        funderAmount = transfer.amount / 1e9; // lamports to SOL
      }
    }
  }

  if (!earliestFunder) {
    return { address, funder: null, funderAmount: null, status: "no_funding" };
  }

  return {
    address,
    funder: earliestFunder,
    funderAmount: Math.round(funderAmount * 1000) / 1000,
    status: "ok",
  };
}

async function fetchWalletFunderRpc(address, apiKey) {
  const rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${apiKey}`;

  // Get the oldest signatures
  let oldestSigs = [];
  let before = undefined;

  while (true) {
    const params = { limit: 1000 };
    if (before) params.before = before;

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

    if (!response.ok) break;
    const json = await response.json();
    if (json.error) break;

    const sigs = json.result || [];
    if (sigs.length === 0) break;

    oldestSigs = sigs;
    if (sigs.length < 1000) break;
    before = sigs[sigs.length - 1].signature;
  }

  if (oldestSigs.length === 0) {
    return { address, funder: null, funderAmount: null, status: "no_funding" };
  }

  // Get the oldest transaction details
  const oldestSig = oldestSigs[oldestSigs.length - 1].signature;
  const txUrl = `https://api.helius.xyz/v0/transactions/?api-key=${apiKey}`;
  const txResponse = await fetch(txUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transactions: [oldestSig] }),
  });

  if (!txResponse.ok) {
    return { address, funder: null, funderAmount: null, status: "rpc_error" };
  }

  const txData = await txResponse.json();
  if (!Array.isArray(txData) || txData.length === 0) {
    return { address, funder: null, funderAmount: null, status: "no_tx_data" };
  }

  const tx = txData[0];
  const nativeTransfers = tx.nativeTransfers || [];

  for (const transfer of nativeTransfers) {
    if (
      transfer.toUserAccount === address &&
      transfer.fromUserAccount !== address &&
      transfer.fromUserAccount !== "11111111111111111111111111111111" &&
      transfer.amount > 0
    ) {
      return {
        address,
        funder: transfer.fromUserAccount,
        funderAmount: Math.round((transfer.amount / 1e9) * 1000) / 1000,
        status: "ok",
      };
    }
  }

  return { address, funder: null, funderAmount: null, status: "no_funding" };
}

// ── Token Creation History ──

async function checkTokenHistory(address) {
  const cached = tokenHistoryCache.get(address);
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION_MS) {
    return cached.data;
  }

  try {
    const settings = await getSettings();
    const apiKey = settings.heliusApiKey;

    if (!apiKey) {
      return { error: "Cle API Helius manquante", address, status: "no_api_key" };
    }

    const data = await fetchTokenHistory(address, apiKey);
    tokenHistoryCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address, tokensCreated: [] };
  }
}

async function fetchTokenHistory(address, apiKey) {
  const url = `https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${apiKey}&limit=100`;

  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    return { address, tokensCreated: [], status: "api_error" };
  }

  const txs = await response.json();
  if (!Array.isArray(txs)) {
    return { address, tokensCreated: [], status: "invalid_response" };
  }

  const tokensCreated = [];
  const seenMints = new Set();

  for (const tx of txs) {
    const type = tx.type || "";
    const source = tx.source || "";

    // Detect token creation events
    if (
      type === "CREATE" ||
      type === "TOKEN_MINT" ||
      type === "CREATE_MERKLE_TREE" ||
      source === "PUMP_FUN" ||
      type === "COMPRESSED_NFT_MINT"
    ) {
      const tokenTransfers = tx.tokenTransfers || [];
      for (const tt of tokenTransfers) {
        if (tt.mint && !seenMints.has(tt.mint)) {
          seenMints.add(tt.mint);
          tokensCreated.push({
            mint: tt.mint,
            timestamp: tx.timestamp,
            type: type,
            source: source,
          });
        }
      }

      // Also check instructions for InitializeMint
      const instructions = tx.instructions || [];
      for (const ix of instructions) {
        const accounts = ix.accounts || [];
        if (
          ix.programId === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" &&
          accounts.length >= 2
        ) {
          const mint = accounts[0];
          if (mint && !seenMints.has(mint)) {
            seenMints.add(mint);
            tokensCreated.push({
              mint: mint,
              timestamp: tx.timestamp,
              type: "INIT_MINT",
              source: source || "UNKNOWN",
            });
          }
        }
      }
    }
  }

  return {
    address,
    tokensCreated,
    tokenCount: tokensCreated.length,
    status: "ok",
  };
}

// ── Cluster Analysis ──

async function getClusterData() {
  const results = Array.from(scanResults.values());
  const clusters = {};

  for (const result of results) {
    if (result.funder) {
      if (!clusters[result.funder]) {
        clusters[result.funder] = [];
      }
      clusters[result.funder].push({
        address: result.address,
        ageDays: result.ageDays,
        funderAmount: result.funderAmount,
      });
    }
  }

  // Only return clusters with 2+ wallets (same funder)
  const suspiciousClusters = {};
  for (const [funder, wallets] of Object.entries(clusters)) {
    if (wallets.length >= 2) {
      suspiciousClusters[funder] = wallets;
    }
  }

  return {
    clusters: suspiciousClusters,
    totalClusters: Object.keys(suspiciousClusters).length,
    totalWalletsInClusters: Object.values(suspiciousClusters).reduce(
      (sum, w) => sum + w.length,
      0
    ),
  };
}
