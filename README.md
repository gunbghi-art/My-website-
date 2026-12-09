# Jaku'r - Upload method
Files: index.html, server.js, Dockerfile, README.md

## Put it online (Render)
1. Upload all four files (index.html, server.js and Dockerfile changed in this version) to your GitHub repository (uploading a file with the same name replaces the old one).
2. Render rebuilds by itself. Wait until it says "Live".
3. Environment variable: PASSWORD = (your password)
4. To check the tools, open  YOUR-RENDER-LINK/api/ping
   It should show: "ytdlp":true,"ffmpeg":true. If ytdlp is false, the page shows the reason.

## Run on your own computer instead
Install Node.js 18+, ffmpeg and yt-dlp, then run: node server.js   and open http://localhost:3000

Note: TikTok sometimes blocks servers in data centers. If the checker cannot read a video online but works on your computer, that is the reason.
