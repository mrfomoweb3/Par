# Par agent. Build from the repo root:
#   docker build -f apps/agent/Dockerfile -t par-agent .
FROM node:24-slim
RUN corepack enable
WORKDIR /app

# The whole workspace (see .dockerignore): pnpm resolves workspace packages from it.
COPY . .
RUN pnpm install --frozen-lockfile --filter "@par/agent..." \
 && pnpm --filter @par/shared build \
 && pnpm --filter @par/chain build \
 && pnpm --filter @par/agent build

# Secrets (AGENT_SECRET_KEY, ANTHROPIC_API_KEY, ...) come from the runtime env, never the image.
# Contract IDs come from .env.deployed when present, else from env (on Railway: service variables).
ENV PORT=8787
# Plain node on compiled JS: no pnpm or tsx process alongside it, about half the memory.
# A capped heap keeps the V8 garbage collector from growing memory it doesn't need.
ENV NODE_OPTIONS=--max-old-space-size=256
WORKDIR /app/apps/agent
EXPOSE 8787
CMD ["node", "dist/main.js"]
