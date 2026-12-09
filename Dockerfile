FROM node:20-slim
# ffmpeg for Optimize. yt-dlp is the standalone binary (needs no Python) for the Video checker.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux -o /usr/local/bin/yt-dlp \
 && chmod a+rx /usr/local/bin/yt-dlp \
 && yt-dlp --version
WORKDIR /app
COPY index.html server.js ./
ENV PORT=10000
EXPOSE 10000
CMD ["node", "server.js"]
