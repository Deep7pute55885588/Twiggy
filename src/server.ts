import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { createApp } from './app.js';
import { startOrderSimulator } from './domain/order-simulator.js';

const port = Number(process.env.PORT ?? '3000');
const databaseUrl = process.env.DATABASE_URL;
const tokenSecret = process.env.TOKEN_HASH_SECRET;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}
if (!tokenSecret || tokenSecret.length < 32) {
  throw new Error('TOKEN_HASH_SECRET must contain at least 32 characters');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const prisma = new PrismaClient();
const app = createApp({ prisma, tokenSecret });
const orderSimulator = startOrderSimulator(prisma);
const server = app.listen(port, () => {
  console.info(`Twiggy Genie listening on port ${port}`);
});

function shutdown(signal: NodeJS.Signals): void {
  console.info(`Received ${signal}; shutting down`);
  clearInterval(orderSimulator);
  server.close(() => {
    void prisma.$disconnect().then(() => process.exit(0));
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
