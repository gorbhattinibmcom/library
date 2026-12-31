import { Injectable } from '@nestjs/common';
import { OrderStatus, Prisma, Role } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { PaginationQueryDto, skipTake, toPage } from '../common/dto/pagination.dto';
import { conflict, forbidden, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CreateReviewDto, UpdateReviewDto } from './dto/reviews.dto';

const PURCHASED: OrderStatus[] = [OrderStatus.PAID, OrderStatus.SHIPPED, OrderStatus.DELIVERED];

const reviewSelect = {
  id: true,
  bookId: true,
  rating: true,
  comment: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { name: true } },
} satisfies Prisma.ReviewSelect;

@Injectable()
export class ReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  async listForBook(bookId: string, query: PaginationQueryDto) {
    const book = await this.prisma.book.findFirst({ where: { id: bookId, deletedAt: null } });
    if (!book) throw notFound('Book');
    const where = { bookId };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.review.count({ where }),
      this.prisma.review.findMany({
        where,
        select: reviewSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...skipTake(query),
      }),
    ]);
    return toPage(items, total, query.page, query.limit);
  }

  /** Only customers with a paid (or later) order containing the book may review it, once. */
  async create(userId: string, bookId: string, dto: CreateReviewDto) {
    const book = await this.prisma.book.findFirst({ where: { id: bookId, deletedAt: null } });
    if (!book) throw notFound('Book');

    const purchased = await this.prisma.orderItem.count({
      where: { bookId, order: { userId, status: { in: PURCHASED } } },
    });
    if (purchased === 0) {
      throw forbidden('Only customers who bought this book can review it');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockBook(tx, bookId);
      const existing = await tx.review.findUnique({
        where: { userId_bookId: { userId, bookId } },
        select: { id: true },
      });
      if (existing) throw conflict('REVIEW_EXISTS', 'You have already reviewed this book');
      const review = await tx.review.create({
        data: { userId, bookId, rating: dto.rating, comment: dto.comment },
        select: reviewSelect,
      });
      await this.recalculateRating(tx, bookId);
      return review;
    });
  }

  async update(user: AuthUser, id: string, dto: UpdateReviewDto) {
    const existing = await this.prisma.review.findUnique({ where: { id } });
    if (!existing || existing.userId !== user.id) throw notFound('Review');
    return this.prisma.$transaction(async (tx) => {
      await this.lockBook(tx, existing.bookId);
      const review = await tx.review.update({ where: { id }, data: dto, select: reviewSelect });
      await this.recalculateRating(tx, existing.bookId);
      return review;
    });
  }

  /** Owners can delete their review; admins can delete any (moderation). */
  async remove(user: AuthUser, id: string) {
    const existing = await this.prisma.review.findUnique({ where: { id } });
    if (!existing || (existing.userId !== user.id && user.role !== Role.ADMIN)) {
      throw notFound('Review');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.lockBook(tx, existing.bookId);
      await tx.review.delete({ where: { id } });
      await this.recalculateRating(tx, existing.bookId);
    });
  }

  /** Serializes review writes per book so the stored average never reflects a stale read. */
  private lockBook(tx: Prisma.TransactionClient, bookId: string) {
    return tx.$queryRaw`SELECT "id" FROM "Book" WHERE "id" = ${bookId}::uuid FOR UPDATE`;
  }

  private async recalculateRating(tx: Prisma.TransactionClient, bookId: string) {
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
