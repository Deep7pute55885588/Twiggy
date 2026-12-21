import {
  ConfirmationApprovalKind,
  OrderStatus,
  Prisma,
  type PrismaClient,
} from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import {
  getRestaurantMenu,
  isDishAllowed,
  searchRestaurants,
  type RestaurantSearchFilters,
} from '../domain/commerce.js';
import { ApiError } from './errors.js';
import { requireAuth } from './auth.js';
import {
  approveOrderRequirement,
  placeOrder,
  previewOrder,
} from '../domain/ordering.js';

const restaurantSearchSchema = z.object({
  cuisine: z.string().trim().min(1).max(64).optional(),
  vegetarianOnly: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  maxPrice: z.coerce.number().int().min(1).max(100_000).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxEtaMinutes: z.coerce.number().int().min(1).max(24 * 60).optional(),
});

const addCartItemSchema = z.object({
  dishId: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(20),
});

const updateCartItemSchema = z.object({
  quantity: z.number().int().min(1).max(20),
});

const approvalKinds = [
  ConfirmationApprovalKind.HIGH_VALUE,
  ConfirmationApprovalKind.OVER_BUDGET,
] as const;

const orderPreviewSchema = z.object({}).strict();

const orderApprovalSchema = z.object({
  confirmationId: z.string().min(32).max(256),
  kind: z.enum(approvalKinds),
  approved: z.boolean(),
});

const placeOrderSchema = z.object({
  confirmationId: z.string().min(32).max(256),
  approvalIds: z.array(z.string().min(32).max(256)).max(2).default([]),
});

