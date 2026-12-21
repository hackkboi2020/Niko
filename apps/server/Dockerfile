# Build:  docker build -t niko-server ./apps/server
# Run:    docker run -p 8787:8787 -p 8788:8788/udp -v niko-data:/data niko-server
# (Build the bundle first: cd apps/server && npm ci && npm run bundle)
FROM node:24-alpine

WORKDIR /app
COPY dist/niko-server.mjs ./niko-server.mjs

ENV NIKO_DATA_DIR=/data \
    NIKO_HOST=0.0.0.0 \
    NIKO_PORT=8787 \
    NIKO_DISCOVERY_PORT=8788 \
    NIKO_MODEL=qwen3.5:4b \
    OLLAMA_URL=http://host.docker.internal:11434

VOLUME ["/data"]
EXPOSE 8787 8788/udp

# Use --add-host=host.docker.internal:host-gateway on Linux so the container can reach Ollama on the host.
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/health >/dev/null || exit 1

CMD ["node", "/app/niko-server.mjs"]
