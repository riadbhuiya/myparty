#!/data/data/com.termux/files/usr/bin/bash
# Starts the server only (http://localhost:3000).
cd "$(dirname "$0")/../.."
command -v node >/dev/null || { echo "Run: bash scripts/termux/setup.sh first"; exit 1; }
termux-wake-lock 2>/dev/null || true
[ -d node_modules ] || npm install
[ -f .env ] || cp .env.example .env
exec npm start
