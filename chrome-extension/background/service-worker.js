const CACHE_DURATION_MS = 10 * 60 * 1000;
const walletCache = new Map();
const funderCache = new Map();
const tokenHistoryCache = new Map();
const scanResults = new Map();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handlers = {
    CHECK_WALLET_AGE: () => checkWalletAge(message.address),
    CHECK_WALLET_FUNDER: () => checkWalletFunder(message.address),
    CHECK_TOKEN_HISTORY: () => checkTokenHistory(message.address),
    STORE_SCAN_RESULT: () => {
      scanResults.set(message.result.address, message.result);
      saveScanHistory(message.result);
      return Promise.resolve({ success: true });
    },
    GET_SCAN_RESULTS: () => Promise.resolve(Array.from(scanResults.values())),
    CLEAR_SCAN_RESULTS: () => {
      scanResults.clear();
      return Promise.resolve({ success: true });
    },
    GET_CLUSTER_DATA: () => getClusterData(),
    GET_SETTINGS: () => getSettings(),
    SAVE_SETTINGS: () => saveSettings(message.settings),
    COMPUTE_RISK_SCORE: () => Promise.resolve(computeRiskScore(message.walletData)),
    PROFILE_FUNDER: () => profileFunder(message.address),
    DETECT_BUNDLING: () => detectBundling(),
    ADD_BLACKLIST: () => addToBlacklist(message.address),
    REMOVE_BLACKLIST: () => removeFromBlacklist(message.address),
    GET_BLACKLIST: () => getBlacklist(),
    CHECK_BLACKLIST: () => checkBlacklist(message.address),
    GET_SCAN_HISTORY: () => getScanHistory(),
    CLEAR_SCAN_HISTORY: () => clearScanHistory(),
  };

  const handler = handlers[message.type];
  if (handler) {
    handler().then(sendResponse);
    return true;
  }
});

// ── Settings ──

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
    notifyClusterSize: 5,
  };
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
  const tabs = await chrome.tabs.query({ url: "https://solscan.io/*" });
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, { type: "SETTINGS_UPDATED", settings });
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
    if (!apiKey) return { error: "Cle API Helius manquante", address, status: "no_api_key" };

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
    return { address, firstTxTime: null, ageDays: null, isNew: false, status: "no_transactions" };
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

    if (!response.ok) throw new Error(`Helius RPC error: ${response.status}`);
    const json = await response.json();
    if (json.error) throw new Error(`Helius RPC: ${json.error.message}`);

    const sigs = json.result || [];
    if (sigs.length === 0) break;

    const lastSig = sigs[sigs.length - 1];
    if (lastSig.blockTime) oldestBlockTime = lastSig.blockTime;
    if (sigs.length < 1000) break;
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
    if (!apiKey) return { error: "Cle API Helius manquante", address, status: "no_api_key" };

    const data = await fetchWalletFunder(address, apiKey);
    funderCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address, funder: null };
  }
}

