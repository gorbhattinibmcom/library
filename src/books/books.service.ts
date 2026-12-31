import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { skipTake, toPage } from '../common/dto/pagination.dto';
import { badRequest, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { bookInclude, toBookView } from './book.view';
import { CreateBookDto, UpdateBookDto } from './dto/book-write.dto';
import { ListBooksQueryDto } from './dto/books.dto';

const MAX_SEARCH_TOKENS = 8;
const MAX_SEARCH_MATCHES = 1000;

/** Splits user text into safe lowercase word tokens; hyphens inside digit runs (ISBNs) are dropped first. */
export function tokenizeSearch(q: string): string[] {
  const cleaned = q.replace(/(?<=\d)-(?=\d)/g, '');
  return (cleaned.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_SEARCH_TOKENS);
}

@Injectable()
export class BooksService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListBooksQueryDto) {
    const where: Prisma.BookWhereInput = { deletedAt: null };

    if (query.q) {
      const ids = await this.searchIds(query.q);
      where.id = { in: ids };
    }
    if (query.categoryId) {
      where.categories = { some: { categoryId: query.categoryId, category: { deletedAt: null } } };
    }
    if (query.authorId) {
      where.authors = { some: { authorId: query.authorId, author: { deletedAt: null } } };
    }
    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      where.priceCents = { gte: query.minPrice, lte: query.maxPrice };
    }
    if (query.inStock) where.stock = { gt: 0 };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.book.count({ where }),
      this.prisma.book.findMany({
        where,
        include: bookInclude,
        orderBy: this.orderBy(query),
        ...skipTake(query),
      }),
    ]);
    return toPage(rows.map(toBookView), total, query.page, query.limit);
  }

  async get(id: string) {
    const book = await this.prisma.book.findFirst({
      where: { id, deletedAt: null },
      include: bookInclude,
    });
    if (!book) throw notFound('Book');
    return toBookView(book);
  }

  async create(dto: CreateBookDto) {
    const id = await this.prisma.$transaction(async (tx) => {
      await this.assertReferences(tx, dto);
      const book = await tx.book.create({
        data: {
          isbn: dto.isbn,
          title: dto.title,
          description: dto.description,
          priceCents: dto.priceCents,
          currency: dto.currency,
          coverUrl: dto.coverUrl,
          publishedAt: dto.publishedAt ? new Date(dto.publishedAt) : undefined,
          language: dto.language,
          pageCount: dto.pageCount,
          stock: dto.stock,
          publisherId: await this.publisherId(tx, dto.publisherName),
          authors: { create: (dto.authorIds ?? []).map((authorId) => ({ authorId })) },
          categories: { create: (dto.categoryIds ?? []).map((categoryId) => ({ categoryId })) },
        },
      });
      return book.id;
    });
    return this.get(id);
  }

  async update(id: string, dto: UpdateBookDto) {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.book.findFirst({ where: { id, deletedAt: null } });
      if (!existing) throw notFound('Book');
      await this.assertReferences(tx, dto);
      await tx.book.update({
        where: { id },
        data: {
          isbn: dto.isbn,
          title: dto.title,
          description: dto.description,
          priceCents: dto.priceCents,
          currency: dto.currency,
          coverUrl: dto.coverUrl,
          publishedAt: dto.publishedAt ? new Date(dto.publishedAt) : undefined,
          language: dto.language,
          pageCount: dto.pageCount,
          publisherId: await this.publisherId(tx, dto.publisherName),
        },
      });
      // Relations are replaced only when the client sends them.
      if (dto.authorIds) {
        await tx.bookAuthor.deleteMany({ where: { bookId: id } });
        await tx.bookAuthor.createMany({
          data: dto.authorIds.map((authorId) => ({ bookId: id, authorId })),
        });
      }
      if (dto.categoryIds) {
        await tx.bookCategory.deleteMany({ where: { bookId: id } });
        await tx.bookCategory.createMany({
          data: dto.categoryIds.map((categoryId) => ({ bookId: id, categoryId })),
        });
      }
    });
    return this.get(id);
  }

  /** Soft delete: the row stays for order history, but it disappears from the catalog. */
  async remove(id: string) {
    const { count } = await this.prisma.book.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) throw notFound('Book');
  }

  private async publisherId(tx: Prisma.TransactionClient, name?: string) {
    if (!name) return undefined;
    const publisher = await tx.publisher.upsert({ where: { name }, create: { name }, update: {} });
    return publisher.id;
  }

  /** Authors and categories must exist and not be soft-deleted. */
  private async assertReferences(
    tx: Prisma.TransactionClient,
    dto: { authorIds?: string[]; categoryIds?: string[] },
  ) {
    if (dto.authorIds) dto.authorIds = [...new Set(dto.authorIds)];
    if (dto.categoryIds) dto.categoryIds = [...new Set(dto.categoryIds)];
    const [authors, categories] = await Promise.all([
      tx.author.count({ where: { id: { in: dto.authorIds ?? [] }, deletedAt: null } }),
      tx.category.count({ where: { id: { in: dto.categoryIds ?? [] }, deletedAt: null } }),
    ]);
    if (authors !== (dto.authorIds?.length ?? 0) || categories !== (dto.categoryIds?.length ?? 0)) {
      throw badRequest('UNKNOWN_REFERENCE', 'One or more authors or categories do not exist');
    }
  }

  private orderBy(query: ListBooksQueryDto): Prisma.BookOrderByWithRelationInput[] {
    const dir = query.order;
    const primary: Prisma.BookOrderByWithRelationInput[] =
      query.sort === 'price'
        ? [{ priceCents: dir }]
        : query.sort === 'rating'
          ? [{ ratingAvg: dir }, { ratingCount: dir }]
          : [{ publishedAt: { sort: dir, nulls: 'last' } }];
    return [...primary, { id: 'asc' }]; // id keeps pagination stable across ties
  }

  /**
   * Every token must match title/ISBN or an author name (prefix match, GIN-indexed).
   * Values are bound as parameters; only fixed SQL fragments are concatenated.
   */
  private async searchIds(q: string): Promise<string[]> {
    const tokens = tokenizeSearch(q);
    if (tokens.length === 0) return [];
    const perToken = tokens.map((t) => {
      const tsq = `${t}:*`;
      return Prisma.sql`(
        to_tsvector('simple', b."title" || ' ' || b."isbn") @@ to_tsquery('simple', ${tsq})
        OR EXISTS (
          SELECT 1 FROM "BookAuthor" ba JOIN "Author" a ON a."id" = ba."authorId"
          WHERE ba."bookId" = b."id" AND a."deletedAt" IS NULL
            AND to_tsvector('simple', a."name") @@ to_tsquery('simple', ${tsq})
        )
      )`;
    });
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT b."id" FROM "Book" b
      WHERE b."deletedAt" IS NULL AND ${Prisma.join(perToken, ' AND ')}
      LIMIT ${MAX_SEARCH_MATCHES}`);
    return rows.map((r) => r.id);
  }
}
