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

# Coolify بعد از start-period (۲۴۰ ثانیه) هر ~۳۰ ثانیه وضعیتِ سلامت را می‌پرسد و تا retries تلاش می‌کند. راه‌اندازیِ
# اپ روی سرورِ فعلی (build ~۹ دقیقه) تا ~۶ دقیقه طول کشید و با retries=5 درست چند ثانیه قبل از بالا آمدن «unhealthy» شد و
# Coolify به نسخهٔ قبلی برگشت. retries بیشتر، تحمل را بالا می‌برد (۲۴۰ + ۱۵×۳۰ ≈ ۱۱ دقیقه) بدونِ اینکه deployهای سریع
# کندتر شوند — به‌محض سالم‌شدن، همان لحظه تمام می‌شود.
HEALTHCHECK --interval=30s --timeout=10s --start-period=600s --retries=20 \
  CMD wget -q -T 10 -O /dev/null http://127.0.0.1:${PORT}/ || exit 1

ENTRYPOINT ["./docker-entrypoint.sh"]
