<<<<<<< HEAD
# myparty
a simple watch party app
=======
# Watch Party

Self-hosted watch party. Friends open a link, everyone's playback stays in sync.
Sources: YouTube (embed), direct .mp4/.webm/.m3u8 links, and site links via yt-dlp + server-side proxy.

## Run (Windows)
1. Install Node.js 20+ and, for site links, yt-dlp (put `yt-dlp.exe` on PATH, or set `YTDLP_PATH` in `.env`).
2. Double-click `scripts\start.bat` (installs deps, creates `.env`, starts on http://localhost:3000).
3. Set `ADMIN_PASSWORD` in `.env` (8+ chars). Without it, a random one is printed in the server window each start.
4. Open http://localhost:3000, enter the admin password to create a room, copy the invite link. Rooms always have a password (auto-generated if left blank); friends need the link plus that password.
5. New rooms are host-only by default (only you can load videos or control playback). Change it in the host panel.

## Share with friends
- Quick: install `cloudflared` (`winget install Cloudflare.cloudflared`), run `scripts\start-tunnel.bat`, send friends the
  `https://....trycloudflare.com/room/<id>` link (open the room through that URL so the invite link is the public one).
- Stable: `cloudflared tunnel login`, `cloudflared tunnel create watchparty`, route a hostname on your own domain to
  `http://localhost:3000`, then `cloudflared service install`.
- Keep Windows from sleeping while hosting. To test from phones on your LAN, set `HOST=0.0.0.0` in `.env`.

## Notes
- Proxied playback uses your upload bandwidth (about 3-5 Mbps per viewer at 720p). Lower it with the Quality menu.
- Cloudflare's terms restrict heavy video relay through free tunnels; check them for proxied-heavy use.
- When a site stops working, run `scripts\update-ytdlp.bat`.
- Rooms live in memory and disappear on restart. Run tests with `npm test`.

## Chat
Bubbles with a color per person, typing indicator, emoji picker, replies, reactions, unread badge (collapse chat on phones).
Photos/GIFs: tap the paperclip. Photos are shrunk in your browser (this also removes location data); GIFs are sent unchanged.
Uploads live only in server memory (8 MB per file, 50 MB per room, oldest dropped first) and vanish when the room is deleted or the server restarts.
"Show to everyone" puts a chat photo over the player (video pauses underneath). The Remove button becomes "Close photo" while one is showing.
In host-only rooms only the host can show or close photos.

## Not built yet
HLS segment cache, "pause for buffering", host transfer, approved-users permission mode, queue/reactions/subtitles.
The client is plain JS (no build step); the sync engine and players are already framework-free, so a React UI can be layered on.
>>>>>>> 5de766b (first commit)
