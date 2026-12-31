import { Injectable } from '@nestjs/common';
import { badRequest, notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { slugify } from '../common/util/slug';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/categories.dto';

const categorySelect = { id: true, name: true, slug: true, parentId: true } as const;

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.category.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      select: categorySelect,
    });
  }

  async get(id: string) {
    const category = await this.prisma.category.findFirst({
      where: { id, deletedAt: null },
      select: categorySelect,
    });
    if (!category) throw notFound('Category');
    return category;
  }

  async create(dto: CreateCategoryDto) {
    const slug = this.slugFor(dto.name);
    await this.assertParent(dto.parentId);
    return this.prisma.category.create({
      data: { name: dto.name, slug, parentId: dto.parentId },
      select: categorySelect,
    });
  }

  async update(id: string, dto: UpdateCategoryDto) {
    await this.get(id);
    if (dto.parentId === id)
      throw badRequest('INVALID_PARENT', 'A category cannot be its own parent');
    await this.assertParent(dto.parentId);
    return this.prisma.category.update({
      where: { id },
      data: {
        name: dto.name,
        slug: dto.name ? this.slugFor(dto.name) : undefined,
        parentId: dto.parentId,
      },
      select: categorySelect,
    });
  }

  /** Soft delete: books keep the link, but the category is hidden everywhere. */
  async remove(id: string) {
    const { count } = await this.prisma.category.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) throw notFound('Category');
  }

  private slugFor(name: string) {
    const slug = slugify(name);
    if (!slug) throw badRequest('INVALID_NAME', 'Name must contain letters or digits');
    return slug;
  }

  private async assertParent(parentId?: string) {
    if (!parentId) return;
    const parent = await this.prisma.category.findFirst({
      where: { id: parentId, deletedAt: null },
    });
    if (!parent) throw badRequest('UNKNOWN_REFERENCE', 'Parent category does not exist');
  }
}
