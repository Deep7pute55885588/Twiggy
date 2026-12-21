import {
  ConfirmationApprovalKind,
  OrderStatus,
  Prisma,
  type PrismaClient,
} from '@prisma/client';
import { newBearerToken, hashBearerToken } from './security.js';
import { isDishAllowed, isRestaurantOpenNow, type CommerceProfile } from './commerce.js';
import { ApiError } from '../api/errors.js';

const confirmationLifetimeMs = 5 * 60 * 1000;
const highValueThreshold = 2_000;

export function orderApprovalRequirements(
  total: number,
  budget: number | null,
): ConfirmationApprovalKind[] {
  const required: ConfirmationApprovalKind[] = [];
  if (total > highValueThreshold) {
    required.push(ConfirmationApprovalKind.HIGH_VALUE);
  }
  if (budget !== null && total > budget) {
    required.push(ConfirmationApprovalKind.OVER_BUDGET);
  }
  return required;
}

interface CartSnapshot {
  restaurantId: string;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
  }>;
}

export async function previewOrder(
  prisma: PrismaClient,
  userId: string,
  tokenSecret: string,
  now: Date = new Date(),
) {
  const confirmationId = newBearerToken();
  const tokenHash = hashBearerToken(confirmationId, tokenSecret);
  const preview = await prisma.$transaction(
    async (transaction) => {
      const context = await getOrderContext(transaction, userId, now);
      const requiredApprovals = orderApprovalRequirements(
        context.total,
        context.user.defaultBudget,
      );
      const confirmation = await transaction.confirmation.create({
        data: {
          userId,
          tokenHash,
          cartVersion: context.cart.version,
          profileVersion: context.user.profileVersion,
          cartSnapshot: context.snapshot,
          total: context.total,
          expiresAt: new Date(now.getTime() + confirmationLifetimeMs),
        },
        select: { expiresAt: true },
      });

      return {
        restaurant: { id: context.restaurant.id, name: context.restaurant.name },
        items: context.snapshot.items.map((item) => ({
          dishId: item.dishId,
          name: item.dishName,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          lineTotal: item.quantity * item.unitPrice,
        })),
        total: context.total,
        currency: 'INR',
        confirmationId,
        expiresAt: confirmation.expiresAt,
        requiresHighValueApproval: requiredApprovals.includes(ConfirmationApprovalKind.HIGH_VALUE),
        requiresBudgetApproval: requiredApprovals.includes(ConfirmationApprovalKind.OVER_BUDGET),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return preview;
}

export async function approveOrderRequirement(
  prisma: PrismaClient,
  userId: string,
  confirmationId: string,
  kind: ConfirmationApprovalKind,
  approved: boolean,
  tokenSecret: string,
  now: Date = new Date(),
) {
  if (!approved) {
    throw new ApiError(409, 'APPROVAL_DECLINED', 'The additional order approval was declined');
  }
  const confirmationTokenHash = hashBearerToken(confirmationId, tokenSecret);
  const approvalId = newBearerToken();
  const approvalTokenHash = hashBearerToken(approvalId, tokenSecret);

  await prisma.$transaction(
    async (transaction) => {
      const confirmation = await transaction.confirmation.findFirst({
        where: {
          tokenHash: confirmationTokenHash,
          userId,
          usedAt: null,
          expiresAt: { gt: now },
        },
      });
      if (!confirmation) {
        throw new ApiError(409, 'CONFIRMATION_INVALID', 'Order confirmation is invalid or expired');
      }

      const context = await getOrderContext(transaction, userId, now);
      assertConfirmationMatches(confirmation, context);
      if (!orderApprovalRequirements(context.total, context.user.defaultBudget).includes(kind)) {
        throw new ApiError(409, 'APPROVAL_NOT_REQUIRED', 'This additional approval is not required');
      }

      await transaction.confirmationApproval.upsert({
        where: {
          confirmationId_kind: { confirmationId: confirmation.id, kind },
        },
        create: {
          confirmationId: confirmation.id,
          kind,
          tokenHash: approvalTokenHash,
        },
        update: { tokenHash: approvalTokenHash, usedAt: null, createdAt: now },
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  return { approvalId, kind };
}

export async function placeOrder(
  prisma: PrismaClient,
  userId: string,
  tokenSecret: string,
  confirmationId: string,
  approvalIds: string[],
  now: Date = new Date(),
) {
  const confirmationTokenHash = hashBearerToken(confirmationId, tokenSecret);
  const approvalTokenHashes = approvalIds.map((approvalId) => hashBearerToken(approvalId, tokenSecret));

  return prisma.$transaction(
    async (transaction) => {
      const confirmation = await transaction.confirmation.findFirst({
        where: {
          tokenHash: confirmationTokenHash,
          userId,
          usedAt: null,
          expiresAt: { gt: now },
        },
        include: { approvals: true },
      });
      if (!confirmation) {
        throw new ApiError(409, 'CONFIRMATION_INVALID', 'Order confirmation is invalid or expired');
      }

      const context = await getOrderContext(transaction, userId, now);
      assertConfirmationMatches(confirmation, context);

      const requiredKinds = orderApprovalRequirements(context.total, context.user.defaultBudget);

      const matchedApprovals = confirmation.approvals.filter(
        (approval) => approvalTokenHashes.includes(approval.tokenHash),
      );
      if (
        approvalTokenHashes.length !== requiredKinds.length ||
        matchedApprovals.length !== requiredKinds.length ||
        matchedApprovals.some((approval) => approval.usedAt !== null) ||
        requiredKinds.some(
          (kind) => !matchedApprovals.some((approval) => approval.kind === kind),
        )
      ) {
        throw new ApiError(
          409,
          'ADDITIONAL_APPROVAL_REQUIRED',
          'A required additional order approval is missing or invalid',
        );
      }

      const consumedConfirmation = await transaction.confirmation.updateMany({
        where: {
          id: confirmation.id,
          userId,
          usedAt: null,
          expiresAt: { gt: now },
          cartVersion: context.cart.version,
          profileVersion: context.user.profileVersion,
        },
        data: { usedAt: now },
      });
      if (consumedConfirmation.count !== 1) {
        throw new ApiError(409, 'CONFIRMATION_INVALID', 'Order confirmation has already been consumed');
      }

      for (const approval of matchedApprovals) {
        const consumedApproval = await transaction.confirmationApproval.updateMany({
          where: { id: approval.id, confirmationId: confirmation.id, usedAt: null },
          data: { usedAt: now },
        });
        if (consumedApproval.count !== 1) {
          throw new ApiError(409, 'ADDITIONAL_APPROVAL_REQUIRED', 'An additional approval has already been consumed');
        }
      }

      const order = await transaction.order.create({
        data: {
          userId,
          restaurantId: context.restaurant.id,
          status: OrderStatus.PLACED,
          total: context.total,
          placedAt: now,
          nextTransitionAt: new Date(now.getTime() + 2 * 60 * 1000),
          items: {
            create: context.snapshot.items.map((item) => ({
              dishId: item.dishId,
              dishName: item.dishName,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
            })),
          },
        },
        select: { id: true, status: true, total: true, placedAt: true, nextTransitionAt: true },
      });

      await transaction.cartItem.deleteMany({ where: { cartId: context.cart.id } });
      await transaction.cart.update({
        where: { id: context.cart.id },
        data: { restaurantId: null, version: { increment: 1 } },
      });

      return { ...order, restaurant: { id: context.restaurant.id, name: context.restaurant.name } };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function getOrderContext(
  transaction: Prisma.TransactionClient,
  userId: string,
  now: Date,
) {
  const [user, cart] = await Promise.all([
    transaction.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        diet: true,
        allergens: true,
        city: true,
        latitude: true,
        longitude: true,
        profileVersion: true,
        defaultBudget: true,
      },
    }),
    transaction.cart.findUnique({
      where: { userId },
      include: {
        items: { include: { dish: true }, orderBy: { dishId: 'asc' } },
        restaurant: true,
      },
    }),
  ]);
  if (!user) {
    throw new ApiError(404, 'USER_NOT_FOUND', 'User profile was not found');
  }
  if (!cart) {
    throw new ApiError(404, 'CART_NOT_FOUND', 'Cart was not found');
  }
  if (cart.items.length === 0 || !cart.restaurant) {
    throw new ApiError(409, 'CART_EMPTY', 'Add items to the cart before previewing an order');
  }
  const profile: CommerceProfile = user;
  if (cart.restaurant.city !== user.city || !isRestaurantOpenNow(cart.restaurant, now)) {
    throw new ApiError(409, 'RESTAURANT_CLOSED', 'The restaurant is not currently accepting orders');
  }

  const items = cart.items.map(({ dish, quantity }) => {
    if (
      dish.restaurantId !== cart.restaurantId ||
      quantity < 1 ||
      quantity > 20 ||
      !isDishAllowed(dish, profile)
    ) {
      throw new ApiError(403, 'CART_ITEM_NOT_ALLOWED', 'A cart item conflicts with the profile or restaurant');
    }
    return {
      dishId: dish.id,
      dishName: dish.name,
      quantity,
      unitPrice: dish.price,
    };
  });
  const total = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new ApiError(409, 'INVALID_ORDER_TOTAL', 'The order total is invalid');
  }

  return {
    user,
    cart,
    restaurant: cart.restaurant,
    total,
    snapshot: { restaurantId: cart.restaurant.id, items } satisfies CartSnapshot,
  };
}

function assertConfirmationMatches(
  confirmation: { cartVersion: number; profileVersion: number; total: number; cartSnapshot: Prisma.JsonValue },
  context: Awaited<ReturnType<typeof getOrderContext>>,
): void {
  if (
    confirmation.cartVersion !== context.cart.version ||
    confirmation.profileVersion !== context.user.profileVersion ||
    confirmation.total !== context.total ||
    stableJson(confirmation.cartSnapshot) !== stableJson(context.snapshot)
  ) {
    throw new ApiError(409, 'CART_CHANGED', 'The cart or profile changed after the order preview');
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('Order snapshot contains a non-JSON value');
  }
  return serialized;
}
