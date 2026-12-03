#!/data/data/com.termux/files/usr/bin/bash
# Starts server + tunnel together and prints the public URL.
cd "$(dirname "$0")/../.."
command -v node >/dev/null || { echo "Run: bash scripts/termux/setup.sh first"; exit 1; }
termux-wake-lock 2>/dev/null || true
[ -f .env ] || cp .env.example .env
npm start > server.log 2>&1 & SP=$!
sleep 2
cloudflared tunnel --url http://127.0.0.1:8080 > tunnel.log 2>&1 & TP=$!
trap 'kill $SP $TP 2>/dev/null; termux-wake-unlock 2>/dev/null' EXIT INT TERM
echo "Waiting for the tunnel URL..."
for i in $(seq 1 40); do
  URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' tunnel.log | head -1)
  [ -n "$URL" ] && break; sleep 1
done
echo
echo "Public URL: ${URL:-not found - check tunnel.log}"
echo "Open that URL, create a room, copy the invite link. Ctrl+C stops everything."
wait
