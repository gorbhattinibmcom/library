import { Injectable } from '@nestjs/common';
import { notFound } from '../common/errors/app.exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CreateAddressDto, UpdateAddressDto, UpdateProfileDto } from './dto/users.dto';
import { userSelect } from './user.select';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: userSelect });
    if (!user) throw notFound('User');
    return user;
  }

  updateProfile(userId: string, dto: UpdateProfileDto) {
    return this.prisma.user.update({ where: { id: userId }, data: dto, select: userSelect });
  }

  listAddresses(userId: string) {
    return this.prisma.address.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
  }

  /** The first address becomes the default automatically. */
  createAddress(userId: string, dto: CreateAddressDto) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.address.count({ where: { userId } });
      const isDefault = existing === 0 || dto.isDefault === true;
      if (isDefault) {
        await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
      }
      return tx.address.create({ data: { ...dto, userId, isDefault } });
    });
  }

  updateAddress(userId: string, id: string, dto: UpdateAddressDto) {
    return this.prisma.$transaction(async (tx) => {
      const address = await tx.address.findFirst({ where: { id, userId } });
      if (!address) throw notFound('Address');
      if (dto.isDefault) {
        await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
      }
      return tx.address.update({ where: { id }, data: dto });
    });
  }

  async removeAddress(userId: string, id: string) {
    const { count } = await this.prisma.address.deleteMany({ where: { id, userId } });
    if (count === 0) throw notFound('Address');
  }
}
