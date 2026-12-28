import { Prisma } from '@prisma/client';

export const BOOK_INCLUDE = {
  publisher: { select: { id: true, name: true } },
  authors: {
    where: { author: { deletedAt: null } },
    orderBy: { position: 'asc' },
    select: { author: { select: { id: true, name: true } } },
  },
  categories: {
    where: { category: { deletedAt: null } },
    select: { category: { select: { id: true, name: true, slug: true } } },
  },
} satisfies Prisma.BookInclude;

type BookWithRelations = Prisma.BookGetPayload<{ include: typeof BOOK_INCLUDE }>;

/** Public representation of a book. */
export function toBookView(b: BookWithRelations) {
  return {
    id: b.id,
    isbn: b.isbn,
    title: b.title,
    description: b.description,
    priceCents: b.priceCents,
    currency: b.currency,
    coverUrl: b.coverUrl,
    publishedAt: b.publishedAt,
    language: b.language,
    pageCount: b.pageCount,
    stock: b.stock,
    inStock: b.stock > 0,
    ratingAvg: b.ratingAvg,
    ratingCount: b.ratingCount,
    publisher: b.publisher,
    authors: b.authors.map((a) => a.author),
    categories: b.categories.map((c) => c.category),
  };
}

export type BookView = ReturnType<typeof toBookView>;
