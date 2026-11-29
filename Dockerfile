FROM node:22-alpine AS deps
RUN apk add --no-cache python3 make g++ openssl libc6-compat curl
WORKDIR /app

COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./

ENV DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/karayeban"
# Coolify injects NODE_ENV=production as a build ARG, which would skip
# typescript and @types/* and break `tsc`. --include=dev keeps them.
RUN npm ci --include=dev

FROM node:22-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/karayeban"
RUN npm run build

FROM node:22-alpine AS runner
RUN apk add --no-cache openssl libc6-compat curl wget
WORKDIR /app

ENV NODE_ENV=production

# Default value only. Coolify can override this.
ENV PORT=4000

COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
COPY docker-entrypoint.sh ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

RUN mkdir -p /app/uploads /app/backups && chmod +x docker-entrypoint.sh && chown -R node:node /app

USER node

# Documentation only. Runtime port comes from ENV.
EXPOSE ${PORT}

# Coolify healthchecks تعطیل شده‌اند تا false-negative حین migration و startup موجب rollback نشود.
# سلامت اپ از GET / و endpointهای API بررسی می‌شود؛ این container مستقل از healthcheck Docker اجرا می‌شود.

ENTRYPOINT ["./docker-entrypoint.sh"]
