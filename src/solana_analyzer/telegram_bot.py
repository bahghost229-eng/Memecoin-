"""Solana Memecoin Analyzer — Telegram Bot Interface.

Commands:
  /start   — Message de bienvenue et aide
  /token   — Analyser un token (ex: /token <adresse>)
  /wallet  — Analyser un wallet (ex: /wallet <adresse>)
  /trace   — Tracer la chaîne de financement (ex: /trace <adresse>)
  /provider — Changer le provider RPC
  /help    — Afficher l'aide
"""

from __future__ import annotations

import logging
import os
import time

from telegram import Update
from telegram.constants import ParseMode
from telegram.ext import (
    Application,
    CommandHandler,
    ContextTypes,
)

from solana_analyzer.analyzers.funding import FundingAnalyzer
from solana_analyzer.clients.helius import HeliusClient
from solana_analyzer.clients.solana_rpc import FluxRpcClient
from solana_analyzer.models import (
    FundingLink,
    InvestigationResult,
    RpcProvider,
    WalletProfile,
)
from solana_analyzer.services.investigation import InvestigationService

logger = logging.getLogger(__name__)


def escape_md(text: str) -> str:
    """Escape special characters for Telegram MarkdownV2."""
    special = r"_*[]()~`>#+-=|{}.!"
    result = []
    for ch in text:
        if ch in special:
            result.append("\\")
        result.append(ch)
    return "".join(result)


def _get_keys() -> tuple[str, str, str]:
    helius_key = os.environ.get("SOLANA_ANALYZER_HELIUS_API_KEY", "")
    fluxrpc_key = os.environ.get("SOLANA_ANALYZER_FLUXRPC_API_KEY", "")
    provider = "helius" if helius_key else "fluxrpc"
    return helius_key, fluxrpc_key, provider


def _format_investigation(result: InvestigationResult) -> str:
    lines: list[str] = []
    lines.append("*RÉSULTAT DE L'INVESTIGATION*")
    lines.append("")
    lines.append(f"*Token:* `{escape_md(result.token_mint)}`")

    if result.creator_wallet:
        lines.append(f"*Créateur:* `{escape_md(result.creator_wallet)}`")
    else:
        lines.append("*Créateur:* Non trouvé")

    cf = result.creator_funding
    if cf and cf.funder_wallet:
        lines.append("")
        lines.append("*FINANCEMENT DU CRÉATEUR*")
        lines.append(f"  Financeur: `{escape_md(cf.funder_wallet)}`")
        lines.append(f"  Montant: *{cf.funding_amount_sol:.4f} SOL*")
        if cf.funding_tx:
            lines.append(f"  TX: `{escape_md(cf.funding_tx[:30])}...`")
        if cf.same_amount_pattern:
            lines.append("  ⚠️ *PATTERN: Montants similaires envoyés*")
        if cf.funder_also_funded:
            lines.append(
                f"  Autres wallets financés: *{len(cf.funder_also_funded)}*"
            )
            for f in cf.funder_also_funded[:5]:
                lines.append(
                    f"    → `{escape_md(f.destination_wallet[:20])}...` "
                    f"\\({f.amount_sol:.4f} SOL\\)"
                )
        if cf.tokens_created_by_funded_wallets:
            lines.append(
                f"  ⚠️ *{len(cf.tokens_created_by_funded_wallets)} token\\(s\\) "
                "créé\\(s\\) par des wallets du même financeur*"
            )

    if result.funding_chain:
        lines.append("")
        lines.append(
            f"*CHAÎNE DE FINANCEMENT \\({len(result.funding_chain)} niveaux\\)*"
        )
        for i, link in enumerate(result.funding_chain):
            lines.append(
                f"  \\[{i + 1}\\] `{escape_md(link.source_wallet[:16])}...` "
                f"→ `{escape_md(link.destination_wallet[:16])}...` "
                f"\\({link.amount_sol:.4f} SOL\\)"
            )

    if result.dev_wallet_candidates:
        lines.append("")
        lines.append(
            f"*WALLETS DEV SUSPECTS \\({len(result.dev_wallet_candidates)}\\)*"
        )
        for dw in result.dev_wallet_candidates[:5]:
            lines.append(f"  ▪ `{escape_md(dw.wallet_address)}`")
            if dw.total_profit_sol > 0:
                lines.append(f"    Profit: *{dw.total_profit_sol:.4f} SOL*")
            if dw.linked_to_creator:
                lines.append("    ⚠️ *Lié au créateur*")
            for ev in dw.link_evidence[:3]:
                lines.append(f"    ↳ {escape_md(ev)}")
    else:
        lines.append("")
        lines.append("Aucun wallet dev suspect détecté")

    return "\n".join(lines)


