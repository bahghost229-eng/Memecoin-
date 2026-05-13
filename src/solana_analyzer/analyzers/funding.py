"""Wallet funding chain analyzer.

Traces SOL transfers to find who funded a wallet, then checks if
the funder has funded other wallets with the same amount pattern.
"""

from __future__ import annotations

import logging
from typing import Any

from solana_analyzer.clients.helius import LAMPORTS_PER_SOL, HeliusClient
from solana_analyzer.clients.solana_rpc import FluxRpcClient
from solana_analyzer.models import FunderAnalysis, FundingLink, RpcProvider, TokenCreationInfo

logger = logging.getLogger(__name__)


class FundingAnalyzer:
    def __init__(
        self,
        helius: HeliusClient,
        fluxrpc: FluxRpcClient,
        provider: RpcProvider = RpcProvider.HELIUS,
    ) -> None:
        self.helius = helius
        self.fluxrpc = fluxrpc
        self.provider = provider

    async def find_wallet_funder(self, wallet_address: str) -> FundingLink | None:
        """Find the first significant SOL transfer into a wallet (its funder)."""
        if self.provider == RpcProvider.HELIUS:
            return await self._find_funder_helius(wallet_address)
        return await self._find_funder_rpc(wallet_address)

    async def _find_funder_helius(self, wallet_address: str) -> FundingLink | None:
        """Use Helius enhanced transactions to find the funder."""
        try:
            txs = await self.helius.get_enhanced_transactions(wallet_address, limit=100)
        except Exception:
            logger.exception("Failed to get enhanced transactions for %s", wallet_address)
            return None

        sol_transfers: list[dict[str, Any]] = []
        for tx in reversed(txs):
            if tx.get("type") == "TRANSFER" or tx.get("type") == "SOL_TRANSFER":
                for transfer in tx.get("nativeTransfers", []):
                    if (
                        transfer.get("toUserAccount") == wallet_address
                        and transfer.get("fromUserAccount") != wallet_address
                    ):
                        sol_transfers.append(
                            {
                                "source": transfer["fromUserAccount"],
                                "amount": transfer.get("amount", 0) / LAMPORTS_PER_SOL,
                                "signature": tx.get("signature", ""),
                                "timestamp": tx.get("timestamp"),
                            }
                        )

            for transfer in tx.get("nativeTransfers", []):
                if (
                    transfer.get("toUserAccount") == wallet_address
                    and transfer.get("fromUserAccount") != wallet_address
                    and transfer.get("amount", 0) > 0
                ):
                    already_found = any(
                        s["signature"] == tx.get("signature", "") for s in sol_transfers
                    )
                    if not already_found:
                        sol_transfers.append(
                            {
                                "source": transfer["fromUserAccount"],
                                "amount": transfer["amount"] / LAMPORTS_PER_SOL,
                                "signature": tx.get("signature", ""),
                                "timestamp": tx.get("timestamp"),
                            }
                        )

        if not sol_transfers:
            return None

        sol_transfers.sort(key=lambda x: x.get("timestamp") or 0)
        first = sol_transfers[0]
        return FundingLink(
            source_wallet=first["source"],
            destination_wallet=wallet_address,
            amount_sol=first["amount"],
            transaction_signature=first["signature"],
            timestamp=first.get("timestamp"),
        )

    async def _find_funder_rpc(self, wallet_address: str) -> FundingLink | None:
        """Use standard RPC (FluxRPC) to find the funder by scanning early txs."""
        client = self.fluxrpc
        sigs = await client.get_signatures_for_address(wallet_address, limit=100)
        if not sigs:
            return None

        sigs.sort(key=lambda s: s.get("slot", 0))

        for sig_info in sigs[:20]:
            sig = sig_info["signature"]
            tx = await client.get_transaction(sig)
            if not tx:
                continue

            funder = self._extract_sol_transfer_to(tx, wallet_address)
            if funder:
                return FundingLink(
                    source_wallet=funder["source"],
                    destination_wallet=wallet_address,
                    amount_sol=funder["amount"],
                    transaction_signature=sig,
                    timestamp=tx.get("blockTime"),
                )
        return None

    def _extract_sol_transfer_to(
        self, tx: dict[str, Any], target: str
    ) -> dict[str, Any] | None:
        """Extract SOL transfer info from a parsed transaction."""
        message = tx.get("transaction", {}).get("message", {})
        instructions = message.get("instructions", [])

        for ix in instructions:
            parsed = ix.get("parsed")
            if not parsed:
                continue

            if ix.get("program") == "system" and parsed.get("type") == "transfer":
                info = parsed.get("info", {})
                if info.get("destination") == target and info.get("source") != target:
                    return {
                        "source": info["source"],
                        "amount": info.get("lamports", 0) / LAMPORTS_PER_SOL,
                    }

        inner_instructions = tx.get("meta", {}).get("innerInstructions", [])
        for inner in inner_instructions:
            for ix in inner.get("instructions", []):
                parsed = ix.get("parsed")
                if not parsed:
                    continue
                if ix.get("program") == "system" and parsed.get("type") == "transfer":
                    info = parsed.get("info", {})
                    if info.get("destination") == target and info.get("source") != target:
                        return {
                            "source": info["source"],
                            "amount": info.get("lamports", 0) / LAMPORTS_PER_SOL,
                        }
        return None

    async def trace_funding_chain(
        self, wallet_address: str, max_depth: int = 5
    ) -> list[FundingLink]:
        """Recursively trace the funding chain back to the original source."""
        chain: list[FundingLink] = []
        visited: set[str] = {wallet_address}
        current = wallet_address

        for _ in range(max_depth):
            link = await self.find_wallet_funder(current)
            if not link or link.source_wallet in visited:
                break
            chain.append(link)
            visited.add(link.source_wallet)
            current = link.source_wallet

        return chain

    async def analyze_funder(self, wallet_address: str) -> FunderAnalysis:
        """Full funder analysis: find funder, check if funder funded other wallets."""
        funder_link = await self.find_wallet_funder(wallet_address)
        if not funder_link:
            return FunderAnalysis(target_wallet=wallet_address)

        other_funded = await self._find_other_funded_wallets(
            funder_link.source_wallet, wallet_address, funder_link.amount_sol
        )

        tokens_from_funded = await self._find_tokens_created_by(
            [f.destination_wallet for f in other_funded]
        )

        same_amount = any(
            abs(f.amount_sol - funder_link.amount_sol) / max(funder_link.amount_sol, 0.001) < 0.05
            for f in other_funded
        )

        return FunderAnalysis(
            target_wallet=wallet_address,
            funder_wallet=funder_link.source_wallet,
            funding_amount_sol=funder_link.amount_sol,
            funding_tx=funder_link.transaction_signature,
            funder_also_funded=other_funded,
            tokens_created_by_funded_wallets=tokens_from_funded,
            same_amount_pattern=same_amount,
        )

    async def _find_other_funded_wallets(
        self, funder: str, exclude: str, reference_amount: float
    ) -> list[FundingLink]:
        """Find other wallets that the funder has sent SOL to."""
        funded: list[FundingLink] = []

        if self.provider == RpcProvider.HELIUS:
            try:
                txs = await self.helius.get_enhanced_transactions(funder, limit=100)
            except Exception:
                logger.exception("Failed to get transactions for funder %s", funder)
                return funded

            seen: set[str] = set()
            for tx in txs:
                for transfer in tx.get("nativeTransfers", []):
                    dest = transfer.get("toUserAccount", "")
                    source = transfer.get("fromUserAccount", "")
                    amount = transfer.get("amount", 0) / LAMPORTS_PER_SOL

                    if source == funder and dest != funder and dest != exclude and dest not in seen:
                        if amount >= 0.01:
                            seen.add(dest)
                            funded.append(
                                FundingLink(
                                    source_wallet=funder,
                                    destination_wallet=dest,
                                    amount_sol=amount,
                                    transaction_signature=tx.get("signature", ""),
                                    timestamp=tx.get("timestamp"),
                                )
                            )
        else:
            sigs = await self.fluxrpc.get_signatures_for_address(funder, limit=200)
            for sig_info in sigs[:50]:
                tx = await self.fluxrpc.get_transaction(sig_info["signature"])
                if not tx:
                    continue
                outgoing = self._extract_all_sol_transfers_from(tx, funder)
                for out in outgoing:
                    if out["destination"] != exclude and out["destination"] not in {
                        f.destination_wallet for f in funded
                    }:
                        funded.append(
                            FundingLink(
                                source_wallet=funder,
                                destination_wallet=out["destination"],
                                amount_sol=out["amount"],
                                transaction_signature=sig_info["signature"],
                                timestamp=tx.get("blockTime"),
                            )
                        )

        return funded

    def _extract_all_sol_transfers_from(
        self, tx: dict[str, Any], source: str
    ) -> list[dict[str, Any]]:
        """Extract all outgoing SOL transfers from a specific source in a tx."""
        transfers: list[dict[str, Any]] = []
        message = tx.get("transaction", {}).get("message", {})

        for ix in message.get("instructions", []):
            parsed = ix.get("parsed")
            if not parsed:
                continue
            if ix.get("program") == "system" and parsed.get("type") == "transfer":
                info = parsed.get("info", {})
                if info.get("source") == source and info.get("destination") != source:
                    transfers.append(
                        {
                            "destination": info["destination"],
                            "amount": info.get("lamports", 0) / LAMPORTS_PER_SOL,
                        }
                    )

        for inner in tx.get("meta", {}).get("innerInstructions", []):
            for ix in inner.get("instructions", []):
                parsed = ix.get("parsed")
                if not parsed:
                    continue
                if ix.get("program") == "system" and parsed.get("type") == "transfer":
                    info = parsed.get("info", {})
                    if info.get("source") == source and info.get("destination") != source:
                        transfers.append(
                            {
                                "destination": info["destination"],
                                "amount": info.get("lamports", 0) / LAMPORTS_PER_SOL,
                            }
                        )
        return transfers

    async def _find_tokens_created_by(
        self, wallets: list[str]
    ) -> list[TokenCreationInfo]:
        """Check if any of the given wallets have created tokens."""
        from solana_analyzer.analyzers.token_creation import TokenCreationAnalyzer

        analyzer = TokenCreationAnalyzer(self.helius, self.fluxrpc, self.provider)
        tokens: list[TokenCreationInfo] = []
        for wallet in wallets[:20]:
            created = await analyzer.find_tokens_created_by(wallet)
            tokens.extend(created)
        return tokens