export function createCommerceRouter(prisma: PrismaClient, tokenSecret: string): Router {
  const router = Router();
  const auth = requireAuth(prisma, tokenSecret);

  router.get('/restaurants', auth, async (request, response) => {
    const parsed = restaurantSearchSchema.safeParse(request.query);
    if (!parsed.success) {
      throw new ApiError(400, 'INVALID_SEARCH', 'Restaurant search filters are invalid');
    }
    const filters: RestaurantSearchFilters = {
      ...(parsed.data.cuisine === undefined ? {} : { cuisine: parsed.data.cuisine }),
      ...(parsed.data.vegetarianOnly === undefined ? {} : { vegetarianOnly: parsed.data.vegetarianOnly }),
      ...(parsed.data.maxPrice === undefined ? {} : { maxPrice: parsed.data.maxPrice }),
      ...(parsed.data.minRating === undefined ? {} : { minRating: parsed.data.minRating }),
      ...(parsed.data.maxEtaMinutes === undefined ? {} : { maxEtaMinutes: parsed.data.maxEtaMinutes }),
    };
    response.json(await searchRestaurants(prisma, request.userAuth!.userId, filters));
  });

  router.get('/restaurants/:restaurantId/menu', auth, async (request, response) => {
    response.json(
      await getRestaurantMenu(prisma, request.userAuth!.userId, routeParam(request.params.restaurantId)),
    );
  });

  router.get('/cart', auth, async (request, response) => {
    response.json(await readCart(prisma, request.userAuth!.userId));
  });

  router.post('/cart/items', auth, async (request, response) => {
    const parsed = addCartItemSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ApiError(400, 'INVALID_CART_ITEM', 'Cart item details are invalid');
    }
    response.status(200).json(
      await addCartItem(prisma, request.userAuth!.userId, parsed.data.dishId, parsed.data.quantity),
    );
  });

  router.patch('/cart/items/:dishId', auth, async (request, response) => {
    const parsed = updateCartItemSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ApiError(400, 'INVALID_CART_ITEM', 'Cart item details are invalid');
    }
    response.json(
      await updateCartItem(
        prisma,
        request.userAuth!.userId,
        routeParam(request.params.dishId),
        parsed.data.quantity,
      ),
    );
  });

  router.delete('/cart/items/:dishId', auth, async (request, response) => {
    response.json(await removeCartItem(prisma, request.userAuth!.userId, routeParam(request.params.dishId)));
  });

  router.delete('/cart', auth, async (request, response) => {
    response.json(await clearCart(prisma, request.userAuth!.userId));
  });

  router.post('/orders/preview', auth, async (request, response) => {
    if (!orderPreviewSchema.safeParse(request.body ?? {}).success) {
      throw new ApiError(400, 'INVALID_ORDER_PREVIEW', 'Order preview request must be an empty object');
    }
    response.json(await previewOrder(prisma, request.userAuth!.userId, tokenSecret));
  });

  router.post('/orders/approval', auth, async (request, response) => {
    const parsed = orderApprovalSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ApiError(400, 'INVALID_ORDER_APPROVAL', 'Order approval details are invalid');
    }
    response.json(
      await approveOrderRequirement(
        prisma,
        request.userAuth!.userId,
        parsed.data.confirmationId,
        parsed.data.kind,
        parsed.data.approved,
        tokenSecret,
      ),
    );
  });

  router.post('/orders', auth, async (request, response) => {
    const parsed = placeOrderSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ApiError(400, 'INVALID_ORDER', 'Order confirmation details are invalid');
    }
    const order = await placeOrder(
      prisma,
      request.userAuth!.userId,
      tokenSecret,
      parsed.data.confirmationId,
      parsed.data.approvalIds,
    );
    response.status(201).json(order);
  });

  router.get('/orders/:orderId', auth, async (request, response) => {
    const order = await prisma.order.findFirst({
      where: { id: routeParam(request.params.orderId), userId: request.userAuth!.userId },
      include: { restaurant: { select: { id: true, name: true } }, items: true },
    });
    if (!order) {
      throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found');
    }
    response.json(order);
  });

  router.post('/orders/:orderId/cancel', auth, async (request, response) => {
    const orderId = routeParam(request.params.orderId);
    const userId = request.userAuth!.userId;
    const cancellableStatuses: OrderStatus[] = [
      OrderStatus.PLACED,
      OrderStatus.ACCEPTED,
      OrderStatus.PREPARING,
    ];
    const updated = await prisma.order.updateMany({
      where: { id: orderId, userId, status: { in: cancellableStatuses } },
      data: { status: OrderStatus.CANCELLED, cancelledAt: new Date(), nextTransitionAt: null },
    });
    if (updated.count === 0) {
      const order = await prisma.order.findFirst({ where: { id: orderId, userId }, select: { id: true } });
      if (!order) {
        throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found');
      }
      throw new ApiError(409, 'ORDER_NOT_CANCELLABLE', 'Orders cannot be cancelled after dispatch');
    }

    response.json(
      await prisma.order.findFirstOrThrow({
        where: { id: orderId, userId },
        select: { id: true, status: true, cancelledAt: true },
      }),
    );
  });

  return router;
}

export async function readCart(prisma: PrismaClient, userId: string) {
  const cart = await prisma.cart.findUnique({
    where: { userId },
    include: {
      restaurant: { select: { id: true, name: true } },
      items: {
        include: {
          dish: { select: { id: true, name: true, vegType: true, jainFriendly: true, allergens: true, price: true } },
        },
      },
    },
  });
  if (!cart) {
    throw new ApiError(404, 'CART_NOT_FOUND', 'Cart was not found');
  }
  const items = cart.items.map(({ dish, ...item }) => ({
    ...item,
    dish,
    lineTotal: dish.price * item.quantity,
  }));
  return {
    id: cart.id,
    version: cart.version,
    restaurant: cart.restaurant,
    items,
    total: items.reduce((total, item) => total + item.lineTotal, 0),
  };
}

