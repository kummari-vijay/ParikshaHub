FROM node:22-alpine
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/

RUN pnpm install --filter @parikshahub/web --frozen-lockfile=false

COPY apps/web/ apps/web/

EXPOSE 5173
CMD ["pnpm", "--filter", "@parikshahub/web", "dev"]
