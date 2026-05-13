from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    helius_api_key: str = ""
    fluxrpc_api_key: str = ""

    helius_rpc_url: str = "https://mainnet.helius-rpc.com"
    helius_api_url: str = "https://api-mainnet.helius-rpc.com/v0"
    fluxrpc_url: str = "https://eu.fluxrpc.com"

    max_transaction_pages: int = 10
    max_depth: int = 5
    request_timeout: float = 30.0

    model_config = {"env_prefix": "SOLANA_ANALYZER_"}


settings = Settings()
