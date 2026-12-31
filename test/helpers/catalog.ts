import { randomInt, randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { isbn13CheckDigit } from '../../src/common/util/isbn';

export const uniqueIsbn = () => {
  const first12 = `979${String(randomInt(0, 1e9)).padStart(9, '0')}`;
  return `${first12}${isbn13CheckDigit(first12)}`;
};

/** Random letters-only token that is safe to use as a unique search term. */
export const uniqueWord = (prefix = 'zq') =>
  prefix +
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 10)
    .padEnd(10, 'x');

export interface BookSeed {
  title?: string;
  priceCents?: number;
  stock?: number;
  currency?: string;
  publishedAt?: Date;
  ratingAvg?: number;
  ratingCount?: number;
  authorIds?: string[];
  categoryIds?: string[];
  deletedAt?: Date | null;
}

export async function createBook(app: INestApplication, seed: BookSeed = {}) {
  const prisma = app.get(PrismaService);
  return prisma.book.create({
    data: {
      isbn: uniqueIsbn(),
      title: seed.title ?? `Test Book ${uniqueWord()}`,
      description: 'A test book',
      priceCents: seed.priceCents ?? 1500,
      currency: seed.currency ?? 'USD',
      stock: seed.stock ?? 10,
      publishedAt: seed.publishedAt,
      ratingAvg: seed.ratingAvg ?? 0,
      ratingCount: seed.ratingCount ?? 0,
      deletedAt: seed.deletedAt ?? null,
      authors: { create: (seed.authorIds ?? []).map((authorId) => ({ authorId })) },
      categories: { create: (seed.categoryIds ?? []).map((categoryId) => ({ categoryId })) },
    },
  });
}

export function createAuthor(app: INestApplication, name = `Author ${uniqueWord()}`) {
  return app.get(PrismaService).author.create({ data: { name } });
}

export function createCategory(app: INestApplication, name = `Cat ${uniqueWord()}`) {
  return app.get(PrismaService).category.create({
    data: { name, slug: `${uniqueWord('slug')}` },
  });
}
