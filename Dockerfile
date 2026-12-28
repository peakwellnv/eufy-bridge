FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY patch-sdk.mjs ./
RUN node patch-sdk.mjs
COPY server.js media.js cellular-relay.js transcode.js speech-ledger.js whatsapp-video.js frame.js latest-frame.js recordings.js recordings-routes.js recordings-mp4.js recordings-local.js data-budget.js recordings-metadata.js recordings-transport.js recordings-download.js power.js ./
ENV PORT=8090
CMD ["node", "server.js"]
