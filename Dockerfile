# ============================================
# Stage 1: Install dependencies
# ============================================
FROM node:20-alpine AS deps

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

# ============================================
# Stage 2: Final image
# ============================================
FROM node:20-alpine

RUN apk add --no-cache \
    ca-certificates \
    su-exec \
    && rm -rf /var/cache/apk/*

# Create non-root user
RUN adduser -D appuser

WORKDIR /app

# Copy node_modules from deps stage
COPY --from=deps --chown=appuser:appuser /app/node_modules ./node_modules

# Copy runtime source code
COPY --chown=appuser:appuser package.json server.js ./
COPY --chown=appuser:appuser lib ./lib
COPY --chown=appuser:appuser public ./public

# Copy entrypoint script
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod +x /usr/local/bin/docker-entrypoint.sh

# Create writable /data directory for optional DATA_DIR volume
RUN mkdir -p /data && chown appuser:appuser /data

ENV NODE_ENV=production

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

USER appuser

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.js"]