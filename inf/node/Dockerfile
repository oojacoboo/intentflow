# syntax=docker/dockerfile:1

# Set from .node-version by inf/bin/compose
ARG NODE_VERSION

# Reduces the two manifests to the versions the image needs, so other edits to them keep the image cached
FROM node:${NODE_VERSION}-trixie-slim AS versions
WORKDIR /versions
COPY package.json pnpm-workspace.yaml ./
RUN node -p "require('./package.json').packageManager" > package-manager \
    && sed -n "s/^  '@playwright\/test': //p" pnpm-workspace.yaml > playwright \
    && grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$' playwright


FROM node:${NODE_VERSION}-trixie-slim

SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

ENV COREPACK_HOME=/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PLAYWRIGHT_BROWSERS_PATH=/playwright-browsers \
    npm_config_store_dir=/pnpm-store

# The browser builds have to match the installed @playwright/test exactly
COPY --from=versions /versions/playwright /versions/
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates git \
    && npx --yes "playwright@$(< /versions/playwright)" install --with-deps --only-shell chromium firefox webkit \
    && rm -rf /var/lib/apt/lists/* /root/.npm

# Node stopped shipping corepack in version 25
COPY --from=versions /versions/package-manager /versions/
RUN npm install --global corepack \
    && corepack enable pnpm \
    && corepack prepare "$(< /versions/package-manager)" --activate \
    && rm -rf /root/.npm

# The node user takes the host user's ids, so files written to the mounted repository belong to them
ARG HOST_UID=1000
ARG HOST_GID=1000
RUN groupmod --non-unique --gid "$HOST_GID" node \
    && usermod --non-unique --uid "$HOST_UID" --gid "$HOST_GID" node

# A new volume copies the owner of the directory it is mounted over. Keep in step with docker-compose.yml
RUN mkdir -p /agent-cli /home/node/.expo /pnpm-store /intentflow/{node_modules,packages/{core,server,react,ui,mcp}/node_modules,examples/{coffee-shop,coffee-shop-native}/node_modules,site/node_modules} \
    && mkdir --mode 700 /agent-home \
    && chown -R node:node /agent-cli /agent-home /corepack /home/node/.expo /pnpm-store /intentflow

USER node
WORKDIR /intentflow
