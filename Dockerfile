FROM node:20-slim

# ffmpeg/ffprobe + fonts for subtitle burn-in
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg fonts-dejavu-core python3 python3-pip ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Optional: install Demucs for vocal/instrumental separation (large, ~1GB+)
ARG INSTALL_DEMUCS=0
RUN if [ "$INSTALL_DEMUCS" = "1" ]; then pip3 install --no-cache-dir demucs; fi

WORKDIR /app
COPY package.json* ./
COPY server ./server
COPY public ./public

ENV PORT=8787
ENV DATA_DIR=/app/data
RUN mkdir -p /app/data

EXPOSE 8787
CMD ["node", "server/index.js"]