async function fetchWalletFunder(address, apiKey) {
  const url = `https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${apiKey}&limit=100&type=TRANSFER`;
  const response = await fetch(url, { headers: { Accept: "application/json" } });

  if (!response.ok) return await fetchWalletFunderRpc(address, apiKey);

  const txs = await response.json();
  if (!Array.isArray(txs) || txs.length === 0) {
    return { address, funder: null, funderAmount: null, status: "no_funding" };
  }

  let earliestFunder = null;
  let earliestTime = Infinity;
  let funderAmount = 0;

  for (const tx of txs) {
    const timestamp = tx.timestamp || 0;
    for (const transfer of (tx.nativeTransfers || [])) {
      if (
        transfer.toUserAccount === address &&
        transfer.fromUserAccount !== address &&
        transfer.fromUserAccount !== "11111111111111111111111111111111" &&
        transfer.amount > 0 &&
        timestamp < earliestTime
      ) {
        earliestFunder = transfer.fromUserAccount;
        earliestTime = timestamp;
        funderAmount = transfer.amount / 1e9;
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

  for (const transfer of (txData[0].nativeTransfers || [])) {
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
    if (!apiKey) return { error: "Cle API Helius manquante", address, status: "no_api_key" };

    const data = await fetchTokenHistory(address, apiKey);
    tokenHistoryCache.set(address, { data, timestamp: Date.now() });
    return data;
  } catch (error) {
    return { error: error.message, address, tokensCreated: [] };
  }
}

async function fetchTokenHistory(address, apiKey) {
  const url = `https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${apiKey}&limit=100`;
  const response = await fetch(url, { headers: { Accept: "application/json" } });

  if (!response.ok) return { address, tokensCreated: [], status: "api_error" };

  const txs = await response.json();
  if (!Array.isArray(txs)) return { address, tokensCreated: [], status: "invalid_response" };

  const tokensCreated = [];
  const seenMints = new Set();

  for (const tx of txs) {
    const type = tx.type || "";
    const source = tx.source || "";

    if (
      type === "CREATE" || type === "TOKEN_MINT" ||
      type === "CREATE_MERKLE_TREE" || source === "PUMP_FUN" ||
      type === "COMPRESSED_NFT_MINT"
    ) {
      for (const tt of (tx.tokenTransfers || [])) {
        if (tt.mint && !seenMints.has(tt.mint)) {
          seenMints.add(tt.mint);
          tokensCreated.push({ mint: tt.mint, timestamp: tx.timestamp, type, source });
        }
      }

      for (const ix of (tx.instructions || [])) {
        if (
          ix.programId === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" &&
          (ix.accounts || []).length >= 2
        ) {
          const mint = ix.accounts[0];
          if (mint && !seenMints.has(mint)) {
            seenMints.add(mint);
            tokensCreated.push({ mint, timestamp: tx.timestamp, type: "INIT_MINT", source: source || "UNKNOWN" });
          }
        }
      }
    }
  }

  return { address, tokensCreated, tokenCount: tokensCreated.length, status: "ok" };
}

// ── Cluster Analysis ──

async function getClusterData() {
  const results = Array.from(scanResults.values());
  const clusters = {};

  for (const result of results) {
    if (result.funder) {
      if (!clusters[result.funder]) clusters[result.funder] = [];
      clusters[result.funder].push({
        address: result.address,
        ageDays: result.ageDays,
        funderAmount: result.funderAmount,
        tokenCount: result.tokenCount || 0,
      });
    }
  }

  const suspiciousClusters = {};
  for (const [funder, wallets] of Object.entries(clusters)) {
    if (wallets.length >= 2) suspiciousClusters[funder] = wallets;
  }

  // Check if any cluster exceeds notification threshold
  const settings = await getSettings();
  const threshold = settings.notifyClusterSize || 5;
  let biggestClusterSize = 0;

  for (const wallets of Object.values(suspiciousClusters)) {
    if (wallets.length > biggestClusterSize) biggestClusterSize = wallets.length;
  }

  const shouldNotify = biggestClusterSize >= threshold;

  return {
    clusters: suspiciousClusters,
    totalClusters: Object.keys(suspiciousClusters).length,
    totalWalletsInClusters: Object.values(suspiciousClusters).reduce((s, w) => s + w.length, 0),
    biggestClusterSize,
    shouldNotify,
  };
}

// ── Risk Score (0-100) ──

function computeRiskScore(data) {
  if (!data) return { score: 0, factors: [] };

  let score = 0;
  const factors = [];

  // Age factor (0-30 pts): younger = riskier
  if (data.ageDays !== null && data.ageDays !== undefined) {
    if (data.ageDays < 1) {
      score += 30;
      factors.push({ name: "Wallet tres recent (< 1 jour)", points: 30 });
    } else if (data.ageDays < 3) {
      score += 25;
      factors.push({ name: "Wallet recent (< 3 jours)", points: 25 });
    } else if (data.ageDays < 7) {
      score += 15;
      factors.push({ name: "Wallet jeune (< 7 jours)", points: 15 });
    } else if (data.ageDays < 30) {
      score += 5;
      factors.push({ name: "Wallet < 30 jours", points: 5 });
    }
  }

  // Token creation factor (0-25 pts)
  const tokenCount = data.tokenCount || 0;
  if (tokenCount >= 5) {
    score += 25;
    factors.push({ name: `Createur de ${tokenCount} tokens`, points: 25 });
  } else if (tokenCount >= 2) {
    score += 15;
    factors.push({ name: `Createur de ${tokenCount} tokens`, points: 15 });
  } else if (tokenCount >= 1) {
    score += 10;
    factors.push({ name: "A cree 1 token", points: 10 });
  }

  // Cluster factor (0-25 pts)
  const clusterSize = data.clusterSize || 0;
  if (clusterSize >= 10) {
    score += 25;
    factors.push({ name: `Cluster de ${clusterSize} wallets`, points: 25 });
  } else if (clusterSize >= 5) {
    score += 20;
    factors.push({ name: `Cluster de ${clusterSize} wallets`, points: 20 });
  } else if (clusterSize >= 2) {
    score += 10;
    factors.push({ name: `Cluster de ${clusterSize} wallets`, points: 10 });
  }

  // Funding amount factor (0-10 pts)
  const funderAmount = data.funderAmount || 0;
  if (funderAmount > 0 && funderAmount < 0.01) {
    score += 10;
    factors.push({ name: "Micro-financement (< 0.01 SOL)", points: 10 });
  } else if (funderAmount >= 1 && funderAmount <= 2) {
    score += 5;
    factors.push({ name: "Financement standard (1-2 SOL)", points: 5 });
  }

  // Blacklisted funder (0-10 pts)
  if (data.isBlacklisted) {
    score += 10;
    factors.push({ name: "Financeur blackliste", points: 10 });
  }

  return { score: Math.min(score, 100), factors };
}

// ── Funder Profiling ──

async function profileFunder(funderAddress) {
  try {
    const settings = await getSettings();
    const apiKey = settings.heliusApiKey;
    if (!apiKey) return { error: "Cle API manquante", status: "no_api_key" };

    // Get all results with this funder from current scan
    const currentResults = Array.from(scanResults.values());
    const fundedWallets = currentResults.filter((r) => r.funder === funderAddress);

    // Get funder's own transaction history
    const url = `https://api.helius.xyz/v0/addresses/${funderAddress}/transactions?api-key=${apiKey}&limit=100&type=TRANSFER`;
    const response = await fetch(url, { headers: { Accept: "application/json" } });

    let totalFunded = fundedWallets.length;
    let totalAmountSent = 0;
    let uniqueRecipients = new Set();
    let funderAge = null;

    if (response.ok) {
      const txs = await response.json();
      if (Array.isArray(txs)) {
        for (const tx of txs) {
          for (const transfer of (tx.nativeTransfers || [])) {
            if (
              transfer.fromUserAccount === funderAddress &&
              transfer.toUserAccount !== funderAddress &&
              transfer.amount > 0
            ) {
              uniqueRecipients.add(transfer.toUserAccount);
              totalAmountSent += transfer.amount / 1e9;
            }
          }
        }
      }
    }

    totalFunded = Math.max(totalFunded, uniqueRecipients.size);

    // Get funder age
    const ageData = await fetchWalletAge(funderAddress, apiKey);
    if (ageData.status === "ok") {
      funderAge = ageData.ageDays;
    }

    // Check blacklist
    const blacklist = await getBlacklist();
    const isBlacklisted = blacklist.includes(funderAddress);

    return {
      address: funderAddress,
      totalWalletsFunded: totalFunded,
      totalAmountSent: Math.round(totalAmountSent * 1000) / 1000,
      uniqueRecipients: uniqueRecipients.size,
      funderAgeDays: funderAge,
      isBlacklisted,
      fundedWalletsOnPage: fundedWallets.map((w) => ({
        address: w.address,
        ageDays: w.ageDays,
        amount: w.funderAmount,
      })),
      status: "ok",
    };
  } catch (error) {
    return { error: error.message, address: funderAddress, status: "error" };
  }
}

// ── Bundling Detection ──

async function detectBundling() {
  const results = Array.from(scanResults.values());

  // Group wallets by tokens they interacted with
  const tokenBuyers = {};

  for (const result of results) {
    for (const token of (result.tokensCreated || [])) {
      if (!tokenBuyers[token.mint]) {
        tokenBuyers[token.mint] = [];
      }
      tokenBuyers[token.mint].push({
        address: result.address,
        timestamp: token.timestamp,
        funder: result.funder,
        ageDays: result.ageDays,
      });
    }
  }

  // Detect bundling: multiple wallets buying/interacting with same token within 5 minutes
  const bundles = [];
  const BUNDLE_WINDOW_SEC = 300; // 5 minutes

  for (const [mint, buyers] of Object.entries(tokenBuyers)) {
    if (buyers.length < 2) continue;

    // Sort by timestamp
    buyers.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

    // Find groups within the time window
    let group = [buyers[0]];

    for (let i = 1; i < buyers.length; i++) {
      const timeDiff = Math.abs((buyers[i].timestamp || 0) - (buyers[i - 1].timestamp || 0));
      if (timeDiff <= BUNDLE_WINDOW_SEC) {
        group.push(buyers[i]);
      } else {
        if (group.length >= 2) {
          bundles.push({
            mint,
            wallets: group,
            count: group.length,
            timeSpanSec: Math.abs(
              (group[group.length - 1].timestamp || 0) - (group[0].timestamp || 0)
            ),
          });
        }
        group = [buyers[i]];
      }
    }
    if (group.length >= 2) {
      bundles.push({
        mint,
        wallets: group,
        count: group.length,
        timeSpanSec: Math.abs(
          (group[group.length - 1].timestamp || 0) - (group[0].timestamp || 0)
        ),
      });
    }
  }

  bundles.sort((a, b) => b.count - a.count);

  return {
    bundles,
    totalBundles: bundles.length,
    totalWalletsInBundles: bundles.reduce((s, b) => s + b.count, 0),
  };
}

// ── Blacklist ──

async function getBlacklist() {
  const result = await chrome.storage.local.get("blacklist");
  return result.blacklist || [];
}

async function addToBlacklist(address) {
  const list = await getBlacklist();
  if (!list.includes(address)) {
    list.push(address);
    await chrome.storage.local.set({ blacklist: list });
  }
  return { success: true, blacklist: list };
}

async function removeFromBlacklist(address) {
  let list = await getBlacklist();
  list = list.filter((a) => a !== address);
  await chrome.storage.local.set({ blacklist: list });
  return { success: true, blacklist: list };
}

async function checkBlacklist(address) {
  const list = await getBlacklist();
  return { isBlacklisted: list.includes(address) };
}

// ── Scan History ──

async function saveScanHistory(result) {
  const data = await chrome.storage.local.get("scanHistory");
  const history = data.scanHistory || [];

  const entry = {
    ...result,
    scannedAt: Date.now(),
    pageUrl: "",
  };

  // Avoid duplicates (same address within last hour)
  const oneHourAgo = Date.now() - 3600000;
  const exists = history.find(
    (h) => h.address === result.address && h.scannedAt > oneHourAgo
  );

  if (!exists) {
    history.unshift(entry);
    // Keep only last 500 entries
    if (history.length > 500) history.length = 500;
    await chrome.storage.local.set({ scanHistory: history });
  }
}

async function getScanHistory() {
  const data = await chrome.storage.local.get("scanHistory");
  return data.scanHistory || [];
}

async function clearScanHistory() {
  await chrome.storage.local.set({ scanHistory: [] });
  return { success: true };
}
