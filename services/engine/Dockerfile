# ============================================================================
# CONTAINER 1: LIVE GAME ENGINE CONTAINER (Google Cloud Run Service)
# Strictly isolated from agent workers — contains NO git repo, NO .agents/,
# NO Cloud Build permissions, and NO GEMINI_API_KEY.
# ============================================================================
FROM node:22-alpine

RUN addgroup -g 10001 -S engine && adduser -u 10001 -S engine -G engine

WORKDIR /app
COPY services/engine/package.json ./package.json
COPY services/engine/src ./src
COPY services/engine/data ./data
COPY services/engine/public ./public

RUN chown -R engine:engine /app
USER 10001:10001

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["node", "src/server.mjs"]