export async function addCartItem(
  prisma: PrismaClient,
  userId: string,
  dishId: string,
  quantity: number,
) {
  await prisma.$transaction(
    async (transaction) => {
      const [cart, profile, dish] = await Promise.all([
        transaction.cart.findUnique({ where: { userId }, include: { items: true } }),
        transaction.user.findUnique({
          where: { id: userId },
          select: { diet: true, allergens: true, city: true, latitude: true, longitude: true },
        }),
        transaction.dish.findUnique({ where: { id: dishId } }),
      ]);
      if (!cart) {
        throw new ApiError(404, 'CART_NOT_FOUND', 'Cart was not found');
      }
      if (!profile) {
        throw new ApiError(404, 'USER_NOT_FOUND', 'User profile was not found');
      }
      if (!dish) {
        throw new ApiError(404, 'DISH_NOT_FOUND', 'Dish was not found');
      }
      if (!isDishAllowed(dish, profile)) {
        throw new ApiError(403, 'DISH_NOT_ALLOWED', 'Dish conflicts with the dietary profile or allergens');
      }
      const restaurant = await transaction.restaurant.findUnique({
        where: { id: dish.restaurantId },
        select: { city: true },
      });
      if (!restaurant || restaurant.city !== profile.city) {
        throw new ApiError(400, 'RESTAURANT_UNAVAILABLE', 'Dish is not available in the profile city');
      }
      if (cart.items.length > 0 && cart.restaurantId !== dish.restaurantId) {
        throw new ApiError(409, 'CART_RESTAURANT_MISMATCH', 'A cart can contain dishes from one restaurant');
      }
      const existingItem = cart.items.find((item) => item.dishId === dishId);
      if ((existingItem?.quantity ?? 0) + quantity > 20) {
        throw new ApiError(400, 'QUANTITY_LIMIT', 'Cart quantity cannot exceed 20 per dish');
      }
      await transaction.cartItem.upsert({
        where: { cartId_dishId: { cartId: cart.id, dishId } },
        create: { cartId: cart.id, dishId, quantity },
        update: { quantity: { increment: quantity } },
      });
      await transaction.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId, version: { increment: 1 } },
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return readCart(prisma, userId);
}

async function updateCartItem(
  prisma: PrismaClient,
  userId: string,
  dishId: string,
  quantity: number,
) {
  await prisma.$transaction(
    async (transaction) => {
      const cart = await transaction.cart.findUnique({
        where: { userId },
        include: { items: { where: { dishId } } },
      });
      if (!cart) {
        throw new ApiError(404, 'CART_NOT_FOUND', 'Cart was not found');
      }
      if (cart.items.length === 0) {
        throw new ApiError(404, 'CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      await transaction.cartItem.update({
        where: { cartId_dishId: { cartId: cart.id, dishId } },
        data: { quantity },
      });
      await transaction.cart.update({
        where: { id: cart.id },
        data: { version: { increment: 1 } },
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return readCart(prisma, userId);
}

async function removeCartItem(prisma: PrismaClient, userId: string, dishId: string) {
  await prisma.$transaction(
    async (transaction) => {
      const cart = await transaction.cart.findUnique({
        where: { userId },
        include: { items: true },
      });
      if (!cart) {
        throw new ApiError(404, 'CART_NOT_FOUND', 'Cart was not found');
      }
      if (!cart.items.some((item) => item.dishId === dishId)) {
        throw new ApiError(404, 'CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      await transaction.cartItem.delete({ where: { cartId_dishId: { cartId: cart.id, dishId } } });
      const hasRemainingItems = cart.items.length > 1;
      await transaction.cart.update({
        where: { id: cart.id },
        data: {
          restaurantId: hasRemainingItems ? cart.restaurantId : null,
          version: { increment: 1 },
        },
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return readCart(prisma, userId);
}

async function clearCart(prisma: PrismaClient, userId: string) {
  const cart = await prisma.cart.findUnique({ where: { userId } });
  if (!cart) {
    throw new ApiError(404, 'CART_NOT_FOUND', 'Cart was not found');
  }
  await prisma.$transaction(async (transaction) => {
    await transaction.cartItem.deleteMany({ where: { cartId: cart.id } });
    await transaction.cart.update({
      where: { id: cart.id },
      data: { restaurantId: null, version: { increment: 1 } },
    });
  });
  return readCart(prisma, userId);
}

function routeParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiError(400, 'INVALID_PATH', 'A required path parameter is invalid');
  }
  return value;
}
