import { Injectable } from '@nestjs/common';
import { OrderStatus, Prisma, Role } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { Page, PaginationQueryDto, toPage } from '../common/dto/pagination.dto';
import { conflict, forbidden, notFound } from '../common/errors/app.exception';
import { PrismaService, Tx } from '../common/prisma/prisma.service';
import { CreateReviewDto, UpdateReviewDto } from './dto/reviews.dto';

const REVIEW_INCLUDE = { user: { select: { firstName: true } } } satisfies Prisma.ReviewInclude;

type ReviewRow = Prisma.ReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;

export interface ReviewView {
  id: string;
  bookId: string;
  userId: string;
  reviewer: string;
  rating: number;
  title: string | null;
  body: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const toReviewView = (r: ReviewRow): ReviewView => ({
  id: r.id,
  bookId: r.bookId,
  userId: r.userId,
  reviewer: r.user.firstName,
  rating: r.rating,
  title: r.title,
  body: r.body,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

@Injectable()
export class ReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  async listForBook(bookId: string, query: PaginationQueryDto): Promise<Page<ReviewView>> {
    await this.assertBookExists(bookId);
    const where = { bookId };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.review.count({ where }),
      this.prisma.review.findMany({
        where,
        include: REVIEW_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.limit,
      }),
    ]);
    return toPage(rows.map(toReviewView), total, query.page, query.limit);
  }

  /** Only a customer with a DELIVERED order containing the book may review it, once. */
  async create(userId: string, bookId: string, dto: CreateReviewDto): Promise<ReviewView> {
    await this.assertBookExists(bookId);
    const purchased = await this.prisma.order.count({
      where: { userId, status: OrderStatus.DELIVERED, items: { some: { bookId } } },
    });
    if (purchased === 0) {
      throw forbidden('Only customers who received this book can review it');
    }

    try {
      const id = await this.prisma.$transaction(async (tx) => {
        await this.lockBook(tx, bookId);
        const review = await tx.review.create({ data: { userId, bookId, ...dto } });
        await this.recomputeRating(tx, bookId);
        return review.id;
      });
      return await this.get(id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('ALREADY_REVIEWED', 'You have already reviewed this book');
      }
      throw e;
    }
  }

  async update(user: AuthUser, id: string, dto: UpdateReviewDto): Promise<ReviewView> {
    const review = await this.getEntity(id);
    if (review.userId !== user.id) throw forbidden('You can only edit your own review');
    await this.prisma.$transaction(async (tx) => {
      await this.lockBook(tx, review.bookId);
      await tx.review.update({ where: { id }, data: dto });
      await this.recomputeRating(tx, review.bookId);
    });
    return this.get(id);
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const review = await this.getEntity(id);
    if (review.userId !== user.id && user.role !== Role.ADMIN) {
      throw forbidden('You can only delete your own review');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.lockBook(tx, review.bookId);
      await tx.review.deleteMany({ where: { id } });
      await this.recomputeRating(tx, review.bookId);
    });
  }

  // ---------- internals ----------

  private async get(id: string): Promise<ReviewView> {
    const row = await this.prisma.review.findUnique({ where: { id }, include: REVIEW_INCLUDE });
    if (!row) throw notFound('Review');
    return toReviewView(row);
  }

  private async getEntity(id: string) {
    const review = await this.prisma.review.findUnique({ where: { id } });
    if (!review) throw notFound('Review');
    return review;
  }

  private async assertBookExists(bookId: string) {
    const n = await this.prisma.book.count({ where: { id: bookId, deletedAt: null } });
    if (n === 0) throw notFound('Book');
  }

  /** Serialises concurrent review writes per book so the aggregate below is never stale. */
  private async lockBook(tx: Tx, bookId: string) {
    await tx.$queryRaw`SELECT "id" FROM "books" WHERE "id" = ${bookId}::uuid FOR UPDATE`;
  }

  private async recomputeRating(tx: Tx, bookId: string) {
    const agg = await tx.review.aggregate({
      where: { bookId },
      _avg: { rating: true },
      _count: { _all: true },
    });
    await tx.book.update({
      where: { id: bookId },
      data: {
        ratingAvg: Math.round((agg._avg.rating ?? 0) * 100) / 100,
        ratingCount: agg._count._all,
      },
    });
  }
}
