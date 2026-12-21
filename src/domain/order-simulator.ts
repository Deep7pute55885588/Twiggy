import { OrderStatus, type PrismaClient } from '@prisma/client';

const transitions: Partial<Record<OrderStatus, { next: OrderStatus; delayMs: number }>> = {
  [OrderStatus.PLACED]: { next: OrderStatus.ACCEPTED, delayMs: 2 * 60 * 1000 },
  [OrderStatus.ACCEPTED]: { next: OrderStatus.PREPARING, delayMs: 3 * 60 * 1000 },
  [OrderStatus.PREPARING]: { next: OrderStatus.OUT_FOR_DELIVERY, delayMs: 15 * 60 * 1000 },
  [OrderStatus.OUT_FOR_DELIVERY]: { next: OrderStatus.DELIVERED, delayMs: 30 * 60 * 1000 },
};

export function nextOrderTransition(status: OrderStatus): { next: OrderStatus; delayMs: number } | null {
  return transitions[status] ?? null;
}

export async function advanceDueOrders(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  let transitioned = 0;
  while (true) {
    const dueOrders = await prisma.order.findMany({
      where: {
        status: { in: Object.keys(transitions) as OrderStatus[] },
        nextTransitionAt: { lte: now },
      },
      select: { id: true, status: true, nextTransitionAt: true },
      orderBy: { nextTransitionAt: 'asc' },
      take: 100,
    });
    if (dueOrders.length === 0) {
      return transitioned;
    }

    for (const order of dueOrders) {
      const transition = nextOrderTransition(order.status);
      if (!transition || !order.nextTransitionAt) {
        continue;
      }

      const isDelivered = transition.next === OrderStatus.DELIVERED;
      const result = await prisma.order.updateMany({
        where: {
          id: order.id,
          status: order.status,
          nextTransitionAt: { lte: now },
        },
        data: {
          status: transition.next,
          nextTransitionAt: isDelivered
            ? null
            : new Date(order.nextTransitionAt.getTime() + transition.delayMs),
        },
      });
      transitioned += result.count;
    }
  }
}

export function startOrderSimulator(prisma: PrismaClient, intervalMs = 15_000): NodeJS.Timeout {
  const run = (): void => {
    void advanceDueOrders(prisma).catch((error: unknown) => {
      console.error('Order status simulator failed', error);
    });
  };
  run();
  return setInterval(run, intervalMs);
}
