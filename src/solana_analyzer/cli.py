"""Solana Memecoin Analyzer — Interactive Terminal Interface.

Runs directly in the terminal (optimized for Termux).
No server required. Menu-driven with colored output.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time

RESET = "\033[0m"
BOLD = "\033[1m"
DIM = "\033[2m"
RED = "\033[91m"
GREEN = "\033[92m"
YELLOW = "\033[93m"
BLUE = "\033[94m"
MAGENTA = "\033[95m"
CYAN = "\033[96m"
WHITE = "\033[97m"
BG_RED = "\033[41m"
BG_GREEN = "\033[42m"
BG_BLUE = "\033[44m"


def clear_screen() -> None:
    os.system("clear" if os.name != "nt" else "cls")


def print_banner() -> None:
    banner = f"""
{CYAN}{BOLD}╔══════════════════════════════════════════════════╗
║       SOLANA MEMECOIN ANALYZER                   ║
║       Analyse blockchain pour trading            ║
╚══════════════════════════════════════════════════╝{RESET}
{DIM}Trace les créateurs de tokens, détecte les wallets dev{RESET}
"""
    print(banner)


def print_separator() -> None:
    print(f"{DIM}{'─' * 50}{RESET}")


def print_error(msg: str) -> None:
    print(f"\n{RED}{BOLD}[ERREUR]{RESET} {RED}{msg}{RESET}")


def print_success(msg: str) -> None:
    print(f"\n{GREEN}{BOLD}[OK]{RESET} {GREEN}{msg}{RESET}")


def print_warning(msg: str) -> None:
    print(f"\n{YELLOW}{BOLD}[ATTENTION]{RESET} {YELLOW}{msg}{RESET}")


def print_info(msg: str) -> None:
    print(f"{BLUE}[INFO]{RESET} {msg}")


def print_loading(msg: str) -> None:
    print(f"\n{YELLOW}⏳ {msg}...{RESET}", end="", flush=True)


def print_section(title: str) -> None:
    print(f"\n{CYAN}{BOLD}{'━' * 50}")
    print(f"  {title}")
    print(f"{'━' * 50}{RESET}")


def print_field(label: str, value: str, indent: int = 2) -> None:
    spaces = " " * indent
    print(f"{spaces}{WHITE}{BOLD}{label}:{RESET} {value}")


def print_suspicious(msg: str) -> None:
    print(f"  {BG_RED}{WHITE}{BOLD} ⚠ {msg} {RESET}")


def get_input(prompt: str) -> str:
    try:
        return input(f"\n{MAGENTA}{BOLD}▸ {prompt}: {RESET}").strip()
    except (EOFError, KeyboardInterrupt):
        print()
        return ""


def show_menu() -> str:
    print(f"""
{BOLD}┌─────────────────────────────────────┐
│  {CYAN}Menu Principal{RESET}{BOLD}                     │
├─────────────────────────────────────┤
│  {GREEN}1{RESET}{BOLD} │ Analyser un token (complet)    │
│  {GREEN}2{RESET}{BOLD} │ Analyser un wallet             │
│  {GREEN}3{RESET}{BOLD} │ Tracer la chaîne de financement│
│  {GREEN}4{RESET}{BOLD} │ Changer la clé API             │
│  {GREEN}5{RESET}{BOLD} │ Changer le provider RPC        │
│  {GREEN}0{RESET}{BOLD} │ Quitter                        │
└─────────────────────────────────────┘""")
    return get_input("Choix")


def display_investigation_result(result: object) -> None:
    from solana_analyzer.models import InvestigationResult

    if not isinstance(result, InvestigationResult):
        return

    print_section("RÉSULTAT DE L'INVESTIGATION")

    print_field("Token", result.token_mint)
    if result.creator_wallet:
        print_field("Créateur", f"{GREEN}{result.creator_wallet}{RESET}")
    else:
        print_field("Créateur", f"{RED}Non trouvé{RESET}")

    if result.creator_funding:
        cf = result.creator_funding
        print_section("FINANCEMENT DU CRÉATEUR")
        if cf.funder_wallet:
            print_field("Financeur", cf.funder_wallet)
            print_field(
                "Montant",
                f"{YELLOW}{cf.funding_amount_sol:.4f} SOL{RESET}",
            )
            if cf.funding_tx:
                print_field("TX", f"{DIM}{cf.funding_tx[:20]}...{RESET}")

            if cf.same_amount_pattern:
                print_suspicious(
                    "PATTERN DÉTECTÉ: Montants similaires envoyés à d'autres wallets"
                )

            if cf.funder_also_funded:
                print(
                    f"\n  {WHITE}{BOLD}Autres wallets financés "
                    f"par le même source ({len(cf.funder_also_funded)}):{RESET}"
                )
                for f in cf.funder_also_funded[:10]:
                    print(
                        f"    {DIM}→{RESET} {f.destination_wallet[:20]}... "
                        f"({YELLOW}{f.amount_sol:.4f} SOL{RESET})"
                    )

            if cf.tokens_created_by_funded_wallets:
                print_suspicious(
                    f"{len(cf.tokens_created_by_funded_wallets)} token(s) "
                    "créé(s) par des wallets du même financeur"
                )
                for t in cf.tokens_created_by_funded_wallets[:5]:
                    print(
                        f"    {RED}🪙{RESET} {t.token_mint[:20]}... "
                        f"par {t.creator_wallet[:16]}..."
                    )
        else:
            print_field("Financeur", f"{DIM}Non trouvé{RESET}")

    if result.funding_chain:
        print_section(f"CHAÎNE DE FINANCEMENT ({len(result.funding_chain)} niveaux)")
        for i, link in enumerate(result.funding_chain):
            arrow = f"{CYAN}→{RESET}"
            print(
                f"  {BOLD}[{i + 1}]{RESET} {link.source_wallet[:16]}... "
                f"{arrow} {link.destination_wallet[:16]}... "
                f"({YELLOW}{link.amount_sol:.4f} SOL{RESET})"
            )

    if result.dev_wallet_candidates:
        print_section(
            f"WALLETS DEV SUSPECTS ({len(result.dev_wallet_candidates)})"
        )
        for dw in result.dev_wallet_candidates[:10]:
            print(f"\n  {RED}{BOLD}▪ {dw.wallet_address}{RESET}")
            if dw.total_profit_sol > 0:
                print(
                    f"    Profit: {GREEN}{BOLD}"
                    f"{dw.total_profit_sol:.4f} SOL{RESET}"
                )
            if dw.wallet_age_seconds is not None:
                hours = dw.wallet_age_seconds // 3600
                mins = (dw.wallet_age_seconds % 3600) // 60
                print(f"    Âge: {hours}h {mins}m")
            if dw.linked_to_creator:
                print_suspicious("Lié directement au créateur")
            for evidence in dw.link_evidence:
                print(f"    {YELLOW}↳ {evidence}{RESET}")
    else:
        print(f"\n  {GREEN}Aucun wallet dev suspect détecté{RESET}")

    print_separator()


def display_wallet_profile(profile: object) -> None:
    from solana_analyzer.models import WalletProfile

    if not isinstance(profile, WalletProfile):
        return

    print_section("PROFIL DU WALLET")

    print_field("Adresse", profile.address)
    if profile.sol_balance is not None:
        print_field(
            "Balance",
            f"{YELLOW}{BOLD}{profile.sol_balance:.6f} SOL{RESET}",
        )

    if profile.is_suspicious:
        print_suspicious("WALLET SUSPECT")
        for reason in profile.suspicion_reasons:
            print(f"    {RED}↳ {reason}{RESET}")

    if profile.funded_by:
        print_section("SOURCES DE FINANCEMENT")
        for f in profile.funded_by:
            print(
                f"  {DIM}←{RESET} {f.source_wallet[:20]}... "
                f"({YELLOW}{f.amount_sol:.4f} SOL{RESET})"
            )

    if profile.funded_wallets:
        print_section(
            f"WALLETS FINANCÉS PAR LE MÊME SOURCE ({len(profile.funded_wallets)})"
        )
        for f in profile.funded_wallets[:15]:
            print(
                f"  {DIM}→{RESET} {f.destination_wallet[:20]}... "
                f"({YELLOW}{f.amount_sol:.4f} SOL{RESET})"
            )

    if profile.tokens_created:
        print_section(f"TOKENS CRÉÉS ({len(profile.tokens_created)})")
        for t in profile.tokens_created:
            print(f"  🪙 {t.token_mint}")
            if t.program:
                print(f"     {DIM}Programme: {t.program}{RESET}")

    print_separator()


def display_funding_chain(
    wallet: str,
    chain: list[object],
    original_source: str | None,
) -> None:
    from solana_analyzer.models import FundingLink

    print_section(f"CHAÎNE DE FINANCEMENT ({len(chain)} niveaux)")
    print_field("Wallet cible", wallet)

    if not chain:
        print(f"\n  {DIM}Aucune chaîne de financement trouvée{RESET}")
        return

    for i, link in enumerate(chain):
        if not isinstance(link, FundingLink):
            continue
        arrow = f"{CYAN}→{RESET}"
        print(
            f"\n  {BOLD}[{i + 1}]{RESET} {link.source_wallet[:20]}..."
        )
        print(
            f"      {arrow} {link.destination_wallet[:20]}..."
        )
        print(
            f"      Montant: {YELLOW}{link.amount_sol:.4f} SOL{RESET}"
        )
        if link.transaction_signature:
            print(
                f"      TX: {DIM}{link.transaction_signature[:30]}...{RESET}"
            )

    if original_source:
        print(f"\n  {GREEN}{BOLD}Source originale:{RESET} {original_source}")

    print_separator()


async def run_token_analysis(
    helius_key: str,
    fluxrpc_key: str,
    provider_name: str,
) -> None:
    from solana_analyzer.clients.helius import HeliusClient
    from solana_analyzer.clients.solana_rpc import FluxRpcClient
    from solana_analyzer.models import RpcProvider
    from solana_analyzer.services.investigation import InvestigationService

    token_mint = get_input("Adresse du token mint")
    if not token_mint:
        print_error("Adresse vide, opération annulée")
        return

    depth_str = get_input("Profondeur d'analyse (défaut: 3)")
    max_depth = int(depth_str) if depth_str.isdigit() else 3

    provider = (
        RpcProvider.FLUXRPC
        if provider_name == "fluxrpc"
        else RpcProvider.HELIUS
    )

    helius = HeliusClient(api_key=helius_key)
    fluxrpc = FluxRpcClient(api_key=fluxrpc_key)
    service = InvestigationService(helius, fluxrpc)

    print_loading("Analyse du token en cours")
    start = time.time()
    try:
        result = await service.investigate_token(
            token_mint=token_mint,
            max_depth=max_depth,
            provider=provider,
        )
        elapsed = time.time() - start
        print(f" {GREEN}terminé en {elapsed:.1f}s{RESET}")
        display_investigation_result(result)
    except Exception as e:
        print()
        print_error(str(e))
    finally:
        await helius.close()
        await fluxrpc.close()


async def run_wallet_analysis(
    helius_key: str,
    fluxrpc_key: str,
    provider_name: str,
) -> None:
    from solana_analyzer.clients.helius import HeliusClient
    from solana_analyzer.clients.solana_rpc import FluxRpcClient
    from solana_analyzer.models import RpcProvider
    from solana_analyzer.services.investigation import InvestigationService

    wallet = get_input("Adresse du wallet")
    if not wallet:
        print_error("Adresse vide, opération annulée")
        return

    depth_str = get_input("Profondeur d'analyse (défaut: 3)")
    max_depth = int(depth_str) if depth_str.isdigit() else 3

    provider = (
        RpcProvider.FLUXRPC
        if provider_name == "fluxrpc"
        else RpcProvider.HELIUS
    )

    helius = HeliusClient(api_key=helius_key)
    fluxrpc = FluxRpcClient(api_key=fluxrpc_key)
    service = InvestigationService(helius, fluxrpc)

    print_loading("Analyse du wallet en cours")
    start = time.time()
    try:
        result = await service.investigate_wallet(
            wallet_address=wallet,
            max_depth=max_depth,
            provider=provider,
        )
        elapsed = time.time() - start
        print(f" {GREEN}terminé en {elapsed:.1f}s{RESET}")
        display_wallet_profile(result)
    except Exception as e:
        print()
        print_error(str(e))
    finally:
        await helius.close()
        await fluxrpc.close()


async def run_funding_trace(
    helius_key: str,
    fluxrpc_key: str,
    provider_name: str,
) -> None:
    from solana_analyzer.analyzers.funding import FundingAnalyzer
    from solana_analyzer.clients.helius import HeliusClient
    from solana_analyzer.clients.solana_rpc import FluxRpcClient
    from solana_analyzer.models import RpcProvider

    wallet = get_input("Adresse du wallet")
    if not wallet:
        print_error("Adresse vide, opération annulée")
        return

    depth_str = get_input("Profondeur max (défaut: 5)")
    max_depth = int(depth_str) if depth_str.isdigit() else 5

    provider = (
        RpcProvider.FLUXRPC
        if provider_name == "fluxrpc"
        else RpcProvider.HELIUS
    )

    helius = HeliusClient(api_key=helius_key)
    fluxrpc = FluxRpcClient(api_key=fluxrpc_key)
    analyzer = FundingAnalyzer(helius, fluxrpc, provider)

    print_loading("Traçage de la chaîne de financement")
    start = time.time()
    try:
        chain = await analyzer.trace_funding_chain(wallet, max_depth=max_depth)
        elapsed = time.time() - start
        print(f" {GREEN}terminé en {elapsed:.1f}s{RESET}")
        original = chain[-1].source_wallet if chain else None
        display_funding_chain(wallet, chain, original)
    except Exception as e:
        print()
        print_error(str(e))
    finally:
        await helius.close()
        await fluxrpc.close()


async def main() -> None:
    helius_key = os.environ.get("SOLANA_ANALYZER_HELIUS_API_KEY", "")
    fluxrpc_key = os.environ.get("SOLANA_ANALYZER_FLUXRPC_API_KEY", "")
    provider = "helius"

    clear_screen()
    print_banner()

    if not helius_key and not fluxrpc_key:
        print_warning("Aucune clé API configurée")
        print_info(
            "Définissez SOLANA_ANALYZER_HELIUS_API_KEY "
            "ou entrez-la maintenant"
        )
        helius_key = get_input("Clé API Helius (ou Entrée pour passer)")
        if not helius_key:
            fluxrpc_key = get_input("Clé API FluxRPC (ou Entrée pour quitter)")
            if not fluxrpc_key:
                print_error(
                    "Impossible de continuer sans clé API. "
                    "Obtenez-en une sur https://dashboard.helius.dev"
                )
                sys.exit(1)
            provider = "fluxrpc"

    if helius_key:
        print_success("Clé Helius configurée")
    if fluxrpc_key:
        print_success("Clé FluxRPC configurée")

    print_info(f"Provider RPC actif: {BOLD}{provider}{RESET}")
    print_separator()

    while True:
        choice = show_menu()

        if choice == "1":
            await run_token_analysis(helius_key, fluxrpc_key, provider)
        elif choice == "2":
            await run_wallet_analysis(helius_key, fluxrpc_key, provider)
        elif choice == "3":
            await run_funding_trace(helius_key, fluxrpc_key, provider)
        elif choice == "4":
            new_key = get_input("Nouvelle clé API Helius")
            if new_key:
                helius_key = new_key
                print_success("Clé Helius mise à jour")
            else:
                new_key = get_input("Nouvelle clé API FluxRPC")
                if new_key:
                    fluxrpc_key = new_key
                    provider = "fluxrpc"
                    print_success("Clé FluxRPC mise à jour")
        elif choice == "5":
            print(f"  {GREEN}1{RESET} Helius (recommandé)")
            print(f"  {GREEN}2{RESET} FluxRPC")
            p = get_input("Choix")
            if p == "1":
                provider = "helius"
            elif p == "2":
                provider = "fluxrpc"
            print_info(f"Provider changé: {BOLD}{provider}{RESET}")
        elif choice == "0" or choice.lower() in ("q", "quit", "exit"):
            print(f"\n{CYAN}Au revoir !{RESET}\n")
            break
        else:
            print_error("Choix invalide")

        input(f"\n{DIM}Appuyez sur Entrée pour continuer...{RESET}")
        clear_screen()
        print_banner()


def main_entry() -> None:
    asyncio.run(main())


if __name__ == "__main__":
    main_entry()
