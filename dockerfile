FROM node:24-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci --include=dev

COPY tsconfig.json ./
COPY prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src

RUN npm run build

EXPOSE 3000

CMD ["npm", "start"]
