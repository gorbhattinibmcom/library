import { Prisma } from '@prisma/client';
import { lineTotal } from '../common/money/pricing';

export const orderInclude = {
  items: { orderBy: { titleSnapshot: 'asc' } },
  payments: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;

export type OrderWithRelations = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

export function toOrderView(order: OrderWithRelations) {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    taxCents: order.taxCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    shippingAddress: order.shippingAddress,
    items: order.items.map((i) => ({
      bookId: i.bookId,
      title: i.titleSnapshot,
      isbn: i.isbnSnapshot,
      unitPriceCents: i.unitPriceCents,
      quantity: i.quantity,
      lineTotalCents: lineTotal(i.unitPriceCents, i.quantity),
    })),
    payments: order.payments.map((p) => ({
      id: p.id,
      status: p.status,
      amountCents: p.amountCents,
      currency: p.currency,
      createdAt: p.createdAt,
    })),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
