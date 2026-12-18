FROM node:24-alpine

WORKDIR /app

# Prisma's engines need OpenSSL on Alpine.
RUN apk add --no-cache openssl

COPY package*.json ./

RUN npm ci --include=dev

COPY tsconfig.json ./
COPY prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
COPY web ./web

RUN npm run build

EXPOSE 3000

# Apply pending migrations on every start so a fresh `docker compose up` has a schema.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/server.js"]
