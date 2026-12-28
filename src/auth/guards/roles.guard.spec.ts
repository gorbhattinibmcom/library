import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { Roles } from '../decorators/roles.decorator';
import { RolesGuard } from './roles.guard';

function ctx(handler: () => void, role?: Role): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class Dummy {},
    switchToHttp: () => ({ getRequest: () => ({ user: role ? { id: 'u', role } : undefined }) }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  class Fixture {
    @Roles(Role.ADMIN)
    adminOnly() {}
    open() {}
  }
  const f = new Fixture();

  it('allows routes without @Roles', () => {
    expect(guard.canActivate(ctx(f.open, Role.CUSTOMER))).toBe(true);
  });

  it('allows a matching role', () => {
    expect(guard.canActivate(ctx(f.adminOnly, Role.ADMIN))).toBe(true);
  });

  it('forbids a customer on an admin route', () => {
    expect(() => guard.canActivate(ctx(f.adminOnly, Role.CUSTOMER))).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });

  it('forbids when there is no user', () => {
    expect(() => guard.canActivate(ctx(f.adminOnly))).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });
});
