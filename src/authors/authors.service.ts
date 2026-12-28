import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Page, toPage } from '../common/dto/pagination.dto';
import { notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CreateAuthorDto, ListAuthorsQueryDto, UpdateAuthorDto } from './dto/authors.dto';

const AUTHOR_SELECT = { id: true, name: true, bio: true } satisfies Prisma.AuthorSelect;

@Injectable()
export class AuthorsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    query: ListAuthorsQueryDto,
  ): Promise<Page<{ id: string; name: string; bio: string | null }>> {
    const where: Prisma.AuthorWhereInput = {
      deletedAt: null,
      ...(query.q && { name: { contains: query.q, mode: 'insensitive' } }),
    };
    const [total, data] = await this.prisma.$transaction([
      this.prisma.author.count({ where }),
      this.prisma.author.findMany({
        where,
        select: AUTHOR_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.limit,
      }),
    ]);
    return toPage(data, total, query.page, query.limit);
  }

  async get(id: string) {
    const author = await this.prisma.author.findFirst({
      where: { id, deletedAt: null },
      select: {
        ...AUTHOR_SELECT,
        books: {
          where: { book: { deletedAt: null } },
          select: { book: { select: { id: true, title: true, isbn: true, priceCents: true } } },
        },
      },
    });
    if (!author) throw notFound('Author');
    const { books, ...rest } = author;
    return { ...rest, books: books.map((b) => b.book) };
  }

  create(dto: CreateAuthorDto) {
    return this.prisma.author.create({ data: dto, select: AUTHOR_SELECT });
  }

  async update(id: string, dto: UpdateAuthorDto) {
    await this.assertExists(id);
    return this.prisma.author.update({ where: { id }, data: dto, select: AUTHOR_SELECT });
  }

  async remove(id: string): Promise<void> {
    await this.assertExists(id);
    await this.prisma.author.update({ where: { id }, data: { deletedAt: new Date() } });
  }

  private async assertExists(id: string) {
    const n = await this.prisma.author.count({ where: { id, deletedAt: null } });
    if (n === 0) throw notFound('Author');
  }
}
