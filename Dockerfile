FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm run ci:install

COPY . .
RUN npm run compile

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/dist-bin/tradingagents /usr/local/bin/tradingagents

ENV TRADINGAGENTS_NO_UPDATE_CHECK=1 \
    TRADINGAGENTS_HOME=/data
VOLUME ["/data"]

ENTRYPOINT ["tradingagents"]
CMD ["--help"]
