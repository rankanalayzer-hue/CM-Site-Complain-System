# Site Complaints: production image for PostgreSQL hosting (web and worker use the same image).
#   web:    node node_modules/next/dist/bin/next start -p $PORT
#   worker: node node_modules/tsx/dist/cli.mjs scripts/push-worker.ts
#   setup:  npx prisma migrate deploy && npx tsx prisma/seed.ts   (APP_ENV=production: 9 sites only)

FROM node:22-alpine AS deps
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Switch Prisma to the generated PostgreSQL schema and its own migration history.
RUN node scripts/make-postgres-schema.mjs --check \
 && cp prisma/postgres/schema.prisma prisma/schema.prisma \
 && rm -rf prisma/migrations && cp -r prisma/postgres/migrations prisma/migrations \
 && npx prisma generate \
 && NEXT_TELEMETRY_DISABLED=1 npx next build

FROM node:22-alpine AS runtime
RUN apk add --no-cache openssl tini
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
COPY --from=build --chown=node:node /app ./
USER node
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["sh", "-c", "exec node node_modules/next/dist/bin/next start -p ${PORT}"]
