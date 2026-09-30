# syntax=docker/dockerfile:1

# ── Web application and pipeline worker ───────────────────────────────────────
#
# One image, two commands. The Next.js app and the worker share every library
# they use — the database layer, the queries, the pipeline stages — so building
# them separately would build the same tree twice and leave two things to keep
# in step. Compose runs the same image with different entrypoints.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Nothing is inlined at build time: the browser never talks to the database, so
# there is no public URL or key to bake in. DATABASE_URL is read by the server
# at run time.
RUN npm run build

# ── Web runtime ───────────────────────────────────────────────────────────────
FROM node:22-alpine AS web
WORKDIR /app
ENV NODE_ENV=production

# Unprivileged. The container needs to read its own bundle and nothing else.
RUN addgroup -g 1001 -S nodejs && adduser -S -u 1001 -G nodejs nextjs

COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "server.js"]

# ── Worker runtime ────────────────────────────────────────────────────────────
#
# Carries the full node_modules rather than the standalone bundle. The worker is
# a script run under tsx, not a Next route, so Next's dependency tracing does
# not cover it — and tsx pulls in esbuild and a chain of its own requires.
#
# Copying selected subtrees was tried first and is a trap: it produces an image
# that builds cleanly and dies at startup on a transitive dependency nobody
# listed. The extra size is the price of the worker being a script.
FROM node:22-alpine AS worker
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -g 1001 -S nodejs && adduser -S -u 1001 -G nodejs nodeapp

COPY --from=deps --chown=nodeapp:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=nodeapp:nodejs /app/src ./src
COPY --from=build --chown=nodeapp:nodejs /app/scripts ./scripts
COPY --from=build --chown=nodeapp:nodejs /app/db ./db
# The bundled synthetic corpus. Without a Bright Data key the collect stage
# replays this against the real schedule, so omitting it produces a pipeline
# that runs cleanly over nothing — "0 processed", no error, an empty platform.
COPY --from=build --chown=nodeapp:nodejs /app/data ./data
COPY --from=build --chown=nodeapp:nodejs /app/package.json ./package.json
COPY --from=build --chown=nodeapp:nodejs /app/tsconfig.json ./tsconfig.json

# The worker connects as the database owner, which row-level security does not
# restrict, so the process holding that connection does not run as root.
USER nodeapp
CMD ["npx", "tsx", "--tsconfig", "tsconfig.json", "scripts/worker.ts"]
