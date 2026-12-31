import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { Roles } from '../decorators/roles.decorator';
import { RolesGuard } from './roles.guard';

class Plain {
  open() {}
  @Roles(Role.ADMIN)
  adminOnly() {}
}

function ctx(handler: () => void, user?: { role: Role }): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => Plain,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  const p = new Plain();

  it('allows routes without @Roles', () => {
    expect(guard.canActivate(ctx(p.open, { role: Role.CUSTOMER }))).toBe(true);
  });

  it('allows an admin on an admin route', () => {
    expect(guard.canActivate(ctx(p.adminOnly, { role: Role.ADMIN }))).toBe(true);
  });

  it('forbids a customer on an admin route', () => {
    expect(() => guard.canActivate(ctx(p.adminOnly, { role: Role.CUSTOMER }))).toThrow(
      'Insufficient permissions',
    );
  });

  it('forbids when there is no user', () => {
    expect(() => guard.canActivate(ctx(p.adminOnly))).toThrow();
  });
});
