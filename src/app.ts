import { Prisma, PrismaClient } from '@prisma/client';
import { rateLimit } from 'express-rate-limit';
import express, { type ErrorRequestHandler } from 'express';
import {
  loginSchema,
  signUpSchema,
  evalTokenSchema,
  profileUpdateSchema,
  cityCoordinates,
} from './domain/profile.js';
import { hashBearerToken, hashPassword, newBearerToken, verifyPassword } from './domain/security.js';
import { requireAuth } from './api/auth.js';
import { ApiError } from './api/errors.js';
import { createCommerceRouter } from './api/commerce.js';
import { createMcpEndpoint } from './api/mcp.js';
import { createChatRouter } from './api/chat.js';
import path from 'node:path';

interface AppOptions {
  prisma: PrismaClient;
  tokenSecret: string;
}

export function createApp({ prisma, tokenSecret }: AppOptions) {
  if (tokenSecret.length < 32) {
    throw new Error('TOKEN_HASH_SECRET must contain at least 32 characters');
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  app.post(
    '/api/eval/token',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 10,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
    async (request, response) => {
      const parsed = evalTokenSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: {
            code: 'INVALID_PROFILE',
            message: 'The profile is invalid',
            details: parsed.error.issues,
          },
        });
        return;
      }

      const token = newBearerToken();
      const tokenHash = hashBearerToken(token, tokenSecret);
      const coordinates = cityCoordinates[parsed.data.city];
      await prisma.$transaction(async (transaction) => {
        const user = await transaction.user.create({
          data: {
            diet: parsed.data.diet,
            allergens: parsed.data.allergens,
            city: parsed.data.city,
            address: parsed.data.city,
            latitude: coordinates.latitude,
            longitude: coordinates.longitude,
            defaultBudget: parsed.data.budget ?? null,
          },
        });
        await transaction.apiToken.create({ data: { userId: user.id, tokenHash } });
        await transaction.cart.create({ data: { userId: user.id } });
      });

      response.status(201).json({ token });
    },
  );

  app.post('/api/auth/signup', async (request, response) => {
    const parsed = signUpSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: {
          code: 'INVALID_SIGNUP',
          message: 'The signup details are invalid',
          details: parsed.error.issues,
        },
      });
      return;
    }

    const coordinates = cityCoordinates[parsed.data.city];
    const token = newBearerToken();
    const tokenHash = hashBearerToken(token, tokenSecret);
    try {
      const passwordHash = await hashPassword(parsed.data.password);
      await prisma.$transaction(async (transaction) => {
        const user = await transaction.user.create({
          data: {
            email: parsed.data.email.toLowerCase(),
            passwordHash,
            diet: parsed.data.diet,
            allergens: parsed.data.allergens,
            city: parsed.data.city,
            address: parsed.data.address,
            latitude: coordinates.latitude,
            longitude: coordinates.longitude,
            defaultBudget: parsed.data.budget ?? null,
          },
        });
        await transaction.apiToken.create({ data: { userId: user.id, tokenHash } });
        await transaction.cart.create({ data: { userId: user.id } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        response.status(409).json({
          error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists' },
        });
        return;
      }
      throw error;
    }

    response.status(201).json({ token });
  });

  app.post('/api/auth/login', async (request, response) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: {
          code: 'INVALID_LOGIN',
          message: 'The login details are invalid',
          details: parsed.error.issues,
        },
      });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
      select: { id: true, passwordHash: true },
    });
    if (!user?.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      response.status(401).json({
        error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' },
      });
      return;
    }

    const token = newBearerToken();
    const tokenHash = hashBearerToken(token, tokenSecret);
    await prisma.apiToken.create({ data: { userId: user.id, tokenHash } });
    response.status(200).json({ token });
  });

  app.get('/api/profile', requireAuth(prisma, tokenSecret), async (request, response) => {
    const userId = request.userAuth?.userId;
    if (!userId) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication is required');
    }
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        diet: true,
        allergens: true,
        city: true,
        address: true,
        defaultBudget: true,
      },
    });
    if (!user) {
      throw new ApiError(404, 'USER_NOT_FOUND', 'User profile was not found');
    }
    response.json(user);
  });

  app.patch('/api/profile', requireAuth(prisma, tokenSecret), async (request, response) => {
    const userId = request.userAuth?.userId;
    if (!userId) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication is required');
    }
    const parsed = profileUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: {
          code: 'INVALID_PROFILE',
          message: 'The profile update is invalid',
          details: parsed.error.issues,
        },
      });
      return;
    }

    const coordinates = parsed.data.city ? cityCoordinates[parsed.data.city] : undefined;
    const user = await prisma.user.update({
      where: { id: userId },
      data: {
        ...(parsed.data.diet === undefined ? {} : { diet: parsed.data.diet }),
        ...(parsed.data.allergens === undefined ? {} : { allergens: parsed.data.allergens }),
        ...(parsed.data.city === undefined ? {} : { city: parsed.data.city }),
        ...(parsed.data.address === undefined ? {} : { address: parsed.data.address }),
        ...(parsed.data.budget === undefined ? {} : { defaultBudget: parsed.data.budget }),
        ...(coordinates === undefined
          ? {}
          : { latitude: coordinates.latitude, longitude: coordinates.longitude }),
        profileVersion: { increment: 1 },
      },
      select: {
        id: true,
        email: true,
        diet: true,
        allergens: true,
        city: true,
        address: true,
        defaultBudget: true,
        profileVersion: true,
      },
    });
    response.json(user);
  });

  app.use('/api', createCommerceRouter(prisma, tokenSecret));
  app.use('/api/chat', createChatRouter(prisma, tokenSecret));
  app.use('/mcp', createMcpEndpoint(prisma, tokenSecret));
  app.get('/healthz', async (_request, response) => {
    await prisma.$queryRaw`SELECT 1`;
    response.status(200).json({ status: 'ok' });
  });
  app.use(express.static(path.resolve(process.cwd(), 'dist', 'public')));

  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof ApiError) {
      response.status(error.status).json({
        error: { code: error.code, message: error.message },
      });
      return;
    }
    if (error instanceof SyntaxError && 'body' in error) {
      response.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON' },
      });
      return;
    }
    console.error('Unhandled API error', error);
    response.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
    });
  };
  app.use(errorHandler);

  return app;
}
