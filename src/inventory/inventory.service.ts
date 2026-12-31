import { Injectable } from '@nestjs/common';
import { Prisma, StockReason } from '@prisma/client';
import { skipTake, toPage } from '../common/dto/pagination.dto';
import { badRequest, conflict, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { AdjustStockDto, ListInventoryQueryDto } from './dto/inventory.dto';

export interface StockLine {
  bookId: string;
  quantity: number;
}

/** A line as it stood when stock was taken: the price/title come from the locked row. */
export interface ReservedLine extends StockLine {
  title: string;
  isbn: string;
  priceCents: number;
  currency: string;
}

interface DecrementRow {
  title: string;
  isbn: string;
  priceCents: number;
  currency: string;
}

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListInventoryQueryDto) {
    const where: Prisma.BookWhereInput = { deletedAt: null };
    if (query.maxStock !== undefined) where.stock = { lte: query.maxStock };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.book.count({ where }),
      this.prisma.book.findMany({
        where,
        select: { id: true, isbn: true, title: true, stock: true, version: true },
        orderBy: [{ stock: 'asc' }, { id: 'asc' }],
        ...skipTake(query),
      }),
    ]);
    return toPage(rows, total, query.page, query.limit);
  }

  /** Admin correction of the stock level. The row is locked so it cannot race a checkout. */
  async adjust(bookId: string, dto: AdjustStockDto) {
    if ((dto.set === undefined) === (dto.delta === undefined)) {
      throw badRequest('INVALID_ADJUSTMENT', 'Provide exactly one of "set" or "delta"');
    }
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ stock: number }[]>`
        SELECT "stock" FROM "Book"
        WHERE "id" = ${bookId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
      if (rows.length === 0) throw notFound('Book');
      const next = dto.set ?? rows[0].stock + (dto.delta as number);
      if (next < 0) {
        throw conflict('NEGATIVE_STOCK', 'Stock cannot go below zero', {
          current: rows[0].stock,
          requested: next,
        });
      }
      const delta = next - rows[0].stock;
      const book = await tx.book.update({
        where: { id: bookId },
        data: { stock: next, version: { increment: 1 } },
        select: { id: true, isbn: true, title: true, stock: true, version: true },
      });
      if (delta !== 0) {
        await tx.stockMovement.create({
          data: { bookId, delta, reason: StockReason.ADMIN_ADJUST },
        });
      }
      return book;
    });
  }

  /**
   * Atomically takes stock for every line inside the caller's transaction.
   *
   * Each decrement is a single conditional UPDATE (`stock >= qty`). Postgres row-locks the
   * book until the transaction ends, so concurrent checkouts of the last copy serialize and
   * the loser matches zero rows instead of overselling. Lines are processed in bookId order
   * so two checkouts touching the same books always lock them in the same order (no deadlock).
   * Any failure throws, rolling back every decrement made so far.
   */
  async reserve(
    tx: Prisma.TransactionClient,
    lines: StockLine[],
    orderId: string,
  ): Promise<ReservedLine[]> {
    const sorted = [...lines].sort((a, b) => a.bookId.localeCompare(b.bookId));
    const reserved: ReservedLine[] = [];
    for (const line of sorted) {
      const rows = await tx.$queryRaw<DecrementRow[]>`
        UPDATE "Book"
        SET "stock" = "stock" - ${line.quantity}, "version" = "version" + 1, "updatedAt" = NOW()
        WHERE "id" = ${line.bookId}::uuid AND "deletedAt" IS NULL AND "stock" >= ${line.quantity}
        RETURNING "title", "isbn", "priceCents", "currency"`;
      if (rows.length === 0) await this.explainFailure(tx, line);
      reserved.push({ ...line, ...rows[0] });
      await tx.stockMovement.create({
        data: { bookId: line.bookId, delta: -line.quantity, reason: StockReason.CHECKOUT, orderId },
      });
    }
    return reserved;
  }

  /** Puts stock back (order cancellation). Works for soft-deleted books too. */
  async release(tx: Prisma.TransactionClient, lines: StockLine[], orderId: string) {
    const sorted = [...lines].sort((a, b) => a.bookId.localeCompare(b.bookId));
    for (const line of sorted) {
      await tx.$executeRaw`
        UPDATE "Book"
        SET "stock" = "stock" + ${line.quantity}, "version" = "version" + 1, "updatedAt" = NOW()
        WHERE "id" = ${line.bookId}::uuid`;
      await tx.stockMovement.create({
        data: { bookId: line.bookId, delta: line.quantity, reason: StockReason.CANCEL, orderId },
      });
    }
  }

  private async explainFailure(tx: Prisma.TransactionClient, line: StockLine): Promise<never> {
    const book = await tx.book.findUnique({
      where: { id: line.bookId },
      select: { stock: true, deletedAt: true, title: true },
    });
    if (!book || book.deletedAt) {
      throw conflict('BOOK_UNAVAILABLE', 'A book in your cart is no longer available', {
        bookId: line.bookId,
      });
    }
    throw conflict('OUT_OF_STOCK', `Not enough stock for "${book.title}"`, {
      bookId: line.bookId,
      requested: line.quantity,
      available: book.stock,
    });
  }
}
