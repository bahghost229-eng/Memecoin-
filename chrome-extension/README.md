# Solscan Fresh Wallet Filter - Extension Chrome

Extension Chrome qui detecte et met en evidence les wallets fraichement crees sur [Solscan](https://solscan.io).

## Fonctionnalites

- **Detection automatique** : Scanne les pages Solscan pour identifier les adresses wallet
- **Verification d'age** : Verifie la date de premiere transaction de chaque wallet via l'API Solscan
- **Mise en evidence visuelle** : Les wallets recents sont surlignés avec un badge "NEW" indiquant l'age
- **Filtrage configurable** : Choisissez l'age maximum (1-30 jours) pour considerer un wallet comme "nouveau"
- **Scan en temps reel** : Detecte les nouveaux elements charges dynamiquement (SPA)
- **Cache intelligent** : Evite les requetes API repetees (cache de 10 minutes)

## Installation

1. Ouvrir Chrome et aller a `chrome://extensions/`
2. Activer le **Mode developpeur** (coin superieur droit)
3. Cliquer sur **Charger l'extension non empaquetee**
4. Selectionner le dossier `chrome-extension/`

## Utilisation

1. Naviguer sur [solscan.io](https://solscan.io)
2. L'extension scanne automatiquement les adresses wallet sur la page
3. Les wallets recemment crees sont mis en evidence en rouge avec un badge "NEW"
4. Cliquer sur l'icone de l'extension pour ajuster les parametres :
   - **Activer/desactiver** l'extension
   - **Age maximum** : seuil en jours (1-30)
   - **Couleur** : choisir la couleur de surbrillance
   - **Badge** : afficher/masquer le badge "NEW"
   - **Scan automatique** : activer/desactiver le scan continu

## Structure

```
chrome-extension/
├── manifest.json              # Configuration Manifest V3
├── background/
│   └── service-worker.js      # Service worker (API calls, cache)
├── content/
│   ├── content.js             # Script injecte dans Solscan
│   └── content.css            # Styles pour la mise en evidence
├── popup/
│   ├── popup.html             # Interface popup
│   ├── popup.css              # Styles popup
│   └── popup.js               # Logique popup
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

## Programmes exclus

L'extension ignore automatiquement les adresses de programmes Solana connus (System Program, Token Program, Raydium, Jupiter, etc.) pour eviter les faux positifs.
