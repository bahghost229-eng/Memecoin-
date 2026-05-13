from __future__ import annotations

import logging
from typing import Any

import httpx

from solana_analyzer.config import settings

logger = logging.getLogger(__name__)

LAMPORTS_PER_SOL = 1_000_000_000

TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
SYSTEM_PROGRAM_ID = "11111111111111111111111111111111"


class HeliusClient:
    def __init__(self, api_key: str | None = None) -> None:
        self.api_key = api_key or settings.helius_api_key
        self.rpc_url = f"{settings.helius_rpc_url}/?api-key={self.api_key}"
        self.api_url = settings.helius_api_url
        self.client = httpx.AsyncClient(timeout=settings.request_timeout)

    async def close(self) -> None:
        await self.client.aclose()

    async def _rpc_call(self, method: str, params: list[Any] | None = None) -> Any:
        payload = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params or [],
        }
        resp = await self.client.post(self.rpc_url, json=payload)
        resp.raise_for_status()
        data = resp.json()
        if "error" in data:
            logger.error("RPC error for %s: %s", method, data["error"])
            raise ValueError(f"RPC error: {data['error']}")
        return data.get("result")

    async def get_balance(self, address: str) -> float:
        result = await self._rpc_call("getBalance", [address])
        if result and "value" in result:
            return result["value"] / LAMPORTS_PER_SOL
        return 0.0

    async def get_account_info(self, address: str) -> dict[str, Any] | None:
        result = await self._rpc_call(
            "getAccountInfo",
            [address, {"encoding": "jsonParsed"}],
        )
        if result and result.get("value"):
            return result["value"]
        return None

    async def get_transaction(self, signature: str) -> dict[str, Any] | None:
        result = await self._rpc_call(
            "getTransaction",
            [signature, {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 0}],
        )
        return result

    async def get_signatures_for_address(
        self,
        address: str,
        limit: int = 100,
        before: str | None = None,
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {"limit": limit}
        if before:
            params["before"] = before
        result = await self._rpc_call("getSignaturesForAddress", [address, params])
        return result or []

    async def get_enhanced_transactions(
        self,
        address: str,
        limit: int = 100,
        tx_type: str | None = None,
    ) -> list[dict[str, Any]]:
        url = f"{self.api_url}/addresses/{address}/transactions"
        params: dict[str, Any] = {
            "api-key": self.api_key,
            "limit": limit,
        }
        if tx_type:
            params["type"] = tx_type
        resp = await self.client.get(url, params=params)
        resp.raise_for_status()
        return resp.json()

    async def parse_transactions(
        self, signatures: list[str]
    ) -> list[dict[str, Any]]:
        url = f"{self.api_url}/transactions"
        params = {"api-key": self.api_key}
        resp = await self.client.post(url, params=params, json={"transactions": signatures})
        resp.raise_for_status()
        return resp.json()

    async def get_token_accounts_by_owner(
        self, owner: str
    ) -> list[dict[str, Any]]:
        result = await self._rpc_call(
            "getTokenAccountsByOwner",
            [
                owner,
                {"programId": TOKEN_PROGRAM_ID},
                {"encoding": "jsonParsed"},
            ],
        )
        accounts = []
        if result and "value" in result:
            accounts.extend(result["value"])
        result_2022 = await self._rpc_call(
            "getTokenAccountsByOwner",
            [
                owner,
                {"programId": TOKEN_2022_PROGRAM_ID},
                {"encoding": "jsonParsed"},
            ],
        )
        if result_2022 and "value" in result_2022:
            accounts.extend(result_2022["value"])
        return accounts

    async def get_all_transactions_for_address(
        self,
        address: str,
        max_pages: int | None = None,
    ) -> list[dict[str, Any]]:
        max_pages = max_pages or settings.max_transaction_pages
        all_sigs: list[dict[str, Any]] = []
        before: str | None = None
        for _ in range(max_pages):
            sigs = await self.get_signatures_for_address(address, limit=1000, before=before)
            if not sigs:
                break
            all_sigs.extend(sigs)
            before = sigs[-1]["signature"]
            if len(sigs) < 1000:
                break
        return all_sigs
