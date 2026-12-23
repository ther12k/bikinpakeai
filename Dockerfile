FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS dev
WORKDIR /app
RUN chown bun:bun /app
USER bun
COPY --chown=bun:bun package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY --chown=bun:bun index.html tsconfig.json vite.config.ts ./
COPY --chown=bun:bun src/ ./src/
COPY --chown=bun:bun public/ ./public/
EXPOSE 5173
CMD ["bun", "run", "--bun", "dev", "--host", "0.0.0.0", "--port", "5173", "--strictPort"]

FROM dev AS check
USER root
RUN apk add --no-cache git
USER bun
COPY --chown=bun:bun tests/ ./tests/
COPY --chown=bun:bun bridge/ ./bridge/
COPY --chown=bun:bun examples/ ./examples/
COPY --chown=bun:bun docs/ ./docs/
COPY --chown=bun:bun mcp/ ./mcp/
CMD ["sh", "-ec", "bun run --bun check && bun test ./tests"]

FROM dev AS build
RUN bun run --bun check && bun run --bun build

FROM busybox:1.36.1-musl@sha256:3c6ae8008e2c2eedd141725c30b20d9c36b026eb796688f88205845ef17aa213 AS web
WORKDIR /www
COPY --from=build /app/dist/ ./
USER 65534:65534
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=2s --retries=3 CMD wget -q --spider http://127.0.0.1:8080/ || exit 1
CMD ["httpd", "-f", "-p", "8080", "-h", "/www"]
