import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CreatePublisherDto, UpdatePublisherDto } from './dto/publishers.dto';

const PUBLISHER_SELECT = { id: true, name: true } satisfies Prisma.PublisherSelect;

/** Publishers are managed by admins only; they are exposed publicly as part of a book. */
@Injectable()
export class PublishersService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.publisher.findMany({
      where: { deletedAt: null },
      select: PUBLISHER_SELECT,
      orderBy: { name: 'asc' },
    });
  }

  create(dto: CreatePublisherDto) {
    return this.prisma.publisher.create({ data: dto, select: PUBLISHER_SELECT });
  }

  async update(id: string, dto: UpdatePublisherDto) {
    await this.assertExists(id);
    return this.prisma.publisher.update({ where: { id }, data: dto, select: PUBLISHER_SELECT });
  }

  async remove(id: string): Promise<void> {
    await this.assertExists(id);
    await this.prisma.publisher.update({ where: { id }, data: { deletedAt: new Date() } });
  }

  private async assertExists(id: string) {
    const n = await this.prisma.publisher.count({ where: { id, deletedAt: null } });
    if (n === 0) throw notFound('Publisher');
  }
}
