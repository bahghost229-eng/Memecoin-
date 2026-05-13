import os
import sys


def main() -> None:
    if "--telegram" in sys.argv or os.environ.get("TELEGRAM_BOT_TOKEN"):
        token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
        if not token:
            print("Erreur: Définissez TELEGRAM_BOT_TOKEN")
            print("  export TELEGRAM_BOT_TOKEN='votre-token-botfather'")
            sys.exit(1)

        from solana_analyzer.telegram_bot import run_telegram_bot

        run_telegram_bot(token)
    else:
        from solana_analyzer.cli import main_entry

        main_entry()


main()
