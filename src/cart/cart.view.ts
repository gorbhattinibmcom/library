import { Prisma } from '@prisma/client';

export const CART_INCLUDE = {
  items: {
    orderBy: { id: 'asc' },
    include: {
      book: {
        select: {
          id: true,
          title: true,
          isbn: true,
          coverUrl: true,
          priceCents: true,
          currency: true,
          stock: true,
          deletedAt: true,
        },
      },
    },
  },
} satisfies Prisma.CartInclude;

type CartWithItems = Prisma.CartGetPayload<{ include: typeof CART_INCLUDE }>;

export type CartIssue = 'UNAVAILABLE' | 'INSUFFICIENT_STOCK';

/**
 * Cart as shown to the customer. Prices are always the *current* book prices; lines that can no
 * longer be fulfilled are flagged (checkout rejects them).
 */
export function toCartView(cart: CartWithItems | null) {
  const items = (cart?.items ?? []).map((i) => {
    const issue: CartIssue | null = i.book.deletedAt
      ? 'UNAVAILABLE'
      : i.quantity > i.book.stock
        ? 'INSUFFICIENT_STOCK'
        : null;
    return {
      bookId: i.book.id,
      title: i.book.title,
      isbn: i.book.isbn,
      coverUrl: i.book.coverUrl,
      quantity: i.quantity,
      unitPriceCents: i.book.priceCents,
      lineTotalCents: i.book.priceCents * i.quantity,
      currency: i.book.currency,
      available: i.book.deletedAt ? 0 : i.book.stock,
      issue,
    };
  });
  return {
    items,
    itemCount: items.reduce((n, i) => n + i.quantity, 0),
    subtotalCents: items.reduce((n, i) => n + i.lineTotalCents, 0),
    currency: items[0]?.currency ?? null,
    hasIssues: items.some((i) => i.issue !== null),
  };
}

export type CartView = ReturnType<typeof toCartView>;
