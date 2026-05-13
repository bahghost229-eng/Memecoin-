# Solana Memecoin Analyzer

Agent d'analyse blockchain Solana pour le trading de memecoins. Trace les chaînes de financement des créateurs de tokens et détecte les wallets dev.

## Fonctionnalités

- **Analyse de token** : Identifie le créateur d'un token, le programme utilisé (pump.fun, Raydium, Meteora, etc.)
- **Traçage de financement** : Remonte la chaîne de financement pour trouver la source originale des fonds
- **Détection de patterns** : Vérifie si le financeur a financé d'autres wallets avec le même montant
- **Détection des wallets dev** : Identifie les wallets qui ont acheté tôt et fait de gros profits
- **Analyse complète** : Combine toutes les analyses pour produire un rapport détaillé
- **Support multi-RPC** : Utilise Helius API et FluxRPC

## Installation

```bash
# Cloner le repo
git clone <repo-url>
cd solana-memecoin-analyzer

# Installer les dépendances
pip install -e .

# Ou avec uv
uv pip install -e .
```

## Configuration

Définir les variables d'environnement :

```bash
export SOLANA_ANALYZER_HELIUS_API_KEY="votre-clé-helius"
export SOLANA_ANALYZER_FLUXRPC_API_KEY="votre-clé-fluxrpc"
```

Variables optionnelles :

| Variable | Description | Défaut |
|----------|-------------|--------|
| `SOLANA_ANALYZER_HELIUS_API_KEY` | Clé API Helius | (requis) |
| `SOLANA_ANALYZER_FLUXRPC_API_KEY` | Clé API FluxRPC | (optionnel) |
| `SOLANA_ANALYZER_MAX_TRANSACTION_PAGES` | Pages max de transactions | 10 |
| `SOLANA_ANALYZER_MAX_DEPTH` | Profondeur max d'analyse | 5 |
| `SOLANA_ANALYZER_REQUEST_TIMEOUT` | Timeout des requêtes (sec) | 30 |

## Utilisation

### Démarrer le serveur

```bash
uvicorn solana_analyzer.main:app --host 0.0.0.0 --port 8000
```

### Endpoints API

#### `GET /health`
Vérification de l'état du service.

#### `POST /analyze/token`
Analyse complète d'un token memecoin.

```bash
curl -X POST http://localhost:8000/analyze/token \
  -H "Content-Type: application/json" \
  -d '{
    "token_mint": "ADRESSE_DU_TOKEN",
    "max_depth": 3,
    "rpc_provider": "helius"
  }'
```

**Réponse** : Créateur du token, chaîne de financement, wallets dev suspects, résumé.

#### `POST /analyze/wallet`
Profil complet d'un wallet.

```bash
curl -X POST http://localhost:8000/analyze/wallet \
  -H "Content-Type: application/json" \
  -d '{
    "wallet_address": "ADRESSE_DU_WALLET",
    "max_depth": 3,
    "rpc_provider": "helius"
  }'
```

**Réponse** : Balance, sources de financement, tokens créés, indicateurs suspects.

#### `POST /trace/funding`
Trace la chaîne de financement complète d'un wallet.

```bash
curl -X POST http://localhost:8000/trace/funding \
  -H "Content-Type: application/json" \
  -d '{
    "wallet_address": "ADRESSE_DU_WALLET",
    "max_depth": 5,
    "rpc_provider": "helius"
  }'
```

**Réponse** : Chaîne de financement avec montants et signatures de transactions.

## Architecture

```
src/solana_analyzer/
├── main.py                      # FastAPI app et endpoints
├── config.py                    # Configuration (env vars)
├── models.py                    # Modèles Pydantic
├── clients/
│   ├── helius.py                # Client API Helius (Enhanced + RPC)
│   └── solana_rpc.py            # Client FluxRPC
├── analyzers/
│   ├── funding.py               # Analyse des chaînes de financement
│   ├── token_creation.py        # Détection de création de tokens
│   └── dev_wallet.py            # Détection des wallets dev
└── services/
    └── investigation.py         # Pipeline d'investigation complète
```

## Comment ça marche

### 1. Analyse d'un token
1. Trouve la première transaction du token pour identifier le créateur
2. Détecte le programme utilisé (pump.fun, Raydium, etc.)

### 2. Traçage du financeur
1. Scanne les transactions du wallet créateur
2. Trouve le premier transfert SOL significatif (le financeur)
3. Vérifie si ce financeur a financé d'autres wallets
4. Détecte les patterns de montant identique

### 3. Détection des wallets dev
1. Trouve les wallets qui ont acheté le token dans les 5 premières minutes
2. Vérifie l'âge de chaque wallet (créé récemment = suspect)
3. Calcule le profit/perte de chaque acheteur précoce
4. Vérifie les liens de financement avec le créateur

## Providers RPC

| Provider | Avantages | Utilisation |
|----------|-----------|-------------|
| **Helius** | Enhanced Transactions API, données parsées | Recommandé pour l'analyse |
| **FluxRPC** | Haute performance, faible latence | Alternative / fallback |
