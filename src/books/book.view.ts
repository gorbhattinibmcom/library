import { Prisma } from '@prisma/client';

/** Relations loaded for every book response; soft-deleted authors/categories are hidden. */
export const bookInclude = {
  publisher: { select: { id: true, name: true } },
  authors: {
    where: { author: { deletedAt: null } },
    select: { author: { select: { id: true, name: true } } },
  },
  categories: {
    where: { category: { deletedAt: null } },
    select: { category: { select: { id: true, name: true, slug: true } } },
  },
} satisfies Prisma.BookInclude;

export type BookWithRelations = Prisma.BookGetPayload<{ include: typeof bookInclude }>;

export function toBookView(book: BookWithRelations) {
  return {
    id: book.id,
    isbn: book.isbn,
    title: book.title,
    description: book.description,
    priceCents: book.priceCents,
    currency: book.currency,
    coverUrl: book.coverUrl,
    publishedAt: book.publishedAt,
    language: book.language,
    pageCount: book.pageCount,
    stock: book.stock,
    inStock: book.stock > 0,
    ratingAvg: Number(book.ratingAvg),
    ratingCount: book.ratingCount,
    publisher: book.publisher,
    authors: book.authors.map((a) => a.author),
    categories: book.categories.map((c) => c.category),
  };
}
