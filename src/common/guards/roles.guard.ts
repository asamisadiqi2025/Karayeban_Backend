import { CanActivate, ExecutionContext, Injectable, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.get<string[]>('roles', context.getHandler()) || this.reflector.get<string[]>('roles', context.getClass());
    if (!roles || roles.length === 0) return true;
    const req = context.switchToHttp().getRequest();
    // PermissionsGuard (سراسری) قبلاً با فهرستِ دسترسیِ ذخیره‌شدهٔ کاربر این route را مجاز کرده.
    if (req.permissionGranted) return true;
    const user = req.user;
    if (!user) throw new ForbiddenException('کاربر یافت نشد');
    if (roles.includes(user.role)) return true;
    throw new ForbiddenException('سطح دسترسی شما برای این عملیات کافی نیست.');
  }
}
