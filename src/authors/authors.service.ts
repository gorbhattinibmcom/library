import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { skipTake, toPage } from '../common/dto/pagination.dto';
import { notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CreateAuthorDto, ListAuthorsQueryDto, UpdateAuthorDto } from './dto/authors.dto';

const authorSelect = { id: true, name: true, bio: true } as const;

@Injectable()
export class AuthorsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListAuthorsQueryDto) {
    const where: Prisma.AuthorWhereInput = { deletedAt: null };
    if (query.q) where.name = { contains: query.q, mode: 'insensitive' };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.author.count({ where }),
      this.prisma.author.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: authorSelect,
        ...skipTake(query),
      }),
    ]);
    return toPage(items, total, query.page, query.limit);
  }

  async get(id: string) {
    const author = await this.prisma.author.findFirst({
      where: { id, deletedAt: null },
      select: authorSelect,
    });
    if (!author) throw notFound('Author');
    return author;
  }

  create(dto: CreateAuthorDto) {
    return this.prisma.author.create({ data: dto, select: authorSelect });
  }

  async update(id: string, dto: UpdateAuthorDto) {
    await this.get(id);
    return this.prisma.author.update({ where: { id }, data: dto, select: authorSelect });
  }

  /** Soft delete: books keep the link, but the author is hidden everywhere. */
  async remove(id: string) {
    const { count } = await this.prisma.author.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) throw notFound('Author');
  }
}
