import { Prisma } from '@prisma/client';

export const ORDER_INCLUDE = {
  items: { orderBy: { titleSnapshot: 'asc' } },
  payments: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;

type OrderWithRelations = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

export function toOrderView(o: OrderWithRelations) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    userId: o.userId,
    status: o.status,
    currency: o.currency,
    subtotalCents: o.subtotalCents,
    taxCents: o.taxCents,
    shippingCents: o.shippingCents,
    totalCents: o.totalCents,
    shippingAddress: o.shippingAddress,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    items: o.items.map((i) => ({
      bookId: i.bookId,
      title: i.titleSnapshot,
      isbn: i.isbnSnapshot,
      unitPriceCents: i.unitPriceCents,
      quantity: i.quantity,
      lineTotalCents: i.unitPriceCents * i.quantity,
    })),
    payments: o.payments.map((p) => ({
      id: p.id,
      status: p.status,
      amountCents: p.amountCents,
      currency: p.currency,
      failureReason: p.failureReason,
      createdAt: p.createdAt,
    })),
  };
}

export type OrderView = ReturnType<typeof toOrderView>;

export function toOrderSummary(
  o: Prisma.OrderGetPayload<{ include: { _count: { select: { items: true } } } }>,
) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    userId: o.userId,
    status: o.status,
    currency: o.currency,
    totalCents: o.totalCents,
    itemLines: o._count.items,
    createdAt: o.createdAt,
  };
}
