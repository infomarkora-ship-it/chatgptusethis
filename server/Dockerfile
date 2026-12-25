FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
# v6: the vendored InstantDM app (source untouched per RULE 1; dist is precompiled, no build step)
COPY inbound/package.json inbound/package-lock.json inbound/tsconfig.json ./inbound/
COPY inbound/dist ./inbound/dist
COPY inbound/src ./inbound/src
COPY inbound/scripts ./inbound/scripts
# install the platform's deps (and via postinstall, the InstantDM app's own runtime deps)
RUN npm install --omit=dev --no-audit --no-fund
ENV NODE_ENV=production
# Database: set DATABASE_URL to a postgres:// address and it is used (recommended; InstantDM needs it).
# Without DATABASE_URL the server falls back to the SQLite file at DB_PATH and the InstantDM inbound host stays off.
# One-time migration of an old SQLite file: node scripts/migrate-sqlite-to-postgres.js <file> "$DATABASE_URL"
ENV DB_PATH=/data/magnetengine.db
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
