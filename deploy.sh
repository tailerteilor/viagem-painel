#!/usr/bin/env bash
# Publica o painel em https://viagem.dfcarvalho.com
#   ./deploy.sh            -> publica o que está em ./public
#   ./deploy.sh --rebuild  -> antes, regenera public/data.js a partir de data/ (rota, trechos, pedágios, previsão salva)
set -euo pipefail
cd "$(dirname "$0")"
if [ "${1:-}" = "--rebuild" ]; then python data/build_data.py; fi
npx -y wrangler@latest deploy
