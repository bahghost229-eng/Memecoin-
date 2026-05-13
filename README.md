# Solana Memecoin Analyzer

Agent d'analyse blockchain Solana pour le trading de memecoins. Interface terminal interactive + bot Telegram — fonctionne directement sur Termux.

## Fonctionnalités

- **Analyse de token** : Identifie le créateur, le programme (pump.fun, Raydium, Meteora, etc.)
- **Traçage de financement** : Remonte la chaîne de financement pour trouver la source originale
- **Détection de patterns** : Vérifie si le financeur a financé d'autres wallets avec le même montant
- **Détection des wallets dev** : Identifie les wallets qui ont acheté tôt et fait de gros profits
- **Support multi-RPC** : Helius API et FluxRPC
- **Bot Telegram** : Recevez les résultats directement sur Telegram

## Installation sur Termux

```bash
# 1. Mettre à jour et installer Python + Git
pkg update && pkg upgrade -y
pkg install python git -y

# 2. Cloner le repo
git clone https://github.com/bahghost229-eng/Memecoin-.git
cd Memecoin-

# 3. Installer les dépendances
pip install httpx pydantic pydantic-settings python-telegram-bot
```

## Lancer l'agent (Terminal)

```bash
# Option 1 : Avec la clé en variable d'environnement
export SOLANA_ANALYZER_HELIUS_API_KEY="votre-clé-helius"
cd Memecoin-
PYTHONPATH=src python -m solana_analyzer

# Option 2 : Sans variable (l'agent vous demandera la clé au démarrage)
cd Memecoin-
PYTHONPATH=src python -m solana_analyzer
```

## Lancer le bot Telegram

1. Créez un bot sur Telegram : envoyez `/newbot` à [@BotFather](https://t.me/BotFather)
2. Copiez le token du bot
3. Lancez :

```bash
export SOLANA_ANALYZER_HELIUS_API_KEY="votre-clé-helius"
export TELEGRAM_BOT_TOKEN="votre-token-botfather"
cd Memecoin-
PYTHONPATH=src python -m solana_analyzer --telegram
```

### Commandes Telegram

| Commande | Description |
|----------|-------------|
| `/start` | Message de bienvenue et aide |
| `/token <adresse>` | Analyser un token (créateur, financement, wallets dev) |
| `/wallet <adresse>` | Analyser un wallet (balance, financement, tokens créés) |
| `/trace <adresse>` | Tracer la chaîne de financement d'un wallet |
| `/provider` | Voir le provider RPC actif |
| `/help` | Afficher l'aide |

## Obtenir une clé API Helius (gratuit)

1. Aller sur https://dashboard.helius.dev
2. Créer un compte (plan gratuit = 1M credits)
3. Copier l'API key depuis le dashboard

## Utilisation

Au lancement, un menu interactif s'affiche :

```
┌─────────────────────────────────────┐
│  Menu Principal                     │
├─────────────────────────────────────┤
│  1 │ Analyser un token (complet)    │
│  2 │ Analyser un wallet             │
│  3 │ Tracer la chaîne de financement│
│  4 │ Changer la clé API             │
│  5 │ Changer le provider RPC        │
│  0 │ Quitter                        │
└─────────────────────────────────────┘
```

### 1. Analyser un token
Entrez l'adresse du token mint. L'agent va :
- Trouver le créateur du token
- Identifier le programme utilisé (pump.fun, Raydium, etc.)
- Tracer qui a financé le créateur
- Détecter les wallets dev suspects (acheteurs précoces, gros profits)

### 2. Analyser un wallet
Entrez l'adresse du wallet. L'agent va :
- Afficher la balance SOL
- Trouver qui a financé ce wallet
- Lister les tokens créés par ce wallet
- Vérifier les patterns suspects

### 3. Tracer le financement
Remonte récursivement la chaîne de financement d'un wallet jusqu'à la source originale.

## Architecture

```
src/solana_analyzer/
├── cli.py                       # Interface terminal interactive
├── telegram_bot.py              # Bot Telegram
├── config.py                    # Configuration (env vars)
├── models.py                    # Modèles de données
├── clients/
│   ├── helius.py                # Client API Helius
│   └── solana_rpc.py            # Client FluxRPC
├── analyzers/
│   ├── funding.py               # Analyse des chaînes de financement
│   ├── token_creation.py        # Détection de création de tokens
│   └── dev_wallet.py            # Détection des wallets dev
└── services/
    └── investigation.py         # Pipeline d'investigation complète
```

## Providers RPC

| Provider | Avantages | Utilisation |
|----------|-----------|-------------|
| **Helius** | Enhanced Transactions API, données parsées | Recommandé |
| **FluxRPC** | Haute performance, faible latence | Alternative |
