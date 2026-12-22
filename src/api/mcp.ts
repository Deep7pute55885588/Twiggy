import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { hostHeaderValidation, originValidation } from '@modelcontextprotocol/express';
import type { Request, Response, Router } from 'express';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/server';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ConfirmationApprovalKind } from '@prisma/client';
import { addCartItem, readCart } from './commerce.js';
import { ApiError } from './errors.js';
import { searchRestaurants, getRestaurantMenu } from '../domain/commerce.js';
import { approveOrderRequirement, placeOrder, previewOrder } from '../domain/ordering.js';
import { hashBearerToken } from '../domain/security.js';

const toolInputSchemas = {
  search_restaurants: z.object({
    cuisine: z.string().trim().min(1).max(64).optional(),
    vegetarianOnly: z.boolean().optional(),
    maxPrice: z.number().int().min(1).max(100_000).optional(),
    minRating: z.number().min(0).max(5).optional(),
    maxEtaMinutes: z.number().int().min(1).max(24 * 60).optional(),
  }),
  get_menu: z.object({ restaurantId: z.string().min(1).max(64) }),
  add_to_cart: z.object({ dishId: z.string().min(1).max(64), quantity: z.number().int().min(1).max(20) }),
  view_cart: z.object({}),
  preview_order: z.object({}),
  approve_order: z.object({
    confirmationId: z.string().min(32).max(256),
    kind: z.enum([ConfirmationApprovalKind.HIGH_VALUE, ConfirmationApprovalKind.OVER_BUDGET]),
    approved: z.boolean(),
  }),
  place_order: z.object({
    confirmationId: z.string().min(32).max(256),
    approvalIds: z.array(z.string().min(32).max(256)).max(2).default([]),
  }),
  track_order: z.object({ orderId: z.string().min(1).max(128) }),
  cancel_order: z.object({ orderId: z.string().min(1).max(128) }),
};

const toolOutputSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.record(z.string(), z.unknown()) }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

type ToolOutput = z.infer<typeof toolOutputSchema>;

function toolResult(result: ToolOutput) {
  return {
    structuredContent: result,
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
  };
}

function toolError(error: unknown) {
  if (error instanceof ApiError) {
    const result: ToolOutput = {
      ok: false,
      error: { code: error.code, message: error.message },
    };
    return { ...toolResult(result), isError: true as const };
  }
  console.error('Unhandled MCP tool error', error);
  const result: ToolOutput = {
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: 'The tool could not complete the request' },
  };
  return { ...toolResult(result), isError: true as const };
}

