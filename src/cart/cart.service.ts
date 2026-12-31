import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { badRequest, conflict, notFound } from '../common/errors/app.exception';
import { pricingConfigFrom } from '../common/money/pricing';
import { PrismaService } from '../common/prisma/prisma.service';
import { EnvVars } from '../config/env.validation';
import { cartInclude, toCartView } from './cart.view';
import { AddCartItemDto, MAX_LINE_QUANTITY, UpdateCartItemDto } from './dto/cart.dto';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvVars, true>,
  ) {}

  async getCart(userId: string) {
    const cart = await this.prisma.cart.findUnique({ where: { userId }, include: cartInclude });
    return toCartView(cart, pricingConfigFrom(this.config));
  }

  async addItem(userId: string, dto: AddCartItemDto) {
    await this.prisma.$transaction(async (tx) => {
      const cart = await this.ensureCart(tx, userId);
      const book = await this.requireBook(tx, dto.bookId);
      const existing = await tx.cartItem.findUnique({
        where: { cartId_bookId: { cartId: cart.id, bookId: book.id } },
      });
      const quantity = (existing?.quantity ?? 0) + dto.quantity;
      this.assertQuantity(book, quantity);
      await this.assertSameCurrency(tx, cart.id, book);
      await tx.cartItem.upsert({
        where: { cartId_bookId: { cartId: cart.id, bookId: book.id } },
        create: { cartId: cart.id, bookId: book.id, quantity },
        update: { quantity },
      });
    });
    return this.getCart(userId);
  }

  async updateItem(userId: string, bookId: string, dto: UpdateCartItemDto) {
    await this.prisma.$transaction(async (tx) => {
      const cart = await this.ensureCart(tx, userId);
      const item = await tx.cartItem.findUnique({
        where: { cartId_bookId: { cartId: cart.id, bookId } },
      });
      if (!item) throw notFound('Cart item');
      const book = await this.requireBook(tx, bookId);
      this.assertQuantity(book, dto.quantity);
      await tx.cartItem.update({ where: { id: item.id }, data: { quantity: dto.quantity } });
    });
    return this.getCart(userId);
  }

  async removeItem(userId: string, bookId: string) {
    const cart = await this.prisma.cart.findUnique({ where: { userId } });
    const removed = cart
      ? await this.prisma.cartItem.deleteMany({ where: { cartId: cart.id, bookId } })
      : { count: 0 };
    if (removed.count === 0) throw notFound('Cart item');
    return this.getCart(userId);
  }

  async clear(userId: string) {
    await this.prisma.cartItem.deleteMany({ where: { cart: { userId } } });
  }

  private ensureCart(tx: Prisma.TransactionClient, userId: string) {
    return tx.cart.upsert({ where: { userId }, create: { userId }, update: {} });
  }

  private async requireBook(tx: Prisma.TransactionClient, bookId: string) {
    const book = await tx.book.findFirst({ where: { id: bookId, deletedAt: null } });
    if (!book) throw notFound('Book');
    return book;
  }

  private assertQuantity(book: { stock: number }, quantity: number) {
    if (quantity > MAX_LINE_QUANTITY) {
      throw badRequest('QUANTITY_LIMIT', `At most ${MAX_LINE_QUANTITY} copies per book`);
    }
    if (book.stock < quantity) {
      throw conflict('INSUFFICIENT_STOCK', 'Not enough copies in stock', {
        requested: quantity,
        available: book.stock,
      });
    }
  }

  /** An order has a single currency, so a cart cannot mix currencies. */
  private async assertSameCurrency(
    tx: Prisma.TransactionClient,
    cartId: string,
    book: { id: string; currency: string },
  ) {
    const other = await tx.cartItem.findFirst({
      where: { cartId, bookId: { not: book.id }, book: { currency: { not: book.currency } } },
    });
    if (other) {
      throw conflict('CURRENCY_MISMATCH', 'All items in a cart must use the same currency');
    }
  }
}
