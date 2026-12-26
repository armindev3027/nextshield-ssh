# ==============================================================================
# NextShield SSH — Multi-Stage Production Dockerfile (Control Plane)
# Uses Node.js 22 LTS built-in node:sqlite (zero native DB build dependencies).
# ==============================================================================
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

FROM node:22-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV NEXTSHIELD_DATA_DIR=/app/data
ENV NEXTSHIELD_ENABLE_HOST_EXEC=false

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# Keep application bundle and node scripts root-owned (read-only to runtime user);
# grant write access strictly to /app/data for SQLite and vault state.
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/scripts ./scripts

RUN mkdir -p /app/data && chown -R node:node /app/data && chmod 700 /app/data

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.PORT||3000;fetch('http://127.0.0.1:'+p+'/api/auth/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.cjs"]
