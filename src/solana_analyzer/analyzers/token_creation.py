"""Token creation analyzer.

Detects when a wallet has created (minted) a new token on Solana,
identifies the token mint address, and the program used.
"""

from __future__ import annotations

import logging
from typing import Any

from solana_analyzer.clients.helius import HeliusClient
from solana_analyzer.clients.solana_rpc import FluxRpcClient
from solana_analyzer.models import RpcProvider, TokenCreationInfo

logger = logging.getLogger(__name__)

KNOWN_TOKEN_LAUNCHPADS = {
    "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "pump.fun",
    "TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM": "pump.fun (migration)",
    "MoonCVVNZFSYkqNXP6bxHLPl6A4JInA9CCmmp7KCK4D": "moonshot",
    "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo": "meteora",
    "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "raydium",
    "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C": "raydium CPMM",
    "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK": "raydium CLMM",
}


class TokenCreationAnalyzer:
    def __init__(
        self,
        helius: HeliusClient,
        fluxrpc: FluxRpcClient,
        provider: RpcProvider = RpcProvider.HELIUS,
    ) -> None:
        self.helius = helius
        self.fluxrpc = fluxrpc
        self.provider = provider

    async def find_token_creator(self, token_mint: str) -> TokenCreationInfo | None:
        """Find who created a specific token by analyzing its first transaction."""
        if self.provider == RpcProvider.HELIUS:
            return await self._find_creator_helius(token_mint)
        return await self._find_creator_rpc(token_mint)

    async def _find_creator_helius(self, token_mint: str) -> TokenCreationInfo | None:
        """Use Helius enhanced API to find the token creator."""
        try:
            txs = await self.helius.get_enhanced_transactions(token_mint, limit=100)
        except Exception:
            logger.exception("Failed to get transactions for token %s", token_mint)
            return None

        txs.sort(key=lambda t: t.get("timestamp", 0) or 0)

        for tx in txs:
            tx_type = tx.get("type", "")
            if tx_type in (
                "CREATE",
                "INIT_MINT",
                "CREATE_MINT",
                "TOKEN_MINT",
                "COMPRESSED_NFT_MINT",
            ):
                creator = self._extract_creator_from_enhanced(tx)
                if creator:
                    return TokenCreationInfo(
                        token_mint=token_mint,
                        creator_wallet=creator,
                        transaction_signature=tx.get("signature", ""),
                        timestamp=tx.get("timestamp"),
                        program=self._detect_program(tx),
                    )

            if "tokenTransfers" in tx:
                for tt in tx["tokenTransfers"]:
                    if tt.get("mint") == token_mint and tt.get("tokenStandard") in (
                        "Fungible",
                        "FungibleAsset",
                    ):
                        creator = tx.get("feePayer")
                        if creator:
                            return TokenCreationInfo(
                                token_mint=token_mint,
                                creator_wallet=creator,
                                transaction_signature=tx.get("signature", ""),
                                timestamp=tx.get("timestamp"),
                                program=self._detect_program(tx),
                            )

        if txs:
            first_tx = txs[0]
            fee_payer = first_tx.get("feePayer")
            if fee_payer:
                return TokenCreationInfo(
                    token_mint=token_mint,
                    creator_wallet=fee_payer,
                    transaction_signature=first_tx.get("signature", ""),
                    timestamp=first_tx.get("timestamp"),
                    program=self._detect_program(first_tx),
                )
        return None

    async def _find_creator_rpc(self, token_mint: str) -> TokenCreationInfo | None:
        """Use standard RPC to find the token creator."""
        sigs = await self.fluxrpc.get_signatures_for_address(token_mint, limit=100)
        if not sigs:
            return None

        sigs.sort(key=lambda s: s.get("slot", 0))
        oldest_sig = sigs[0]["signature"]

        tx = await self.fluxrpc.get_transaction(oldest_sig)
        if not tx:
            return None

        message = tx.get("transaction", {}).get("message", {})
        account_keys = message.get("accountKeys", [])
        fee_payer = None
        if account_keys:
            first_key = account_keys[0]
            if isinstance(first_key, dict):
                fee_payer = first_key.get("pubkey")
            else:
                fee_payer = first_key

        program = self._detect_program_from_raw(tx)

        if fee_payer:
            return TokenCreationInfo(
                token_mint=token_mint,
                creator_wallet=fee_payer,
                transaction_signature=oldest_sig,
                timestamp=tx.get("blockTime"),
                program=program,
            )
        return None

    async def find_tokens_created_by(self, wallet_address: str) -> list[TokenCreationInfo]:
        """Find all tokens that a wallet has created."""
        tokens: list[TokenCreationInfo] = []

        if self.provider == RpcProvider.HELIUS:
            try:
                txs = await self.helius.get_enhanced_transactions(wallet_address, limit=100)
            except Exception:
                logger.exception(
                    "Failed to get transactions for wallet %s", wallet_address
                )
                return tokens

            seen_mints: set[str] = set()
            for tx in txs:
                if tx.get("feePayer") != wallet_address:
                    continue

                for tt in tx.get("tokenTransfers", []):
                    mint = tt.get("mint", "")
                    if mint and mint not in seen_mints:
                        token_amount = tt.get("tokenAmount", 0)
                        if token_amount and token_amount > 0:
                            from_account = tt.get("fromUserAccount", "")
                            if not from_account or from_account == "":
                                seen_mints.add(mint)
                                tokens.append(
                                    TokenCreationInfo(
                                        token_mint=mint,
                                        creator_wallet=wallet_address,
                                        transaction_signature=tx.get("signature", ""),
                                        timestamp=tx.get("timestamp"),
                                        program=self._detect_program(tx),
                                    )
                                )
        return tokens

    def _extract_creator_from_enhanced(self, tx: dict[str, Any]) -> str | None:
        """Extract creator address from enhanced transaction data."""
        fee_payer = tx.get("feePayer")
        if fee_payer:
            return fee_payer

        instructions = tx.get("instructions", [])
        for ix in instructions:
            accounts = ix.get("accounts", [])
            if accounts:
                return accounts[0]
        return None

    def _detect_program(self, tx: dict[str, Any]) -> str | None:
        """Detect which launchpad/program was used from enhanced tx."""
        instructions = tx.get("instructions", [])
        for ix in instructions:
            program_id = ix.get("programId", "")
            if program_id in KNOWN_TOKEN_LAUNCHPADS:
                return KNOWN_TOKEN_LAUNCHPADS[program_id]

        account_data = tx.get("accountData", [])
        for ad in account_data:
            account = ad.get("account", "")
            if account in KNOWN_TOKEN_LAUNCHPADS:
                return KNOWN_TOKEN_LAUNCHPADS[account]

        source = tx.get("source", "")
        if source and source != "UNKNOWN":
            return source.lower()
        return None

    def _detect_program_from_raw(self, tx: dict[str, Any]) -> str | None:
        """Detect which program was used from raw transaction data."""
        message = tx.get("transaction", {}).get("message", {})
        for ix in message.get("instructions", []):
            program_id = ix.get("programId", "")
            if program_id in KNOWN_TOKEN_LAUNCHPADS:
                return KNOWN_TOKEN_LAUNCHPADS[program_id]
        return None
