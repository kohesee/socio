# syntax=docker/dockerfile:1

# ── Web application and pipeline worker ───────────────────────────────────────
#
# One image, two commands. The Next.js app and the worker share every library
# they use — the Supabase client, the queries, the pipeline stages — so building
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
# Public env vars are inlined at build time by Next, so they have to be present
# now rather than at run time. They are not secrets: the anon key is designed to
# be shipped to browsers and is only safe because row-level security is what
# actually restricts access.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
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
COPY --from=build --chown=nodeapp:nodejs /app/supabase ./supabase
# The bundled synthetic corpus. Without a Bright Data key the collect stage
# replays this against the real schedule, so omitting it produces a pipeline
# that runs cleanly over nothing — "0 processed", no error, an empty platform.
COPY --from=build --chown=nodeapp:nodejs /app/data ./data
COPY --from=build --chown=nodeapp:nodejs /app/package.json ./package.json
COPY --from=build --chown=nodeapp:nodejs /app/tsconfig.json ./tsconfig.json

# The service role key lives here and bypasses row-level security, so the
# process that holds it does not run as root.
USER nodeapp
CMD ["npx", "tsx", "--tsconfig", "tsconfig.json", "scripts/worker.ts"]
