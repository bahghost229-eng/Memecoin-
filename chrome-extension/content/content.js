(() => {
  const SCAN_INTERVAL_MS = 3000;
  const BATCH_DELAY_MS = 200;
  const processedElements = new WeakSet();
  let settings = null;
  let scanTimer = null;

  async function init() {
    settings = await sendMessage({ type: "GET_SETTINGS" });
    if (!settings?.enabled) return;

    scanPage();

    if (settings.autoScan) {
      observeDOM();
      scanTimer = setInterval(scanPage, SCAN_INTERVAL_MS);
    }
  }

  function sendMessage(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, resolve);
    });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "SETTINGS_UPDATED") {
      settings = message.settings;
      clearAnnotations();
      if (settings.enabled) {
        scanPage();
      }
    }
    if (message.type === "CLUSTER_ALERT") {
      showClusterAlert(message.clusterSize, message.funder);
    }
  });

  function scanPage() {
    if (!settings?.enabled) return;

    const links = document.querySelectorAll('a[href*="/account/"]');
    const addressLinks = [];

    for (const link of links) {
      if (processedElements.has(link)) continue;

      const href = link.getAttribute("href");
      if (!href) continue;

      const match = href.match(/\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/);
      if (!match) continue;

      const address = match[1];
      if (isKnownProgram(address)) continue;

      addressLinks.push({ element: link, address });
      processedElements.add(link);
    }

    processBatch(addressLinks, 0);
  }

  function processBatch(links, index) {
    if (index >= links.length) return;

    const batchSize = 3;
    const batch = links.slice(index, index + batchSize);
    const promises = batch.map(({ element, address }) =>
      checkAndAnnotate(element, address)
    );

    Promise.all(promises).then(() => {
      if (index + batchSize >= links.length) {
        checkForClusterAlerts();
      }
      setTimeout(() => processBatch(links, index + batchSize), BATCH_DELAY_MS);
    });
  }

  async function checkAndAnnotate(element, address) {
    try {
      const [ageResult, funderResult, tokenResult, blacklistResult] = await Promise.all([
        sendMessage({ type: "CHECK_WALLET_AGE", address }),
        sendMessage({ type: "CHECK_WALLET_FUNDER", address }),
        sendMessage({ type: "CHECK_TOKEN_HISTORY", address }),
        sendMessage({ type: "CHECK_BLACKLIST", address }),
      ]);

      if (!ageResult || ageResult.error) return;
      if (ageResult.status !== "ok") return;

      const isNew =
        ageResult.ageDays !== null && ageResult.ageDays <= settings.maxAgeDays;

      // Get cluster size for this wallet's funder
      let clusterSize = 0;
      if (funderResult?.funder) {
        const clusterData = await sendMessage({ type: "GET_CLUSTER_DATA" });
        if (clusterData?.clusters?.[funderResult.funder]) {
          clusterSize = clusterData.clusters[funderResult.funder].length;
        }
      }

      const isBlacklisted = blacklistResult?.isBlacklisted ||
        (funderResult?.funder && (await sendMessage({ type: "CHECK_BLACKLIST", address: funderResult.funder }))?.isBlacklisted);

      const scanData = {
        address,
        ageDays: ageResult.ageDays,
        firstTxTime: ageResult.firstTxTime,
        isNew,
        funder: funderResult?.funder || null,
        funderAmount: funderResult?.funderAmount || null,
        tokenCount: tokenResult?.tokenCount || 0,
        tokensCreated: tokenResult?.tokensCreated || [],
        clusterSize,
        isBlacklisted,
      };

      // Compute risk score
      const riskResult = await sendMessage({
        type: "COMPUTE_RISK_SCORE",
        walletData: scanData,
      });
      scanData.riskScore = riskResult?.score || 0;
      scanData.riskFactors = riskResult?.factors || [];

      sendMessage({ type: "STORE_SCAN_RESULT", result: scanData });

      if (isNew || scanData.riskScore >= 30) {
        annotateElement(element, scanData);
      }
    } catch (_err) {
      // silently ignore
    }
  }

  function annotateElement(element, data) {
    element.classList.add("solscan-fresh-wallet");

    // Color based on risk score
    let color = settings.highlightColor || "#ff4444";
    if (data.riskScore >= 70) color = "#f44336";
    else if (data.riskScore >= 40) color = "#ff9800";
    else if (data.riskScore >= 20) color = "#ffeb3b";

    element.style.setProperty("--fresh-wallet-color", color);

    if (settings.showBadge) {
      const existing = element.parentNode.querySelector(".fresh-wallet-info");
      if (existing) return;

      const container = document.createElement("span");
      container.className = "fresh-wallet-info";

      // Risk score badge
      const riskBadge = document.createElement("span");
      riskBadge.className = `risk-badge risk-${getRiskLevel(data.riskScore)}`;
      riskBadge.textContent = `${data.riskScore}`;
      const factorText = (data.riskFactors || [])
        .map((f) => `${f.name}: +${f.points}`)
        .join("\n");
      riskBadge.title = `Score de risque: ${data.riskScore}/100\n${factorText}`;
      container.appendChild(riskBadge);

      // Age badge
      if (data.isNew) {
        const badge = document.createElement("span");
        badge.className = "fresh-wallet-badge";
        const ageText = formatAge(data.ageDays);
        badge.textContent = `NEW (${ageText})`;

        let tooltipLines = [
          `Wallet cree il y a ${ageText}`,
          `1ere tx: ${new Date(data.firstTxTime).toLocaleString()}`,
        ];
        if (data.funder) {
          tooltipLines.push(`Financeur: ${shortAddr(data.funder)} (${data.funderAmount} SOL)`);
        }
        badge.title = tooltipLines.join("\n");
        container.appendChild(badge);
      }

      // Token creator badge
      if (data.tokenCount > 0) {
        const tokenBadge = document.createElement("span");
        tokenBadge.className = "token-creator-badge";
        tokenBadge.textContent = `${data.tokenCount} TOKEN${data.tokenCount > 1 ? "S" : ""}`;
        const tokenNames = (data.tokensCreated || [])
          .map((t) => `${shortAddr(t.mint)} (${t.source || t.type})`)
          .join("\n");
        tokenBadge.title = `Tokens crees:\n${tokenNames}`;
        container.appendChild(tokenBadge);
      }

      // Cluster badge
      if (data.funder) {
        const clusterBadge = document.createElement("span");
        clusterBadge.className = "cluster-badge";
        const clusterLabel = data.clusterSize >= 2
          ? `F: ${shortAddr(data.funder)} [${data.clusterSize}]`
          : `F: ${shortAddr(data.funder)}`;
        clusterBadge.textContent = clusterLabel;
        clusterBadge.title = `Finance par: ${data.funder}\nMontant: ${data.funderAmount} SOL\nCluster: ${data.clusterSize} wallet(s)`;
        container.appendChild(clusterBadge);
      }

      // Blacklist badge
      if (data.isBlacklisted) {
        const blBadge = document.createElement("span");
        blBadge.className = "blacklist-badge";
        blBadge.textContent = "BLACKLIST";
        blBadge.title = "Ce wallet ou son financeur est dans la blacklist";
        container.appendChild(blBadge);
      }

      element.parentNode.insertBefore(container, element.nextSibling);
    }
  }

  function getRiskLevel(score) {
    if (score >= 70) return "high";
    if (score >= 40) return "medium";
    if (score >= 20) return "low";
    return "safe";
  }

  async function checkForClusterAlerts() {
    const clusterData = await sendMessage({ type: "GET_CLUSTER_DATA" });
    if (clusterData?.shouldNotify) {
      showClusterAlert(clusterData.biggestClusterSize);
    }
  }

  function showClusterAlert(clusterSize) {
    const existing = document.getElementById("solscan-cluster-alert");
    if (existing) existing.remove();

    const alert = document.createElement("div");
    alert.id = "solscan-cluster-alert";
    alert.className = "cluster-alert";
    alert.innerHTML = `
      <div class="cluster-alert-content">
        <span class="cluster-alert-icon">&#9888;</span>
        <span class="cluster-alert-text">
          Cluster de <strong>${clusterSize} wallets</strong> detecte sur cette page !
          Meme financeur = manipulation potentielle.
        </span>
        <button class="cluster-alert-close" onclick="this.parentElement.parentElement.remove()">&#10005;</button>
      </div>
    `;
    document.body.appendChild(alert);

    setTimeout(() => {
      if (alert.parentNode) alert.remove();
    }, 15000);
  }

  function shortAddr(addr) {
    if (!addr || addr.length < 10) return addr || "?";
    return addr.slice(0, 4) + "..." + addr.slice(-4);
  }

  function formatAge(ageDays) {
    if (ageDays < 1) {
      const hours = Math.round(ageDays * 24);
      return hours <= 1 ? "< 1h" : `${hours}h`;
    }
    if (ageDays < 1.5) return "1 jour";
    return `${Math.round(ageDays)} jours`;
  }

  function clearAnnotations() {
    document.querySelectorAll(".solscan-fresh-wallet").forEach((el) => el.classList.remove("solscan-fresh-wallet"));
    document.querySelectorAll(".fresh-wallet-info").forEach((el) => el.remove());
    document.querySelectorAll(".fresh-wallet-badge").forEach((el) => el.remove());
    document.querySelectorAll("#solscan-cluster-alert").forEach((el) => el.remove());
  }

  function observeDOM() {
    const observer = new MutationObserver((mutations) => {
      let hasNewNodes = false;
      for (const mutation of mutations) {
        if (mutation.addedNodes.length > 0) {
          hasNewNodes = true;
          break;
        }
      }
      if (hasNewNodes) scanPage();
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  const KNOWN_PROGRAMS = new Set([
    "11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "ComputeBudget111111111111111111111111111111",
    "Vote111111111111111111111111111111111111111",
    "Stake11111111111111111111111111111111111111",
    "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
    "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
    "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
    "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  ]);

  function isKnownProgram(address) {
    return KNOWN_PROGRAMS.has(address);
  }

  init();
})();
