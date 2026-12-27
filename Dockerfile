FROM node:26-bookworm-slim AS dependencies
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ make python3 \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/

FROM dependencies AS build
RUN npm ci

COPY client/ ./client/
COPY server/ ./server/
RUN npm run build

FROM dependencies AS production-dependencies
RUN npm ci --omit=dev --workspace server

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000

COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/server ./server
COPY --from=build /app/client/dist/client/browser ./client/dist/client/browser
COPY --from=build /app/server/dist ./server/dist

USER node
EXPOSE 3000
CMD ["node", "server/dist/index.js"]
