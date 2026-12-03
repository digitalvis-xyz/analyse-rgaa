# Image officielle Playwright : Chromium et ses dépendances système déjà installés.
# La version doit correspondre à playwright-core dans package.json.
ARG BASE_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble
FROM ${BASE_IMAGE}

ENV NODE_ENV=production \
    DATA_DIR=/app/data/runtime \
    PORT=8080

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY data/rgaa-criteria.json ./data/rgaa-criteria.json

RUN mkdir -p /app/data/runtime && chown -R pwuser:pwuser /app/data
USER pwuser

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
