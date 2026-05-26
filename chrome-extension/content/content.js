(() => {
  const SOLANA_ADDRESS_REGEX = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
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

    const batchSize = 5;
    const batch = links.slice(index, index + batchSize);
    const promises = batch.map(({ element, address }) =>
      checkAndAnnotate(element, address)
    );

    Promise.all(promises).then(() => {
      setTimeout(() => processBatch(links, index + batchSize), BATCH_DELAY_MS);
    });
  }

  async function checkAndAnnotate(element, address) {
    try {
      const result = await sendMessage({
        type: "CHECK_WALLET_AGE",
        address,
      });

      if (!result || result.error) return;
      if (result.status !== "ok") return;

      const isNew = result.ageDays !== null && result.ageDays <= settings.maxAgeDays;

      if (isNew) {
        annotateElement(element, result);
      }
    } catch (_err) {
      // silently ignore
    }
  }

  function annotateElement(element, result) {
    element.classList.add("solscan-fresh-wallet");
    element.style.setProperty(
      "--fresh-wallet-color",
      settings.highlightColor || "#ff4444"
    );

    if (settings.showBadge) {
      const existing = element.parentNode.querySelector(".fresh-wallet-badge");
      if (existing) return;

      const badge = document.createElement("span");
      badge.className = "fresh-wallet-badge";

      const ageText = formatAge(result.ageDays);
      badge.textContent = `NEW (${ageText})`;
      badge.title = `Wallet cree il y a ${ageText}\nPremiere tx: ${new Date(result.firstTxTime).toLocaleString()}`;

      element.parentNode.insertBefore(badge, element.nextSibling);
    }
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
    document
      .querySelectorAll(".solscan-fresh-wallet")
      .forEach((el) => el.classList.remove("solscan-fresh-wallet"));
    document
      .querySelectorAll(".fresh-wallet-badge")
      .forEach((el) => el.remove());
    // Reset processed elements tracking to allow re-scan
    // WeakSet doesn't have clear(), so we re-create the scan state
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
      if (hasNewNodes) {
        scanPage();
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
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
