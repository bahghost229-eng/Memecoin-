"""Full investigation pipeline.

Orchestrates all analyzers to produce a complete investigation
of a memecoin token: creator, funding chain, dev wallets.
"""

from __future__ import annotations

import logging

from solana_analyzer.analyzers.dev_wallet import DevWalletDetector
from solana_analyzer.analyzers.funding import FundingAnalyzer
from solana_analyzer.analyzers.token_creation import TokenCreationAnalyzer
from solana_analyzer.clients.helius import HeliusClient
from solana_analyzer.clients.solana_rpc import FluxRpcClient
from solana_analyzer.models import (
    InvestigationResult,
    RpcProvider,
    WalletProfile,
)

logger = logging.getLogger(__name__)


class InvestigationService:
    def __init__(
        self,
        helius: HeliusClient,
        fluxrpc: FluxRpcClient,
    ) -> None:
        self.helius = helius
        self.fluxrpc = fluxrpc

    async def investigate_token(
        self,
        token_mint: str,
        max_depth: int = 3,
        provider: RpcProvider = RpcProvider.HELIUS,
    ) -> InvestigationResult:
        """Run a full investigation on a token."""
        result = InvestigationResult(token_mint=token_mint)

        token_analyzer = TokenCreationAnalyzer(self.helius, self.fluxrpc, provider)
        creation_info = await token_analyzer.find_token_creator(token_mint)

        if not creation_info:
            result.summary = (
                f"Could not find creation info for token {token_mint}. "
                "The token may not exist or its creation transaction is too old."
            )
            return result

        result.creator_wallet = creation_info.creator_wallet
        logger.info(
            "Token %s created by %s via %s",
            token_mint,
            creation_info.creator_wallet,
            creation_info.program,
        )

        funding_analyzer = FundingAnalyzer(self.helius, self.fluxrpc, provider)
        funder_analysis = await funding_analyzer.analyze_funder(creation_info.creator_wallet)
        result.creator_funding = funder_analysis

        funding_chain = await funding_analyzer.trace_funding_chain(
            creation_info.creator_wallet, max_depth=max_depth
        )
        result.funding_chain = funding_chain

        dev_detector = DevWalletDetector(self.helius, self.fluxrpc, provider)
        dev_candidates = await dev_detector.detect_dev_wallets(
            token_mint,
            creator_wallet=creation_info.creator_wallet,
            creation_timestamp=creation_info.timestamp,
        )
        result.dev_wallet_candidates = dev_candidates

        result.summary = self._build_summary(result, creation_info.program)
        return result

    async def investigate_wallet(
        self,
        wallet_address: str,
        max_depth: int = 3,
        provider: RpcProvider = RpcProvider.HELIUS,
    ) -> WalletProfile:
        """Build a full profile of a wallet."""
        profile = WalletProfile(address=wallet_address)

        if provider == RpcProvider.HELIUS:
            profile.sol_balance = await self.helius.get_balance(wallet_address)
        else:
            profile.sol_balance = await self.fluxrpc.get_balance(wallet_address)

        funding_analyzer = FundingAnalyzer(self.helius, self.fluxrpc, provider)

        funder_link = await funding_analyzer.find_wallet_funder(wallet_address)
        if funder_link:
            profile.funded_by.append(funder_link)

        funder_analysis = await funding_analyzer.analyze_funder(wallet_address)
        if funder_analysis.funder_also_funded:
            profile.funded_wallets = funder_analysis.funder_also_funded

        token_analyzer = TokenCreationAnalyzer(self.helius, self.fluxrpc, provider)
        tokens = await token_analyzer.find_tokens_created_by(wallet_address)
        profile.tokens_created = tokens

        if funder_analysis.same_amount_pattern:
            profile.is_suspicious = True
            profile.suspicion_reasons.append(
                "Funder wallet has funded multiple wallets with similar amounts"
            )

        if funder_analysis.tokens_created_by_funded_wallets:
            profile.is_suspicious = True
            profile.suspicion_reasons.append(
                f"Other wallets funded by the same source have created "
                f"{len(funder_analysis.tokens_created_by_funded_wallets)} token(s)"
            )

        if tokens:
            profile.suspicion_reasons.append(
                f"This wallet has created {len(tokens)} token(s)"
            )

        return profile

    def _build_summary(
        self, result: InvestigationResult, program: str | None
    ) -> str:
        lines: list[str] = []
        lines.append(f"=== Investigation: {result.token_mint} ===")

        if program:
            lines.append(f"Launchpad: {program}")

        lines.append(f"Creator: {result.creator_wallet}")

        if result.creator_funding:
            cf = result.creator_funding
            if cf.funder_wallet:
                lines.append(
                    f"Creator funded by: {cf.funder_wallet} "
                    f"({cf.funding_amount_sol:.4f} SOL)"
                )

                if cf.same_amount_pattern:
                    lines.append(
                        "WARNING: Funder has sent similar amounts to other wallets"
                    )

                if cf.funder_also_funded:
                    lines.append(
                        f"Funder also funded {len(cf.funder_also_funded)} other wallet(s)"
                    )

                if cf.tokens_created_by_funded_wallets:
                    lines.append(
                        f"WARNING: {len(cf.tokens_created_by_funded_wallets)} token(s) "
                        "created by wallets funded by the same source"
                    )
                    for t in cf.tokens_created_by_funded_wallets[:5]:
                        lines.append(f"  - {t.token_mint} by {t.creator_wallet}")
            else:
                lines.append("Creator funding source: not found")

        if result.funding_chain:
            lines.append(f"Funding chain depth: {len(result.funding_chain)}")
            for i, link in enumerate(result.funding_chain):
                lines.append(
                    f"  [{i + 1}] {link.source_wallet} -> "
                    f"{link.destination_wallet} ({link.amount_sol:.4f} SOL)"
                )

        if result.dev_wallet_candidates:
            lines.append(
                f"Suspected dev wallets: {len(result.dev_wallet_candidates)}"
            )
            for dw in result.dev_wallet_candidates[:10]:
                lines.append(f"  - {dw.wallet_address}")
                if dw.total_profit_sol > 0:
                    lines.append(f"    Profit: {dw.total_profit_sol:.4f} SOL")
                for evidence in dw.link_evidence:
                    lines.append(f"    Evidence: {evidence}")
        else:
            lines.append("No suspected dev wallets found")

        return "\n".join(lines)
