FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm run ci:install

COPY . .
RUN npm run compile

FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/dist-bin/tradingagents /usr/local/bin/tradingagents
COPY web /app/web

ENV TRADINGAGENTS_NO_UPDATE_CHECK=1 \
    TRADINGAGENTS_HOME=/data \
    WEB_PORT=3000 \
    HOST=0.0.0.0
EXPOSE 3000
VOLUME ["/data"]
WORKDIR /app

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.WEB_PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/web/server.mjs"]
