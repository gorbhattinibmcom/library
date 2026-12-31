import { Prisma } from '@prisma/client';
import { calculateTotals, lineTotal, PricingConfig } from '../common/money/pricing';

export const cartInclude = {
  items: {
    orderBy: { createdAt: 'asc' },
    include: { book: true },
  },
} satisfies Prisma.CartInclude;

export type CartWithItems = Prisma.CartGetPayload<{ include: typeof cartInclude }>;

/**
 * Cart lines always show the book's current price (the cart stores no price), so what the
 * customer sees is what checkout will charge. `available` is false when the book was
 * removed or stock dropped below the requested quantity.
 */
export function toCartView(cart: CartWithItems | null, pricing: PricingConfig) {
  const items = (cart?.items ?? []).map((item) => ({
    bookId: item.bookId,
    title: item.book.title,
    isbn: item.book.isbn,
    coverUrl: item.book.coverUrl,
    unitPriceCents: item.book.priceCents,
    currency: item.book.currency,
    quantity: item.quantity,
    lineTotalCents: lineTotal(item.book.priceCents, item.quantity),
    stock: item.book.stock,
    available: item.book.deletedAt === null && item.book.stock >= item.quantity,
  }));
  const subtotal = items.reduce((sum, i) => sum + i.lineTotalCents, 0);
  return {
    items,
    itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
    currency: items[0]?.currency ?? null,
    ...calculateTotals(subtotal, pricing),
    checkoutReady: items.length > 0 && items.every((i) => i.available),
  };
}
