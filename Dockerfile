FROM node:22.18.0-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run data:download && npm run build

ENV NODE_ENV=production
ENV PORT=8080

CMD ["sh", "-c", "npm run db:push && npm run db:seed && npm start"]
