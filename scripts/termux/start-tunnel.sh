#!/data/data/com.termux/files/usr/bin/bash
# Starts a temporary public Cloudflare link. Run in a second Termux session next to start.sh.
termux-wake-lock 2>/dev/null || true
exec cloudflared tunnel --url http://127.0.0.1:8080
