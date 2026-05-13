"""Solana Memecoin Analyzer API.

FastAPI application providing endpoints to analyze Solana memecoin tokens,
trace wallet funding chains, and detect dev wallets.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from fastapi import FastAPI, HTTPException

from solana_analyzer.clients.helius import HeliusClient
from solana_analyzer.clients.solana_rpc import FluxRpcClient
from solana_analyzer.config import settings
from solana_analyzer.models import (
    AnalyzeTokenRequest,
    AnalyzeWalletRequest,
    InvestigationResult,
    TraceFundingRequest,
    WalletProfile,
)
from solana_analyzer.services.investigation import InvestigationService

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

_state: dict[str, Any] = {}


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    helius = HeliusClient()
    fluxrpc = FluxRpcClient()
    _state["helius"] = helius
    _state["fluxrpc"] = fluxrpc
    _state["service"] = InvestigationService(helius, fluxrpc)
    logger.info("Solana Memecoin Analyzer started")
    yield
    await helius.close()
    await fluxrpc.close()
    logger.info("Solana Memecoin Analyzer stopped")


app = FastAPI(
    title="Solana Memecoin Analyzer",
    description=(
        "Analyze Solana memecoin tokens: trace creator wallet funding chains, "
        "detect dev wallets, and identify suspicious patterns."
    ),
    version="0.1.0",
    lifespan=lifespan,
)


def _get_service() -> InvestigationService:
    service = _state.get("service")
    if not service:
        raise HTTPException(status_code=503, detail="Service not initialized")
    return service


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/analyze/token", response_model=InvestigationResult)
async def analyze_token(request: AnalyzeTokenRequest) -> InvestigationResult:
    """Analyze a memecoin token.

    Finds the creator wallet, traces funding chains, detects dev wallets,
    and identifies suspicious patterns.
    """
    if not settings.helius_api_key and not settings.fluxrpc_api_key:
        raise HTTPException(
            status_code=400,
            detail=(
                "No API key configured. Set SOLANA_ANALYZER_HELIUS_API_KEY"
                " or SOLANA_ANALYZER_FLUXRPC_API_KEY."
            ),
        )

    service = _get_service()
    try:
        result = await service.investigate_token(
            token_mint=request.token_mint,
            max_depth=request.max_depth,
            provider=request.rpc_provider,
        )
        return result
    except Exception as e:
        logger.exception("Error analyzing token %s", request.token_mint)
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/analyze/wallet", response_model=WalletProfile)
async def analyze_wallet(request: AnalyzeWalletRequest) -> WalletProfile:
    """Analyze a wallet.

    Traces funding sources, finds tokens created, checks for suspicious patterns.
    """
    if not settings.helius_api_key and not settings.fluxrpc_api_key:
        raise HTTPException(
            status_code=400,
            detail=(
                "No API key configured. Set SOLANA_ANALYZER_HELIUS_API_KEY"
                " or SOLANA_ANALYZER_FLUXRPC_API_KEY."
            ),
        )

    service = _get_service()
    try:
        result = await service.investigate_wallet(
            wallet_address=request.wallet_address,
            max_depth=request.max_depth,
            provider=request.rpc_provider,
        )
        return result
    except Exception as e:
        logger.exception("Error analyzing wallet %s", request.wallet_address)
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.post("/trace/funding")
async def trace_funding(request: TraceFundingRequest) -> dict[str, Any]:
    """Trace the full funding chain of a wallet.

    Recursively follows SOL transfers back to find the original funding source.
    """
    if not settings.helius_api_key and not settings.fluxrpc_api_key:
        raise HTTPException(
            status_code=400,
            detail=(
                "No API key configured. Set SOLANA_ANALYZER_HELIUS_API_KEY"
                " or SOLANA_ANALYZER_FLUXRPC_API_KEY."
            ),
        )

    from solana_analyzer.analyzers.funding import FundingAnalyzer

    helius: HeliusClient = _state["helius"]
    fluxrpc: FluxRpcClient = _state["fluxrpc"]

    analyzer = FundingAnalyzer(helius, fluxrpc, request.rpc_provider)
    try:
        chain = await analyzer.trace_funding_chain(
            request.wallet_address, max_depth=request.max_depth
        )
        return {
            "wallet": request.wallet_address,
            "funding_chain": [link.model_dump() for link in chain],
            "chain_length": len(chain),
            "original_source": chain[-1].source_wallet if chain else None,
        }
    except Exception as e:
        logger.exception("Error tracing funding for %s", request.wallet_address)
        raise HTTPException(status_code=500, detail=str(e)) from e


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
