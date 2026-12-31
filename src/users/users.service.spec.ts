import { UsersService } from './users.service';

function build() {
  const tx: any = {
    address: {
      count: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn().mockImplementation(async ({ data }: any) => data),
      findFirst: jest.fn(),
      update: jest.fn().mockImplementation(async ({ data }: any) => data),
    },
  };
  const prisma: any = {
    user: { findUnique: jest.fn(), update: jest.fn() },
    address: { findMany: jest.fn(), deleteMany: jest.fn() },
    $transaction: jest.fn((fn: any) => fn(tx)),
  };
  return { tx, prisma, service: new UsersService(prisma) };
}

const dto: any = { recipient: 'R', line1: 'L', city: 'C', postalCode: 'P', country: 'US' };

describe('UsersService', () => {
  it('getProfile returns the user or 404s', async () => {
    const { prisma, service } = build();
    prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
    await expect(service.getProfile('u1')).resolves.toEqual({ id: 'u1' });
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.getProfile('u1')).rejects.toMatchObject({ status: 404 });
  });

  it('updateProfile writes only through the select that hides the password hash', async () => {
    const { prisma, service } = build();
    prisma.user.update.mockResolvedValue({ id: 'u1', name: 'N' });
    await service.updateProfile('u1', { name: 'N' });
    const arg = prisma.user.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'u1' });
    expect(arg.select.passwordHash).toBeUndefined();
  });

  it('lists addresses default-first', async () => {
    const { prisma, service } = build();
    await service.listAddresses('u1');
    expect(prisma.address.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1' } }),
    );
  });

  describe('createAddress', () => {
    it('makes the first address the default', async () => {
      const { tx, service } = build();
      tx.address.count.mockResolvedValue(0);
      await expect(service.createAddress('u1', dto)).resolves.toMatchObject({ isDefault: true });
    });

    it('keeps the existing default unless asked, and moves it when asked', async () => {
      const { tx, service } = build();
      tx.address.count.mockResolvedValue(2);
      await expect(service.createAddress('u1', dto)).resolves.toMatchObject({ isDefault: false });
      expect(tx.address.updateMany).not.toHaveBeenCalled();
      await expect(service.createAddress('u1', { ...dto, isDefault: true })).resolves.toMatchObject(
        { isDefault: true },
      );
      expect(tx.address.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        data: { isDefault: false },
      });
    });
  });

  describe('updateAddress', () => {
    it('404s for an address owned by someone else', async () => {
      const { tx, service } = build();
      tx.address.findFirst.mockResolvedValue(null);
      await expect(service.updateAddress('u1', 'a1', { city: 'X' })).rejects.toMatchObject({
        status: 404,
      });
      expect(tx.address.findFirst).toHaveBeenCalledWith({ where: { id: 'a1', userId: 'u1' } });
    });

    it('clears other defaults when promoting an address', async () => {
      const { tx, service } = build();
      tx.address.findFirst.mockResolvedValue({ id: 'a1' });
      await service.updateAddress('u1', 'a1', { isDefault: true });
      expect(tx.address.updateMany).toHaveBeenCalled();
      tx.address.updateMany.mockClear();
      await service.updateAddress('u1', 'a1', { city: 'X' });
      expect(tx.address.updateMany).not.toHaveBeenCalled();
    });
  });

  it('removeAddress is scoped to the owner and 404s when nothing matched', async () => {
    const { prisma, service } = build();
    prisma.address.deleteMany.mockResolvedValue({ count: 1 });
    await expect(service.removeAddress('u1', 'a1')).resolves.toBeUndefined();
    expect(prisma.address.deleteMany).toHaveBeenCalledWith({ where: { id: 'a1', userId: 'u1' } });
    prisma.address.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.removeAddress('u1', 'a1')).rejects.toMatchObject({ status: 404 });
  });
});
