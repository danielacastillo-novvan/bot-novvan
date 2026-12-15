# ---------- compilación ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
# whatsapp-web.js usa el Chromium del sistema (no descargar otro)
ENV PUPPETEER_SKIP_DOWNLOAD=true
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---------- ejecución ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    LOG_PRETTY=true \
    PUPPETEER_SKIP_DOWNLOAD=true \
    CHROMIUM_PATH=/usr/bin/chromium \
    DATA_DIR=/app/data \
    TZ=America/Lima
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-liberation fonts-noto-color-emoji ca-certificates tini tzdata libaio1 unzip \
    && rm -rf /var/lib/apt/lists/*
# Oracle Instant Client 19 (necesario para Oracle 11g). Pon el .zip "Basic Light" de Linux x64 en la carpeta oracle/
# (ver ORACLE.md). Si no hay .zip, la imagen se construye igual y el bot funciona sin Oracle.
COPY oracle/ /tmp/oracle/
RUN set -e; z=$(ls /tmp/oracle/instantclient-basic*linux*.zip 2>/dev/null | head -n1 || true); \
    if [ -n "$z" ]; then \
      mkdir -p /opt/oracle && unzip -q "$z" -d /opt/oracle && \
      ln -s "$(ls -d /opt/oracle/instantclient_* | head -n1)" /opt/oracle/instantclient && \
      echo /opt/oracle/instantclient > /etc/ld.so.conf.d/oracle-instantclient.conf && ldconfig && \
      echo "Oracle Instant Client instalado: $(ls -d /opt/oracle/instantclient_*)"; \
    else echo "Sin Oracle Instant Client (oracle/*.zip no encontrado)"; fi; \
    rm -rf /tmp/oracle
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# atajo para los scripts: docker compose exec bot bot tecnicos listar
RUN printf '#!/bin/sh\nset -e\ns="$1"; shift\nexec node /app/dist/scripts/"$s".js "$@"\n' > /usr/local/bin/bot && chmod +x /usr/local/bin/bot \
    && mkdir -p /app/data && chown -R node:node /app
USER node
VOLUME ["/app/data"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