def _format_wallet(profile: WalletProfile) -> str:
    lines: list[str] = []
    lines.append("*PROFIL DU WALLET*")
    lines.append("")
    lines.append(f"*Adresse:* `{escape_md(profile.address)}`")
    if profile.sol_balance is not None:
        lines.append(f"*Balance:* *{profile.sol_balance:.6f} SOL*")

    if profile.is_suspicious:
        lines.append("")
        lines.append("⚠️ *WALLET SUSPECT*")
        for reason in profile.suspicion_reasons:
            lines.append(f"  ↳ {escape_md(reason)}")

    if profile.funded_by:
        lines.append("")
        lines.append("*SOURCES DE FINANCEMENT*")
        for f in profile.funded_by:
            lines.append(
                f"  ← `{escape_md(f.source_wallet[:20])}...` "
                f"\\({f.amount_sol:.4f} SOL\\)"
            )

    if profile.funded_wallets:
        lines.append("")
        lines.append(
            f"*WALLETS FINANCÉS \\({len(profile.funded_wallets)}\\)*"
        )
        for f in profile.funded_wallets[:10]:
            lines.append(
                f"  → `{escape_md(f.destination_wallet[:20])}...` "
                f"\\({f.amount_sol:.4f} SOL\\)"
            )

    if profile.tokens_created:
        lines.append("")
        lines.append(f"*TOKENS CRÉÉS \\({len(profile.tokens_created)}\\)*")
        for t in profile.tokens_created:
            prog = f" \\({escape_md(t.program)}\\)" if t.program else ""
            lines.append(f"  🪙 `{escape_md(t.token_mint)}`{prog}")

    return "\n".join(lines)


def _format_funding_chain(
    wallet: str,
    chain: list[FundingLink],
    original_source: str | None,
) -> str:
    lines: list[str] = []
    lines.append(f"*CHAÎNE DE FINANCEMENT \\({len(chain)} niveaux\\)*")
    lines.append(f"*Wallet cible:* `{escape_md(wallet)}`")

    if not chain:
        lines.append("")
        lines.append("Aucune chaîne de financement trouvée")
        return "\n".join(lines)

    for i, link in enumerate(chain):
        lines.append(
            f"\n\\[{i + 1}\\] `{escape_md(link.source_wallet[:20])}...`"
        )
        lines.append(
            f"    → `{escape_md(link.destination_wallet[:20])}...`"
        )
        lines.append(f"    Montant: *{link.amount_sol:.4f} SOL*")
        if link.transaction_signature:
            lines.append(
                f"    TX: `{escape_md(link.transaction_signature[:30])}...`"
            )

    if original_source:
        lines.append(f"\n*Source originale:* `{escape_md(original_source)}`")

    return "\n".join(lines)


async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    text = (
        "*🔍 Solana Memecoin Analyzer*\n\n"
        "Analyse les tokens, trace les créateurs et détecte les wallets dev\\.\n\n"
        "*Commandes:*\n"
        "/token `<adresse>` — Analyser un token\n"
        "/wallet `<adresse>` — Analyser un wallet\n"
        "/trace `<adresse>` — Tracer le financement\n"
        "/provider — Voir/changer le provider RPC\n"
        "/help — Afficher cette aide"
    )
    await update.message.reply_text(text, parse_mode=ParseMode.MARKDOWN_V2)


