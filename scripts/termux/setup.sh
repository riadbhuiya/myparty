#!/data/data/com.termux/files/usr/bin/bash
# One-time setup for Termux.
set -e
cd "$(dirname "$0")/../.."
pkg update -y
pkg install -y nodejs cloudflared
pkg install -y yt-dlp || { pkg install -y python && pip install -U yt-dlp; }
[ -d node_modules ] || npm install
[ -f .env ] || cp .env.example .env
echo "Setup done. Next: bash scripts/termux/start-all.sh"
