from __future__ import annotations

from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class RpcProvider(str, Enum):
    HELIUS = "helius"
    FLUXRPC = "fluxrpc"


class FundingLink(BaseModel):
    source_wallet: str
    destination_wallet: str
    amount_sol: float
    transaction_signature: str
    timestamp: int | None = None


class TokenCreationInfo(BaseModel):
    token_mint: str
    creator_wallet: str
    transaction_signature: str
    timestamp: int | None = None
    program: str | None = None


class WalletProfile(BaseModel):
    address: str
    sol_balance: float | None = None
    funded_by: list[FundingLink] = Field(default_factory=list)
    funded_wallets: list[FundingLink] = Field(default_factory=list)
    tokens_created: list[TokenCreationInfo] = Field(default_factory=list)
    early_buys: list[EarlyBuyInfo] = Field(default_factory=list)
    total_pnl_sol: float | None = None
    is_suspicious: bool = False
    suspicion_reasons: list[str] = Field(default_factory=list)


class EarlyBuyInfo(BaseModel):
    token_mint: str
    buy_amount_sol: float
    buy_timestamp: int
    current_value_sol: float | None = None
    pnl_sol: float | None = None
    transaction_signature: str


class FunderAnalysis(BaseModel):
    target_wallet: str
    funder_wallet: str | None = None
    funding_amount_sol: float | None = None
    funding_tx: str | None = None
    funder_also_funded: list[FundingLink] = Field(default_factory=list)
    tokens_created_by_funded_wallets: list[TokenCreationInfo] = Field(default_factory=list)
    same_amount_pattern: bool = False


class DevWalletCandidate(BaseModel):
    wallet_address: str
    tokens_bought_early: list[EarlyBuyInfo] = Field(default_factory=list)
    total_profit_sol: float = 0.0
    wallet_age_seconds: int | None = None
    linked_to_creator: bool = False
    link_evidence: list[str] = Field(default_factory=list)


class InvestigationResult(BaseModel):
    token_mint: str
    creator_wallet: str | None = None
    creator_funding: FunderAnalysis | None = None
    dev_wallet_candidates: list[DevWalletCandidate] = Field(default_factory=list)
    funding_chain: list[FundingLink] = Field(default_factory=list)
    summary: str = ""
    raw_data: dict[str, Any] = Field(default_factory=dict)


class AnalyzeTokenRequest(BaseModel):
    token_mint: str = Field(description="The token mint address to analyze")
    max_depth: int = Field(default=3, description="Max depth for wallet chain analysis")
    rpc_provider: RpcProvider = Field(
        default=RpcProvider.HELIUS, description="RPC provider to use"
    )


class AnalyzeWalletRequest(BaseModel):
    wallet_address: str = Field(description="The wallet address to analyze")
    max_depth: int = Field(default=3, description="Max depth for funding chain analysis")
    rpc_provider: RpcProvider = Field(
        default=RpcProvider.HELIUS, description="RPC provider to use"
    )


class TraceFundingRequest(BaseModel):
    wallet_address: str = Field(description="Wallet to trace funding for")
    max_depth: int = Field(default=5, description="Max depth for funding chain")
    rpc_provider: RpcProvider = Field(
        default=RpcProvider.HELIUS, description="RPC provider to use"
    )
