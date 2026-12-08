# Jaku'r - Upload method

The site has two parts:
- index.html: the pages. On its own it only shows the upload date and user from a full TikTok / X / Instagram link.
- server.js: needed for quality, fps and caption (Video checker), for Optimize, and for direct posting.

## Option A: run on your computer
1. Install Node.js 18+, ffmpeg, and yt-dlp (https://github.com/yt-dlp/yt-dlp).
2. Run:  node server.js
3. Open http://localhost:3000

## Option B: put it online (works from a phone)
1. Make a free GitHub account and upload these 4 files to a new repository: index.html, server.js, Dockerfile, README.md
2. Make a Render account (render.com) -> New -> Web Service -> pick the repository. Render finds the Dockerfile by itself.
3. Under Environment, add:  PASSWORD = (a password you choose)   <- stops strangers using your server
4. Deploy. Open the link Render gives you. The browser asks for a password (any name, your password).

Note: TikTok and Instagram sometimes block servers in data centers. If the checker says it could not read a video online but works on your own computer, that is the reason.
