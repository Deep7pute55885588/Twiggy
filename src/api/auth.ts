import type { NextFunction, Request, Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { hashBearerToken } from '../domain/security.js';
import { ApiError } from './errors.js';

export function requireAuth(prisma: PrismaClient, tokenSecret: string) {
  return async (request: Request, _response: Response, next: NextFunction): Promise<void> => {
    const authorization = request.header('authorization');
    const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{32,})$/);
    if (!match) {
      next(new ApiError(401, 'AUTH_REQUIRED', 'A valid bearer token is required'));
      return;
    }
    const rawToken = match[1];
    if (!rawToken) {
      next(new ApiError(401, 'AUTH_REQUIRED', 'A valid bearer token is required'));
      return;
    }

    const tokenHash = hashBearerToken(rawToken, tokenSecret);
    const token = await prisma.apiToken.findFirst({
      where: { tokenHash, revokedAt: null },
      select: { id: true, userId: true },
    });
    if (!token) {
      next(new ApiError(401, 'AUTH_INVALID', 'The bearer token is invalid or revoked'));
      return;
    }

    request.userAuth = { userId: token.userId, tokenId: token.id };
    next();
  };
}
