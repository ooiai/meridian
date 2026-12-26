FROM rust:1.94.0-bookworm AS routes
WORKDIR /routes
COPY backend/crates/api-http/export.rs ./
COPY backend/crates/api-http/src/browser.rs src/
RUN rustc --edition=2024 export.rs -o export && ./export > browser-routes.json

FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.29.0
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
COPY frontend/apps/console/package.json apps/console/
RUN pnpm install --frozen-lockfile
COPY frontend/ .
COPY --from=routes /routes/browser-routes.json apps/console/scripts/
RUN pnpm --filter @ooiai/meridian-console exec vite build
FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/apps/console/node_modules apps/console/node_modules
COPY --from=build /app/apps/console/dist apps/console/dist
COPY --from=build --chown=node:node /app/apps/console/scripts apps/console/scripts
ENV BIND=0.0.0.0 PORT=8608 NODE_ENV=production
USER node
CMD ["node","apps/console/scripts/serve.mjs"]
