import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { badRequest, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { slugify } from '../common/util/slug';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/categories.dto';

const CATEGORY_SELECT = {
  id: true,
  name: true,
  slug: true,
  parentId: true,
} satisfies Prisma.CategorySelect;

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.category.findMany({
      where: { deletedAt: null },
      select: CATEGORY_SELECT,
      orderBy: { name: 'asc' },
    });
  }

  async get(id: string) {
    const category = await this.prisma.category.findFirst({
      where: { id, deletedAt: null },
      select: {
        ...CATEGORY_SELECT,
        children: { where: { deletedAt: null }, select: CATEGORY_SELECT, orderBy: { name: 'asc' } },
      },
    });
    if (!category) throw notFound('Category');
    return category;
  }

  async create(dto: CreateCategoryDto) {
    if (dto.parentId) await this.assertExists(dto.parentId, 'parentId');
    return this.prisma.category.create({
      data: { name: dto.name, slug: dto.slug ?? slugify(dto.name), parentId: dto.parentId },
      select: CATEGORY_SELECT,
    });
  }

  async update(id: string, dto: UpdateCategoryDto) {
    await this.assertExists(id);
    if (dto.parentId) {
      if (dto.parentId === id)
        throw badRequest('INVALID_REFERENCE', 'A category cannot be its own parent');
      await this.assertExists(dto.parentId, 'parentId');
    }
    return this.prisma.category.update({ where: { id }, data: dto, select: CATEGORY_SELECT });
  }

  async remove(id: string): Promise<void> {
    await this.assertExists(id);
    await this.prisma.category.update({ where: { id }, data: { deletedAt: new Date() } });
  }

  private async assertExists(id: string, field?: string) {
    const n = await this.prisma.category.count({ where: { id, deletedAt: null } });
    if (n > 0) return;
    if (field)
      throw badRequest('INVALID_REFERENCE', 'Referenced records do not exist', { [field]: [id] });
    throw notFound('Category');
  }
}
