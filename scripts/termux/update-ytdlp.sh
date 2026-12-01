#!/data/data/com.termux/files/usr/bin/bash
pkg upgrade -y yt-dlp 2>/dev/null || pip install -U yt-dlp
yt-dlp --version
