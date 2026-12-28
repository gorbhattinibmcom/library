import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, StockReason } from '@prisma/client';
import { Page, toPage } from '../common/dto/pagination.dto';
import { badRequest, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { BOOK_INCLUDE, BookView, toBookView } from './book.view';
import {
  AdjustStockDto,
  BookSort,
  CreateBookDto,
  ListBooksQueryDto,
  UpdateBookDto,
} from './dto/books.dto';

/** Upper bound on candidate rows pulled from the full-text query before filtering/paging. */
const SEARCH_CANDIDATE_LIMIT = 1000;

@Injectable()
export class BooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly config: ConfigService,
  ) {}

  // ---------- public read ----------

  async list(query: ListBooksQueryDto): Promise<Page<BookView>> {
    const where = this.buildWhere(query);
    const { page, limit } = query;

    if (!query.q) {
      const [total, rows] = await this.prisma.$transaction([
        this.prisma.book.count({ where }),
        this.prisma.book.findMany({
          where,
          orderBy: this.buildOrderBy(query),
          skip: query.skip,
          take: limit,
          include: BOOK_INCLUDE,
        }),
      ]);
      return toPage(rows.map(toBookView), total, page, limit);
    }

    // Search: rank candidates with SQL, apply the structured filters with Prisma, then page.
    const ranked = await this.searchCandidates(query.q);
    if (ranked.length === 0) return toPage([], 0, page, limit);
    const score = new Map(ranked.map((r) => [r.id, r.score]));

    const matches = await this.prisma.book.findMany({
      where: { AND: [where, { id: { in: ranked.map((r) => r.id) } }] },
      select: { id: true },
      orderBy: query.sort ? this.buildOrderBy(query) : undefined,
    });
    const ids = matches.map((m) => m.id);
    if (!query.sort) {
      ids.sort((a, b) => score.get(b)! - score.get(a)! || a.localeCompare(b));
    }
    const pageIds = ids.slice(query.skip, query.skip + limit);
    const rows = await this.prisma.book.findMany({
      where: { id: { in: pageIds } },
      include: BOOK_INCLUDE,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const data = pageIds.map((id) => toBookView(byId.get(id)!));
    return toPage(data, ids.length, page, limit);
  }

  async get(id: string): Promise<BookView> {
    const book = await this.prisma.book.findFirst({
      where: { id, deletedAt: null },
      include: BOOK_INCLUDE,
    });
    if (!book) throw notFound('Book');
    return toBookView(book);
  }

  // ---------- admin write ----------

  async create(dto: CreateBookDto): Promise<BookView> {
    await this.assertRefs(dto.publisherId, dto.authorIds, dto.categoryIds);
    const id = await this.prisma.$transaction(async (tx) => {
      const book = await tx.book.create({
        data: {
          isbn: dto.isbn,
          title: dto.title,
          description: dto.description,
          priceCents: dto.priceCents,
          currency: dto.currency ?? this.config.get<string>('STORE_CURRENCY', 'USD'),
          coverUrl: dto.coverUrl,
          publishedAt: dto.publishedAt ? new Date(dto.publishedAt) : undefined,
          language: dto.language,
          pageCount: dto.pageCount,
          stock: 0,
          publisherId: dto.publisherId,
          authors: { create: dto.authorIds.map((authorId, position) => ({ authorId, position })) },
          categories: { create: (dto.categoryIds ?? []).map((categoryId) => ({ categoryId })) },
        },
      });
      if (dto.stock) await this.inventory.adjust(tx, book.id, dto.stock, StockReason.ADMIN_ADJUST);
      return book.id;
    });
    return this.get(id);
  }

  async update(id: string, dto: UpdateBookDto): Promise<BookView> {
    await this.getEntity(id);
    await this.assertRefs(dto.publisherId, dto.authorIds, dto.categoryIds);
    const { authorIds, categoryIds, publishedAt, ...scalars } = dto;
    await this.prisma.$transaction(async (tx) => {
      if (authorIds) {
        await tx.bookAuthor.deleteMany({ where: { bookId: id } });
        await tx.bookAuthor.createMany({
          data: authorIds.map((authorId, position) => ({ bookId: id, authorId, position })),
        });
      }
      if (categoryIds) {
        await tx.bookCategory.deleteMany({ where: { bookId: id } });
        await tx.bookCategory.createMany({
          data: categoryIds.map((categoryId) => ({ bookId: id, categoryId })),
        });
      }
      await tx.book.update({
        where: { id },
        data: {
          ...scalars,
          ...(publishedAt !== undefined && { publishedAt: new Date(publishedAt) }),
        },
      });
    });
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.getEntity(id);
    await this.prisma.book.update({ where: { id }, data: { deletedAt: new Date() } });
  }

  async adjustStock(id: string, dto: AdjustStockDto): Promise<{ id: string; stock: number }> {
    await this.getEntity(id);
    const stock = await this.prisma.$transaction((tx) =>
      this.inventory.adjust(tx, id, dto.delta, StockReason.ADMIN_ADJUST),
    );
    return { id, stock };
  }

  // ---------- internals ----------

  private async getEntity(id: string) {
    const book = await this.prisma.book.findFirst({ where: { id, deletedAt: null } });
    if (!book) throw notFound('Book');
    return book;
  }

  private async assertRefs(publisherId?: string, authorIds?: string[], categoryIds?: string[]) {
    const missing: Record<string, string[]> = {};
    if (publisherId) {
      const n = await this.prisma.publisher.count({ where: { id: publisherId, deletedAt: null } });
      if (n === 0) missing.publisherId = [publisherId];
    }
    if (authorIds?.length) {
      const found = await this.prisma.author.findMany({
        where: { id: { in: authorIds }, deletedAt: null },
        select: { id: true },
      });
      const ok = new Set(found.map((a) => a.id));
      const bad = authorIds.filter((a) => !ok.has(a));
      if (bad.length) missing.authorIds = bad;
    }
    if (categoryIds?.length) {
      const found = await this.prisma.category.findMany({
        where: { id: { in: categoryIds }, deletedAt: null },
        select: { id: true },
      });
      const ok = new Set(found.map((c) => c.id));
      const bad = categoryIds.filter((c) => !ok.has(c));
      if (bad.length) missing.categoryIds = bad;
    }
    if (Object.keys(missing).length) {
      throw badRequest('INVALID_REFERENCE', 'Referenced records do not exist', missing);
    }
  }

  private buildWhere(q: ListBooksQueryDto): Prisma.BookWhereInput {
    const and: Prisma.BookWhereInput[] = [{ deletedAt: null }];
    if (q.categoryId) and.push({ categories: { some: { categoryId: q.categoryId } } });
    if (q.categorySlug) {
      and.push({ categories: { some: { category: { slug: q.categorySlug, deletedAt: null } } } });
    }
    if (q.authorId) and.push({ authors: { some: { authorId: q.authorId } } });
    if (q.minPrice !== undefined || q.maxPrice !== undefined) {
      and.push({ priceCents: { gte: q.minPrice, lte: q.maxPrice } });
    }
    if (q.inStock === true) and.push({ stock: { gt: 0 } });
    if (q.inStock === false) and.push({ stock: 0 });
    return { AND: and };
  }

  private buildOrderBy(q: ListBooksQueryDto): Prisma.BookOrderByWithRelationInput[] {
    const order = q.order;
    switch (q.sort) {
      case BookSort.PRICE:
        return [{ priceCents: order }, { id: 'asc' }];
      case BookSort.RATING:
        return [{ ratingAvg: order }, { ratingCount: order }, { id: 'asc' }];
      case BookSort.PUBLISHED_AT:
        return [{ publishedAt: { sort: order, nulls: 'last' } }, { id: 'asc' }];
      default:
        return [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }];
    }
  }

  /**
   * Candidate ids ranked by relevance. Matches on: full-text (title/description), substring or
   * fuzzy (trigram) title, exact ISBN, and author name. Everything user-supplied is a bound parameter.
   */
  private async searchCandidates(q: string): Promise<{ id: string; score: number }[]> {
    const like = q.replace(/[\\%_]/g, '\\$&');
    const isbn = q.replace(/[-\s]/g, '').toUpperCase();
    return this.prisma.$queryRaw<{ id: string; score: number }[]>(Prisma.sql`
      WITH query AS (SELECT websearch_to_tsquery('english', ${q}::text) AS tsq),
      matches AS (
        SELECT b."id" FROM "books" b, query
        WHERE b."deletedAt" IS NULL AND (
          b."searchVector" @@ query.tsq
          OR b."title" ILIKE '%' || ${like}::text || '%'
          OR ${q}::text <% b."title"
          OR b."isbn" = ${isbn}::text
        )
        UNION
        SELECT ba."bookId" FROM "authors" a
        JOIN "book_authors" ba ON ba."authorId" = a."id"
        JOIN "books" b ON b."id" = ba."bookId"
        WHERE a."deletedAt" IS NULL AND b."deletedAt" IS NULL
          AND a."name" ILIKE '%' || ${like}::text || '%'
      )
      SELECT b."id",
        (
          ts_rank(b."searchVector", query.tsq) * 2
          + word_similarity(${q}::text, b."title")
          + CASE WHEN b."isbn" = ${isbn}::text THEN 10 ELSE 0 END
          + CASE WHEN EXISTS (
              SELECT 1 FROM "book_authors" ba JOIN "authors" a ON a."id" = ba."authorId"
              WHERE ba."bookId" = b."id" AND a."name" ILIKE '%' || ${like}::text || '%'
            ) THEN 0.5 ELSE 0 END
        )::float8 AS score
      FROM matches m JOIN "books" b ON b."id" = m."id", query
      ORDER BY score DESC, b."id"
      LIMIT ${SEARCH_CANDIDATE_LIMIT}`);
  }
}
