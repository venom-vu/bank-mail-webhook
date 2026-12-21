# syntax=docker/dockerfile:1
ARG NODE_VERSION=26.15.1
ARG PNPM_VERSION=12.30.1

FROM node:${NODE_VERSION}-slim AS base
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
    BMW_CONFIG=/config/config.yml
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# The database lives in /app/data; create it owned by the unprivileged user so a fresh volume is writable.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
VOLUME /app/data
CMD ["node", "dist/main.js"]
