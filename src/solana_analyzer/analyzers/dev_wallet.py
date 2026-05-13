"""Dev wallet detector.

Identifies wallets that are likely controlled by the token creator:
- Freshly created wallets that bought the token very early
- Wallets that made unusually high profits
- Wallets with funding links to the creator
"""

from __future__ import annotations

import logging
import time
from typing import Any

from solana_analyzer.clients.helius import LAMPORTS_PER_SOL, HeliusClient
from solana_analyzer.clients.solana_rpc import FluxRpcClient
from solana_analyzer.models import DevWalletCandidate, EarlyBuyInfo, RpcProvider

logger = logging.getLogger(__name__)

EARLY_BUY_WINDOW_SECONDS = 300
MIN_PROFIT_MULTIPLIER = 5.0
MAX_WALLET_AGE_SECONDS = 86400


class DevWalletDetector:
    def __init__(
        self,
        helius: HeliusClient,
        fluxrpc: FluxRpcClient,
        provider: RpcProvider = RpcProvider.HELIUS,
    ) -> None:
        self.helius = helius
        self.fluxrpc = fluxrpc
        self.provider = provider

    async def find_early_buyers(
        self,
        token_mint: str,
        creation_timestamp: int | None = None,
        window_seconds: int = EARLY_BUY_WINDOW_SECONDS,
    ) -> list[dict[str, Any]]:
        """Find wallets that bought a token very early after creation."""
        if self.provider == RpcProvider.HELIUS:
            return await self._find_early_buyers_helius(
                token_mint, creation_timestamp, window_seconds
            )
        return await self._find_early_buyers_rpc(
            token_mint, creation_timestamp, window_seconds
        )

    async def _find_early_buyers_helius(
        self,
        token_mint: str,
        creation_timestamp: int | None,
        window_seconds: int,
    ) -> list[dict[str, Any]]:
        """Use Helius enhanced API to find early buyers."""
        try:
            txs = await self.helius.get_enhanced_transactions(token_mint, limit=100)
        except Exception:
            logger.exception("Failed to get transactions for token %s", token_mint)
            return []

        txs.sort(key=lambda t: t.get("timestamp", 0) or 0)

        if not creation_timestamp and txs:
            creation_timestamp = txs[0].get("timestamp", 0)

        if not creation_timestamp:
            return []

        cutoff = creation_timestamp + window_seconds
        early_buyers: list[dict[str, Any]] = []
        seen_wallets: set[str] = set()

        for tx in txs:
            ts = tx.get("timestamp", 0)
            if not ts or ts > cutoff:
                continue

            for tt in tx.get("tokenTransfers", []):
                if tt.get("mint") != token_mint:
                    continue

                buyer = tt.get("toUserAccount", "")
                if buyer and buyer not in seen_wallets:
                    amount = tt.get("tokenAmount", 0)
                    if amount and amount > 0:
                        seen_wallets.add(buyer)

                        sol_spent = 0.0
                        for nt in tx.get("nativeTransfers", []):
                            if nt.get("fromUserAccount") == buyer:
                                sol_spent += nt.get("amount", 0) / LAMPORTS_PER_SOL

                        early_buyers.append(
                            {
                                "wallet": buyer,
                                "token_amount": amount,
                                "sol_spent": sol_spent,
                                "timestamp": ts,
                                "signature": tx.get("signature", ""),
                                "seconds_after_creation": ts - creation_timestamp,
                            }
                        )

        return early_buyers

    async def _find_early_buyers_rpc(
        self,
        token_mint: str,
        creation_timestamp: int | None,
        window_seconds: int,
    ) -> list[dict[str, Any]]:
        """Use standard RPC to find early buyers."""
        sigs = await self.fluxrpc.get_signatures_for_address(token_mint, limit=100)
        if not sigs:
            return []

        sigs.sort(key=lambda s: s.get("slot", 0))

        if not creation_timestamp:
            first_tx = await self.fluxrpc.get_transaction(sigs[0]["signature"])
            if first_tx:
                creation_timestamp = first_tx.get("blockTime", 0)
        if not creation_timestamp:
            return []

        cutoff = creation_timestamp + window_seconds
        early_buyers: list[dict[str, Any]] = []
        seen_wallets: set[str] = set()

        for sig_info in sigs[:30]:
            tx = await self.fluxrpc.get_transaction(sig_info["signature"])
            if not tx:
                continue

            block_time = tx.get("blockTime", 0)
            if not block_time or block_time > cutoff:
                continue

            buyers = self._extract_token_buyers(tx, token_mint)
            for buyer_info in buyers:
                wallet = buyer_info["wallet"]
                if wallet not in seen_wallets:
                    seen_wallets.add(wallet)
                    buyer_info["timestamp"] = block_time
                    buyer_info["signature"] = sig_info["signature"]
                    buyer_info["seconds_after_creation"] = block_time - creation_timestamp
                    early_buyers.append(buyer_info)

        return early_buyers

    def _extract_token_buyers(
        self, tx: dict[str, Any], token_mint: str
    ) -> list[dict[str, Any]]:
        """Extract wallets that received tokens in a transaction (buyers)."""
        buyers: list[dict[str, Any]] = []
        pre_balances = tx.get("meta", {}).get("preTokenBalances", [])
        post_balances = tx.get("meta", {}).get("postTokenBalances", [])

        post_by_index: dict[int, dict[str, Any]] = {}
        for pb in post_balances:
            if pb.get("mint") == token_mint:
                post_by_index[pb.get("accountIndex", -1)] = pb

        pre_by_index: dict[int, dict[str, Any]] = {}
        for pb in pre_balances:
            if pb.get("mint") == token_mint:
                pre_by_index[pb.get("accountIndex", -1)] = pb

        for idx, post in post_by_index.items():
            post_amount = float(
                post.get("uiTokenAmount", {}).get("uiAmount", 0) or 0
            )
            pre = pre_by_index.get(idx)
            pre_amount = 0.0
            if pre:
                pre_amount = float(
                    pre.get("uiTokenAmount", {}).get("uiAmount", 0) or 0
                )

            if post_amount > pre_amount:
                owner = post.get("owner", "")
                if owner:
                    buyers.append(
                        {
                            "wallet": owner,
                            "token_amount": post_amount - pre_amount,
                            "sol_spent": 0.0,
                        }
                    )
        return buyers

    async def analyze_early_buyer(
        self,
        wallet_address: str,
        token_mint: str,
        buy_info: dict[str, Any],
        creator_wallet: str | None = None,
    ) -> DevWalletCandidate:
        """Analyze an early buyer to determine if they are a dev wallet."""
        candidate = DevWalletCandidate(wallet_address=wallet_address)

        early_buy = EarlyBuyInfo(
            token_mint=token_mint,
            buy_amount_sol=buy_info.get("sol_spent", 0),
            buy_timestamp=buy_info.get("timestamp", 0),
            transaction_signature=buy_info.get("signature", ""),
        )
        candidate.tokens_bought_early.append(early_buy)

        wallet_age = await self._estimate_wallet_age(wallet_address)
        candidate.wallet_age_seconds = wallet_age

        if wallet_age is not None and wallet_age < MAX_WALLET_AGE_SECONDS:
            candidate.link_evidence.append(
                f"Wallet created recently "
                f"({wallet_age // 3600}h {(wallet_age % 3600) // 60}m before token launch)"
            )

        if creator_wallet:
            linked = await self._check_funding_link(wallet_address, creator_wallet)
            if linked:
                candidate.linked_to_creator = True
                candidate.link_evidence.append(
                    f"Funding link found to creator wallet {creator_wallet}"
                )

        pnl = await self._estimate_pnl(wallet_address, token_mint)
        if pnl is not None:
            candidate.total_profit_sol = pnl
            early_buy.pnl_sol = pnl
            if pnl > 0:
                candidate.link_evidence.append(
                    f"High profit: {pnl:.2f} SOL"
                )

        return candidate

    async def _estimate_wallet_age(self, wallet_address: str) -> int | None:
        """Estimate wallet age by finding its earliest transaction."""
        if self.provider == RpcProvider.HELIUS:
            sigs = await self.helius.get_signatures_for_address(wallet_address, limit=1)
        else:
            sigs = await self.fluxrpc.get_signatures_for_address(wallet_address, limit=1)

        if not sigs:
            return None

        all_sigs = sigs
        if self.provider == RpcProvider.HELIUS:
            all_sigs = await self.helius.get_all_transactions_for_address(
                wallet_address, max_pages=2
            )
        else:
            all_sigs = await self.fluxrpc.get_all_transactions_for_address(
                wallet_address, max_pages=2
            )

        if not all_sigs:
            return None

        all_sigs.sort(key=lambda s: s.get("slot", 0))
        oldest = all_sigs[0]
        block_time = oldest.get("blockTime")
        if block_time:
            return int(time.time()) - block_time
        return None

    async def _check_funding_link(
        self, wallet: str, creator: str
    ) -> bool:
        """Check if there's a direct or indirect funding link between wallets."""
        from solana_analyzer.analyzers.funding import FundingAnalyzer

        analyzer = FundingAnalyzer(self.helius, self.fluxrpc, self.provider)
        chain = await analyzer.trace_funding_chain(wallet, max_depth=3)
        for link in chain:
            if link.source_wallet == creator:
                return True
        return False

    async def _estimate_pnl(self, wallet: str, token_mint: str) -> float | None:
        """Estimate profit/loss for a wallet on a specific token."""
        if self.provider != RpcProvider.HELIUS:
            return None

        try:
            txs = await self.helius.get_enhanced_transactions(wallet, limit=100)
        except Exception:
            return None

        total_sol_in = 0.0
        total_sol_out = 0.0

        for tx in txs:
            has_token = False
            for tt in tx.get("tokenTransfers", []):
                if tt.get("mint") == token_mint:
                    has_token = True
                    break
            if not has_token:
                continue

            for nt in tx.get("nativeTransfers", []):
                if nt.get("fromUserAccount") == wallet:
                    total_sol_out += nt.get("amount", 0) / LAMPORTS_PER_SOL
                if nt.get("toUserAccount") == wallet:
                    total_sol_in += nt.get("amount", 0) / LAMPORTS_PER_SOL

        if total_sol_out == 0 and total_sol_in == 0:
            return None
        return total_sol_in - total_sol_out

    async def detect_dev_wallets(
        self,
        token_mint: str,
        creator_wallet: str | None = None,
        creation_timestamp: int | None = None,
    ) -> list[DevWalletCandidate]:
        """Full dev wallet detection pipeline."""
        early_buyers = await self.find_early_buyers(
            token_mint, creation_timestamp
        )

        candidates: list[DevWalletCandidate] = []
        for buyer in early_buyers:
            wallet = buyer["wallet"]
            if wallet == creator_wallet:
                continue

            candidate = await self.analyze_early_buyer(
                wallet, token_mint, buyer, creator_wallet
            )

            is_suspicious = (
                candidate.linked_to_creator
                or (
                    candidate.wallet_age_seconds is not None
                    and candidate.wallet_age_seconds < MAX_WALLET_AGE_SECONDS
                )
                or candidate.total_profit_sol > 1.0
            )

            if is_suspicious:
                candidates.append(candidate)

        candidates.sort(key=lambda c: c.total_profit_sol, reverse=True)
        return candidates