function createTwiggyMcpServer(prisma: PrismaClient, tokenSecret: string): McpServer {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });

  server.registerTool(
    'search_restaurants',
    {
      description: 'Find restaurants in the authenticated user city matching available filters.',
      inputSchema: toolInputSchemas.search_restaurants,
      outputSchema: toolOutputSchema,
    },
    async (input, context) => {
      try {
        const userId = authenticatedUserId(context.http?.authInfo?.clientId);
        const filters = {
          ...(input.cuisine === undefined ? {} : { cuisine: input.cuisine }),
          ...(input.vegetarianOnly === undefined ? {} : { vegetarianOnly: input.vegetarianOnly }),
          ...(input.maxPrice === undefined ? {} : { maxPrice: input.maxPrice }),
          ...(input.minRating === undefined ? {} : { minRating: input.minRating }),
          ...(input.maxEtaMinutes === undefined ? {} : { maxEtaMinutes: input.maxEtaMinutes }),
        };
        const results = await searchRestaurants(prisma, userId, filters);
        return toolResult({ ok: true, data: { restaurants: results } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'get_menu',
    {
      description: 'Get the dietary- and allergen-compatible menu for one restaurant.',
      inputSchema: toolInputSchemas.get_menu,
      outputSchema: toolOutputSchema,
    },
    async ({ restaurantId }, context) => {
      try {
        const menu = await getRestaurantMenu(
          prisma,
          authenticatedUserId(context.http?.authInfo?.clientId),
          restaurantId,
        );
        return toolResult({ ok: true, data: { menu } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      description: 'Add a compatible dish to the authenticated user cart.',
      inputSchema: toolInputSchemas.add_to_cart,
      outputSchema: toolOutputSchema,
    },
    async ({ dishId, quantity }, context) => {
      try {
        const cart = await addCartItem(
          prisma,
          authenticatedUserId(context.http?.authInfo?.clientId),
          dishId,
          quantity,
        );
        return toolResult({ ok: true, data: { cart } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      description: 'Read the authenticated user cart and calculated total.',
      inputSchema: toolInputSchemas.view_cart,
      outputSchema: toolOutputSchema,
    },
    async (_input, context) => {
      try {
        const cart = await readCart(
          prisma,
          authenticatedUserId(context.http?.authInfo?.clientId),
        );
        return toolResult({ ok: true, data: { cart } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'preview_order',
    {
      description: 'Create a five-minute exact-cart preview; do not place the order without user confirmation.',
      inputSchema: toolInputSchemas.preview_order,
      outputSchema: toolOutputSchema,
    },
    async (_input, context) => {
      try {
        const preview = await previewOrder(
          prisma,
          authenticatedUserId(context.http?.authInfo?.clientId),
          tokenSecret,
        );
        return toolResult({ ok: true, data: { preview } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'place_order',
    {
      description: 'Place an order using the preview confirmation id and all required separate approval ids.',
      inputSchema: toolInputSchemas.place_order,
      outputSchema: toolOutputSchema,
    },
    async ({ confirmationId, approvalIds }, context) => {
      try {
        const userId = authenticatedUserId(context.http?.authInfo?.clientId);
        const order = await placeOrder(prisma, userId, tokenSecret, confirmationId, approvalIds);
        return toolResult({ ok: true, data: { order } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'approve_order',
    {
      description: 'Record a separate explicit user approval for a high-value or over-budget order preview.',
      inputSchema: toolInputSchemas.approve_order,
      outputSchema: toolOutputSchema,
    },
    async ({ confirmationId, kind, approved }, context) => {
      try {
        const approval = await approveOrderRequirement(
          prisma,
          authenticatedUserId(context.http?.authInfo?.clientId),
          confirmationId,
          kind,
          approved,
          tokenSecret,
        );
        return toolResult({ ok: true, data: { approval } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'track_order',
    {
      description: 'Track one order belonging to the authenticated user.',
      inputSchema: toolInputSchemas.track_order,
      outputSchema: toolOutputSchema,
    },
    async ({ orderId }, context) => {
      try {
        const order = await prisma.order.findFirst({
          where: { id: orderId, userId: authenticatedUserId(context.http?.authInfo?.clientId) },
          include: { restaurant: { select: { id: true, name: true } }, items: true },
        });
        if (!order) {
          throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found');
        }
        return toolResult({ ok: true, data: { order } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'cancel_order',
    {
      description: 'Cancel the authenticated user order if it has not been dispatched.',
      inputSchema: toolInputSchemas.cancel_order,
      outputSchema: toolOutputSchema,
    },
    async ({ orderId }, context) => {
      try {
        const userId = authenticatedUserId(context.http?.authInfo?.clientId);
        const result = await prisma.order.updateMany({
          where: {
            id: orderId,
            userId,
            status: { in: ['PLACED', 'ACCEPTED', 'PREPARING'] },
          },
          data: { status: 'CANCELLED', cancelledAt: new Date(), nextTransitionAt: null },
        });
        if (result.count !== 1) {
          const exists = await prisma.order.findFirst({ where: { id: orderId, userId }, select: { id: true } });
          if (!exists) {
            throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found');
          }
          throw new ApiError(409, 'ORDER_NOT_CANCELLABLE', 'Orders cannot be cancelled after dispatch');
        }
        const order = await prisma.order.findFirstOrThrow({
          where: { id: orderId, userId },
          select: { id: true, status: true, cancelledAt: true },
        });
        return toolResult({ ok: true, data: { order } });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}

export function createMcpEndpoint(prisma: PrismaClient, tokenSecret: string): Router {
  const router = express.Router();
  const allowedHosts = getMcpAllowedHosts();
  router.use(hostHeaderValidation(allowedHosts));
  router.use(originValidation(allowedHosts));
  const handler = createMcpHandler(() => createTwiggyMcpServer(prisma, tokenSecret));
  const nodeHandler = toNodeHandler(handler);

  router.all('/', async (request: Request, response: Response, next) => {
    try {
      const token = request.header('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32,})$/)?.[1];
      if (!token) {
        response.status(401).set('WWW-Authenticate', 'Bearer').json({
          error: { code: 'AUTH_REQUIRED', message: 'A valid bearer token is required' },
        });
        return;
      }
      const tokenHash = hashBearerToken(token, tokenSecret);
      const apiToken = await prisma.apiToken.findFirst({
        where: { tokenHash, revokedAt: null },
        select: { userId: true },
      });
      if (!apiToken) {
        response.status(401).set('WWW-Authenticate', 'Bearer').json({
          error: { code: 'AUTH_INVALID', message: 'The bearer token is invalid or revoked' },
        });
        return;
      }
      request.auth = {
        token,
        clientId: apiToken.userId,
        scopes: [],
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      };
      await nodeHandler(request, response, request.body);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function getMcpAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const configuredHosts = (env.MCP_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  if (configuredHosts.length > 0) {
    return configuredHosts;
  }
  return env.RAILWAY_PUBLIC_DOMAIN
    ? [env.RAILWAY_PUBLIC_DOMAIN]
    : ['localhost', '127.0.0.1', '[::1]'];
}

function authenticatedUserId(userId: string | undefined): string {
  if (!userId) {
    throw new ApiError(401, 'AUTH_REQUIRED', 'A valid bearer token is required');
  }
  return userId;
}