async def cmd_help(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await cmd_start(update, context)


async def cmd_token(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not context.args:
        await update.message.reply_text(
            "Usage: /token <adresse\\_du\\_token\\_mint>\n"
            "Exemple: /token `FTawfg2z\\.\\.\\.pump`",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
        return

    token_mint = context.args[0]
    max_depth = 3
    if len(context.args) > 1 and context.args[1].isdigit():
        max_depth = int(context.args[1])

    helius_key, fluxrpc_key, provider_name = _get_keys()
    if not helius_key and not fluxrpc_key:
        await update.message.reply_text(
            "⚠️ Aucune clé API configurée\\. "
            "Définissez `SOLANA_ANALYZER_HELIUS_API_KEY`\\.",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
        return

    provider = (
        RpcProvider.FLUXRPC if provider_name == "fluxrpc" else RpcProvider.HELIUS
    )
    await update.message.reply_text(
        "⏳ Analyse du token en cours\\.\\.\\.",
        parse_mode=ParseMode.MARKDOWN_V2,
    )

    helius = HeliusClient(api_key=helius_key)
    fluxrpc = FluxRpcClient(api_key=fluxrpc_key)
    service = InvestigationService(helius, fluxrpc)

    try:
        start = time.time()
        result = await service.investigate_token(
            token_mint=token_mint,
            max_depth=max_depth,
            provider=provider,
        )
        elapsed = time.time() - start
        text = _format_investigation(result)
        text += f"\n\n_Terminé en {elapsed:.1f}s_"
        await update.message.reply_text(text, parse_mode=ParseMode.MARKDOWN_V2)
    except Exception as e:
        await update.message.reply_text(
            f"❌ Erreur: {escape_md(str(e))}",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
    finally:
        await helius.close()
        await fluxrpc.close()


async def cmd_wallet(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not context.args:
        await update.message.reply_text(
            "Usage: /wallet <adresse\\_du\\_wallet>",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
        return

    wallet_address = context.args[0]
    max_depth = 3
    if len(context.args) > 1 and context.args[1].isdigit():
        max_depth = int(context.args[1])

    helius_key, fluxrpc_key, provider_name = _get_keys()
    if not helius_key and not fluxrpc_key:
        await update.message.reply_text(
            "⚠️ Aucune clé API configurée\\. "
            "Définissez `SOLANA_ANALYZER_HELIUS_API_KEY`\\.",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
        return

    provider = (
        RpcProvider.FLUXRPC if provider_name == "fluxrpc" else RpcProvider.HELIUS
    )
    await update.message.reply_text(
        "⏳ Analyse du wallet en cours\\.\\.\\.",
        parse_mode=ParseMode.MARKDOWN_V2,
    )

    helius = HeliusClient(api_key=helius_key)
    fluxrpc = FluxRpcClient(api_key=fluxrpc_key)
    service = InvestigationService(helius, fluxrpc)

    try:
        start = time.time()
        result = await service.investigate_wallet(
            wallet_address=wallet_address,
            max_depth=max_depth,
            provider=provider,
        )
        elapsed = time.time() - start
        text = _format_wallet(result)
        text += f"\n\n_Terminé en {elapsed:.1f}s_"
        await update.message.reply_text(text, parse_mode=ParseMode.MARKDOWN_V2)
    except Exception as e:
        await update.message.reply_text(
            f"❌ Erreur: {escape_md(str(e))}",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
    finally:
        await helius.close()
        await fluxrpc.close()


async def cmd_trace(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not context.args:
        await update.message.reply_text(
            "Usage: /trace <adresse\\_du\\_wallet>",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
        return

    wallet_address = context.args[0]
    max_depth = 5
    if len(context.args) > 1 and context.args[1].isdigit():
        max_depth = int(context.args[1])

    helius_key, fluxrpc_key, provider_name = _get_keys()
    if not helius_key and not fluxrpc_key:
        await update.message.reply_text(
            "⚠️ Aucune clé API configurée\\. "
            "Définissez `SOLANA_ANALYZER_HELIUS_API_KEY`\\.",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
        return

    provider = (
        RpcProvider.FLUXRPC if provider_name == "fluxrpc" else RpcProvider.HELIUS
    )
    await update.message.reply_text(
        "⏳ Traçage de la chaîne en cours\\.\\.\\.",
        parse_mode=ParseMode.MARKDOWN_V2,
    )

    helius = HeliusClient(api_key=helius_key)
    fluxrpc = FluxRpcClient(api_key=fluxrpc_key)
    analyzer = FundingAnalyzer(helius, fluxrpc, provider)

    try:
        start = time.time()
        chain = await analyzer.trace_funding_chain(
            wallet_address, max_depth=max_depth
        )
        elapsed = time.time() - start
        original = chain[-1].source_wallet if chain else None
        text = _format_funding_chain(wallet_address, chain, original)
        text += f"\n\n_Terminé en {elapsed:.1f}s_"
        await update.message.reply_text(text, parse_mode=ParseMode.MARKDOWN_V2)
    except Exception as e:
        await update.message.reply_text(
            f"❌ Erreur: {escape_md(str(e))}",
            parse_mode=ParseMode.MARKDOWN_V2,
        )
    finally:
        await helius.close()
        await fluxrpc.close()


async def cmd_provider(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    _, _, provider = _get_keys()
    await update.message.reply_text(
        f"*Provider RPC actif:* `{escape_md(provider)}`\n\n"
        "Pour changer, définissez la variable d'environnement:\n"
        "`SOLANA_ANALYZER_HELIUS_API_KEY` pour Helius\n"
        "`SOLANA_ANALYZER_FLUXRPC_API_KEY` pour FluxRPC",
        parse_mode=ParseMode.MARKDOWN_V2,
    )


def run_telegram_bot(token: str) -> None:
    """Start the Telegram bot with the given token."""
    logging.basicConfig(
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
        level=logging.INFO,
    )

    app = Application.builder().token(token).build()

    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CommandHandler("help", cmd_help))
    app.add_handler(CommandHandler("token", cmd_token))
    app.add_handler(CommandHandler("wallet", cmd_wallet))
    app.add_handler(CommandHandler("trace", cmd_trace))
    app.add_handler(CommandHandler("provider", cmd_provider))

    logger.info("Bot Telegram démarré. En attente de commandes...")
    app.run_polling(allowed_updates=Update.ALL_TYPES)
