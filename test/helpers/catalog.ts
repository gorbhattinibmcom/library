import { Book } from '@prisma/client';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { slugify } from '../../src/common/util/slug';

let isbnCounter = 0;
/** Unique 13-digit string (checksum is not enforced by the database). */
const nextIsbn = () => String(9780000000000 + ++isbnCounter);

export interface MakeBook {
  title: string;
  authors?: string[];
  categories?: string[];
  priceCents?: number;
  stock?: number;
  publishedAt?: string;
  isbn?: string;
  description?: string;
  ratingAvg?: number;
  ratingCount?: number;
  deleted?: boolean;
}

/** Creates a book (and its authors/categories if missing) directly in the database. */
export async function makeBook(prisma: PrismaService, b: MakeBook): Promise<Book> {
  const authorIds: string[] = [];
  for (const name of b.authors ?? ['Anon Author']) {
    const existing = await prisma.author.findFirst({ where: { name } });
    authorIds.push((existing ?? (await prisma.author.create({ data: { name } }))).id);
  }
  const categoryIds: string[] = [];
  for (const name of b.categories ?? []) {
    const slug = slugify(name);
    const c = await prisma.category.upsert({ where: { slug }, update: {}, create: { name, slug } });
    categoryIds.push(c.id);
  }
  return prisma.book.create({
    data: {
      isbn: b.isbn ?? nextIsbn(),
      title: b.title,
      description: b.description,
      priceCents: b.priceCents ?? 1500,
      stock: b.stock ?? 10,
      publishedAt: b.publishedAt ? new Date(b.publishedAt) : undefined,
      ratingAvg: b.ratingAvg ?? 0,
      ratingCount: b.ratingCount ?? 0,
      deletedAt: b.deleted ? new Date() : undefined,
      authors: { create: authorIds.map((authorId, position) => ({ authorId, position })) },
      categories: { create: categoryIds.map((categoryId) => ({ categoryId })) },
    },
  });
}
