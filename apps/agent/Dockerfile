# Par agent. Build from the repo root:
#   docker build -f apps/agent/Dockerfile -t par-agent .
FROM node:24-slim
RUN corepack enable
WORKDIR /app

# The whole workspace (see .dockerignore): pnpm resolves workspace packages from it.
COPY . .
RUN pnpm install --frozen-lockfile --filter "@par/agent..." \
 && pnpm --filter @par/shared build \
 && pnpm --filter @par/chain build

# Secrets (AGENT_SECRET_KEY, ANTHROPIC_API_KEY, ...) come from the runtime env, never the image.
# .env.deployed (public contract IDs) is baked in; any of its keys can be overridden by env.
ENV PORT=8787
EXPOSE 8787
CMD ["pnpm", "--filter", "@par/agent", "start"]
