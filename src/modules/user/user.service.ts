import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserQueryDto } from './dto/user-query.dto';
import { SetUserPasswordDto } from './dto/set-user-password.dto';
import { AuditAction, Prisma } from '@prisma/client';
import { paginate, resolveSort, buildSearchWhere } from '../../common/utils/pagination';
import * as bcrypt from 'bcrypt';
import { UploadsService } from '../uploads/uploads.service';
import { AuditLogService } from '../../common/audit-log/audit-log.service';
import { RequestMeta } from '../../common/audit-log/request-meta.util';

type Actor = { id: string; role: string; marketId: string | null };

@Injectable()
export class UserService {
  private static readonly SORT_FIELDS = ['fullName', 'createdAt'] as const;
  private static readonly SEARCH_FIELDS = ['fullName', 'username', 'email'] as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadsService: UploadsService,
    private readonly auditLog: AuditLogService,
  ) {}

  // JWT در حال حاضر marketId را حمل نمی‌کند (ن.ک. jwt.strategy.ts)، پس همیشه از دیتابیس
  // تازه خوانده می‌شود تا نقش/بازار واقعی کاربر معلوم باشد — قبل از این fix، findAll برای
  // هر ADMIN همیشه where.marketId را undefined می‌ساخت (یعنی همهٔ کاربران همهٔ بازارها دیده می‌شدند).
  private async getActor(currentUser: { id: string }): Promise<Actor> {
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.id },
      select: { id: true, role: true, marketId: true },
    });
    if (!user) throw new ForbiddenException('کاربر معتبر نیست');
    return user;
  }

  // نقش و بازارِ ادمین از دیتابیس خوانده می‌شود (نه از JWT). ADMIN فقط در بازارِ خودش و فقط
  // نقش‌های ACCOUNTANT/STAFF را می‌سازد/ویرایش می‌کند؛ ساختِ ADMIN/SUPER_ADMIN با SUPER_ADMIN است.
  private static readonly ADMIN_ASSIGNABLE_ROLES = ['ACCOUNTANT', 'STAFF'];

  private async ensureCustomRoleInMarket(customRoleId: string | null | undefined, marketId: string | null) {
    if (!customRoleId) return;
    const role = await this.prisma.customRole.findUnique({
      where: { id: customRoleId },
      select: { marketId: true },
    });
    if (!role) throw new NotFoundException('نقش سفارشی یافت نشد');
    if (role.marketId !== marketId) {
      throw new BadRequestException('نقش سفارشی باید متعلق به همان بازارِ کاربر باشد');
    }
  }

  private handleUniqueConflict(e: any): never {
    if (e?.code === 'P2002') {
      const target = Array.isArray(e.meta?.target) ? e.meta.target.join(', ') : '';
      throw new ConflictException(
        `این مقدار قبلاً ثبت شده است${target ? ` (${target})` : ''} — نام کاربری، ایمیل یا شمارهٔ تذکره تکراری است`,
      );
    }
    throw e;
  }

  // غیرفعال‌کردن باید نشست‌های کاربر را فوراً قطع کند (JWT strategy هم isActive را چک می‌کند،
  // این کار refresh tokenها را هم باطل می‌کند تا بعداً نشست تازه ساخته نشود).
  private async revokeSessions(userId: string) {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true },
    });
  }

  // قفل‌شدنِ سیستم وقتی رخ می‌دهد که آخرین SUPER_ADMINِ فعال غیرفعال یا حذف شود.
  private async assertAnotherActiveSuperAdmin(userId: string) {
    const remaining = await this.prisma.user.count({
      where: {
        role: 'SUPER_ADMIN',
        isActive: true,
        OR: [{ isDeleted: false }, { isDeleted: null }],
        NOT: { id: userId },
      },
    });
    if (remaining === 0) {
      throw new BadRequestException('حداقل یک مدیر کل فعال باید در سیستم باقی بماند');
    }
  }

  private async assertCanDeactivate(actor: Actor, user: { id: string; role: string }) {
    if (user.id === actor.id) {
      throw new BadRequestException('نمی‌توانید حساب خودتان را غیرفعال کنید');
    }
    if (user.role === 'SUPER_ADMIN') {
      await this.assertAnotherActiveSuperAdmin(user.id);
    }
  }

  async create(currentUser: any, dto: CreateUserDto, meta: RequestMeta) {
    if (!currentUser) throw new ForbiddenException('Not allowed');
    const actor = await this.getActor(currentUser);
    if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') {
      throw new ForbiddenException('Not allowed');
    }

    let marketId: string | null | undefined = dto.marketId;

    if (actor.role === 'ADMIN') {
      if (!actor.marketId) throw new ForbiddenException('کاربر جاری به هیچ بازاری متصل نیست');
      if (dto.marketId && dto.marketId !== actor.marketId) {
        throw new ForbiddenException('فقط می‌توانید برای بازارِ خودتان کاربر بسازید');
      }
      if (dto.isSuperAdmin || !UserService.ADMIN_ASSIGNABLE_ROLES.includes(dto.role)) {
        throw new ForbiddenException('ادمین فقط می‌تواند کاربرِ حسابدار (ACCOUNTANT) یا کارمند (STAFF) بسازد');
      }
      marketId = actor.marketId;
    } else if (marketId) {
      const market = await this.prisma.market.findUnique({ where: { id: marketId }, select: { id: true } });
      if (!market) throw new NotFoundException('مارکت یافت نشد');
    }

    await this.ensureCustomRoleInMarket(dto.customRoleId, marketId ?? null);

    const { password, ...rest } = dto;
    const passwordHash = await bcrypt.hash(password, 10);
    const data: any = { ...rest, marketId: marketId ?? null, passwordHash };

    let user;
    try {
      user = await this.prisma.user.create({
        data,
        include: { market: true, customRole: true },
      });
    } catch (e) {
      this.handleUniqueConflict(e);
    }
    const { passwordHash: _hash, ...safeUser } = user as any;

    // passwordHash عمداً حتی در audit هم ذخیره نمی‌شود — safeUser از قبل بدون آن است.
    await this.auditLog.record({
      action: 'CREATE',
      entityType: 'User',
      entityId: user.id,
      marketId: user.marketId,
      userId: currentUser.id,
      newData: safeUser,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return safeUser;
  }

  async update(currentUser: any, id: string, dto: UpdateUserDto, meta: RequestMeta) {
    if (!currentUser) throw new ForbiddenException('Not allowed');
    const actor = await this.getActor(currentUser);
    if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') {
      throw new ForbiddenException('Not allowed');
    }

    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || user.isDeleted) throw new NotFoundException('User not found');

    if (actor.role === 'ADMIN') {
      if (!actor.marketId || user.marketId !== actor.marketId) {
        throw new ForbiddenException('دسترسی به این کاربر مجاز نیست');
      }
      const isSelf = user.id === actor.id;
      if (!isSelf && !UserService.ADMIN_ASSIGNABLE_ROLES.includes(user.role)) {
        throw new ForbiddenException('ادمین فقط کاربرانِ حسابدار (ACCOUNTANT) و کارمند (STAFF) را ویرایش می‌کند');
      }
      if (dto.isSuperAdmin !== undefined) {
        throw new ForbiddenException('Only super admin can set isSuperAdmin');
      }
      if (dto.marketId !== undefined && dto.marketId !== actor.marketId) {
        throw new ForbiddenException('ادمین نمی‌تواند بازارِ کاربر را تغییر دهد');
      }
      if (dto.role !== undefined && (isSelf ? dto.role !== user.role : !UserService.ADMIN_ASSIGNABLE_ROLES.includes(dto.role))) {
        throw new ForbiddenException('ادمین فقط می‌تواند نقشِ حسابدار (ACCOUNTANT) یا کارمند (STAFF) بدهد و نقشِ خودش را تغییر نمی‌دهد');
      }
    }

    if (dto.customRoleId !== undefined) {
      await this.ensureCustomRoleInMarket(dto.customRoleId, dto.marketId ?? user.marketId);
    }

    if (dto.isActive === false && user.isActive !== false) {
      await this.assertCanDeactivate(actor, user);
    }

    let updated;
    try {
      updated = await this.prisma.user.update({
        where: { id },
        data: { ...dto },
        include: { market: true, customRole: true },
      });
    } catch (e) {
      this.handleUniqueConflict(e);
    }

    // فقط در گذارِ واقعیِ فعال→غیرفعال نشست‌ها قطع می‌شوند؛ ذخیرهٔ دوبارهٔ کاربرِ
    // ازقبل‌غیرفعال نباید خطای گارد بدهد یا کار بی‌مورد انجام دهد.
    if (dto.isActive === false && user.isActive !== false) {
      await this.revokeSessions(id);
    }

    if (dto.profilePhoto !== undefined && dto.profilePhoto !== user.profilePhoto) {
      await this.uploadsService.deleteByUrl(user.profilePhoto);
    }
    const { passwordHash, ...safeUser } = updated as any;
    const { passwordHash: _oldHash, ...safeOldUser } = user as any;

    // وقتی وضعیت حساب عوض می‌شود action اختصاصی ACTIVATE/DEACTIVATE ثبت می‌شود تا
    // audit trail بتواند «چه کسی چه کسی را فعال/غیرفعال کرد» را از بقیهٔ ویرایش‌ها جدا کند.
    const action: AuditAction =
      dto.isActive !== undefined && dto.isActive !== user.isActive
        ? dto.isActive
          ? 'ACTIVATE'
          : 'DEACTIVATE'
        : 'UPDATE';

    // role/customRoleId/isSuperAdmin/marketId/isActive دقیقاً همان فیلدهایی‌اند که این متد
    // می‌تواند تغییر دهد — یعنی هر تغییرِ نقش یا دسترسی از همین‌جا رد می‌شود و در
    // audit ثبت می‌شود؛ بدون نیاز به یک مسیرِ جداگانه برای «تغییرِ نقش».
    await this.auditLog.record({
      action,
      entityType: 'User',
      entityId: id,
      marketId: updated.marketId ?? user.marketId,
      userId: currentUser.id,
      oldData: safeOldUser,
      newData: safeUser,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return safeUser;
  }

  hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
  }

  // تغییرِ رمز و قطعِ فوریِ همهٔ نشست‌های قدیمیِ آن کاربر: passwordChangedAt باعث می‌شود هر JWTِ
  // قبلی رد شود و همهٔ refresh tokenها باطل می‌شوند. برای کاربری که از مارکت رفته و هنوز رمز را
  // دارد، همین یعنی بلافاصله بیرون است.
  async applyPasswordHash(tx: Prisma.TransactionClient, userId: string, passwordHash: string) {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash, passwordChangedAt: new Date() },
    });
    await tx.refreshToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true },
    });
  }

  // ادمینِ مارکت رمزِ کاربرانِ «خودش» (حسابدار/کارمند) را عوض می‌کند — بدون اینکه رمزِ فعلیِ
  // کسی را ببیند. سوپرادمین هر کسی را. تغییرِ رمزِ خودِ شخص از همین مسیر ممکن نیست (برای
  // ادمین‌ها مسیرِ «فراموشی رمز» با تأییدِ ایمیل است) تا نشستِ دزدیده‌شده نتواند صاحبِ حساب را بیرون کند.
  async setPassword(currentUser: any, id: string, dto: SetUserPasswordDto, meta: RequestMeta) {
    if (!currentUser) throw new ForbiddenException('Not allowed');
    const actor = await this.getActor(currentUser);
    if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') {
      throw new ForbiddenException('Not allowed');
    }

    const target = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        fullName: true,
        role: true,
        marketId: true,
        isDeleted: true,
      },
    });
    if (!target || target.isDeleted) throw new NotFoundException('User not found');

    if (target.id === actor.id) {
      throw new BadRequestException(
        'تغییرِ رمزِ خودتان از این مسیر ممکن نیست؛ از «فراموشی رمز» با تأییدِ ایمیل استفاده کنید',
      );
    }
    if (actor.role === 'ADMIN') {
      if (!actor.marketId || target.marketId !== actor.marketId) {
        throw new ForbiddenException('دسترسی به این کاربر مجاز نیست');
      }
      if (!UserService.ADMIN_ASSIGNABLE_ROLES.includes(target.role)) {
        throw new ForbiddenException('ادمین فقط رمزِ کاربرانِ حسابدار (ACCOUNTANT) و کارمند (STAFF) را عوض می‌کند');
      }
    }

    const passwordHash = await this.hashPassword(dto.newPassword);
    await this.prisma.$transaction(async (tx) => {
      await this.applyPasswordHash(tx, target.id, passwordHash);

      // خودِ رمز (و هشِ آن) هرگز وارد audit نمی‌شود.
      await this.auditLog.record({
        tx,
        action: 'UPDATE',
        entityType: 'UserPassword',
        entityId: target.id,
        marketId: target.marketId,
        userId: actor.id,
        newData: { event: 'password_changed_by_admin', sessionsRevoked: true },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });

    return { message: `رمزِ «${target.fullName}» عوض شد و نشست‌های قبلیِ او بسته شد` };
  }

  async findMe(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { market: true, customRole: true } });
    if (!user) throw new NotFoundException('User not found');
    const { passwordHash, ...safeUser } = user as any;
    return safeUser;
  }

  // برای دیدنِ کاملِ پروفایلِ یک کاربرِ دیگر (نه خودت) — همان جزئیاتی که findMe/findAll
  // برمی‌گردانند، ولی برای یک id مشخص. ADMIN فقط کاربرانِ همان بازارِ خودش را می‌بیند؛
  // SUPER_ADMIN هرکسی را.
  async findOne(currentUser: { id: string }, id: string) {
    const actor = await this.getActor(currentUser);
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { market: true, customRole: true },
    });
    if (!user || user.isDeleted) throw new NotFoundException('User not found');
    if (actor.role !== 'SUPER_ADMIN' && user.marketId !== actor.marketId) {
      throw new ForbiddenException('دسترسی به این کاربر مجاز نیست');
    }
    const { passwordHash, ...safeUser } = user as any;
    return safeUser;
  }

  async findAll(query: UserQueryDto, currentUser: { id: string }) {
    const actor = await this.getActor(currentUser);

    // isDeleted در دیتابیس nullable است و ردیف‌های قدیمی می‌توانند NULL باشند؛ در کل پروژه
    // NULL به معنای «حذف‌نشده» است (jwt.strategy: isDeleted === true). شرط `not: true`
    // در SQL ردیف‌های NULL را حذف می‌کند، پس صریحاً false و null را می‌پذیریم. چون
    // buildSearchWhere هم کلید OR می‌سازد، جست‌وجو با AND ترکیب می‌شود نه Object.assign.
    const where: any = { OR: [{ isDeleted: false }, { isDeleted: null }] };
    if (query.marketId) where.marketId = query.marketId;
    if (query.role) where.role = query.role;
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (actor.role !== 'SUPER_ADMIN') where.marketId = actor.marketId;

    const searchWhere = buildSearchWhere(UserService.SEARCH_FIELDS, query.search);
    if (searchWhere) where.AND = [searchWhere];

    const orderBy = resolveSort(query.sortBy, query.sortOrder, UserService.SORT_FIELDS, {
      createdAt: 'desc',
    });

    const result = await paginate(this.prisma.user, {
      where,
      orderBy,
      page: query.page,
      limit: query.limit,
      include: { market: true, customRole: true },
    });

    return {
      ...result,
      data: result.data.map((u: any) => {
        const { passwordHash, ...safeUser } = u;
        return safeUser;
      }),
    };
  }

  // حذفِ کاربر به صورت soft delete انجام می‌شود (isDeleted=true) چون رکوردهای مالی/audit
  // به کاربر ارجاع می‌دهند و حذفِ فیزیکی آن‌ها را می‌شکند. نام کاربری و ایمیل آزاد می‌شوند
  // تا بتوان بعداً کاربری با همان مشخصات ساخت (هر دو unique هستند).
  async remove(currentUser: any, id: string, meta: RequestMeta) {
    if (!currentUser) throw new ForbiddenException('Not allowed');
    const actor = await this.getActor(currentUser);
    if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') {
      throw new ForbiddenException('Not allowed');
    }

    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user || user.isDeleted) throw new NotFoundException('User not found');

    if (user.id === actor.id) {
      throw new BadRequestException('نمی‌توانید حساب خودتان را حذف کنید');
    }

    if (actor.role === 'ADMIN') {
      if (!actor.marketId || user.marketId !== actor.marketId) {
        throw new ForbiddenException('دسترسی به این کاربر مجاز نیست');
      }
      if (!UserService.ADMIN_ASSIGNABLE_ROLES.includes(user.role)) {
        throw new ForbiddenException('ادمین فقط کاربرانِ حسابدار (ACCOUNTANT) و کارمند (STAFF) را حذف می‌کند');
      }
    }

    if (user.role === 'SUPER_ADMIN') {
      await this.assertAnotherActiveSuperAdmin(user.id);
    }

    // پسوند یکتا تا unique بودنِ username/email مانع ساختِ دوبارهٔ همان مشخصات نشود.
    // طول‌ها به سقفِ ستون‌ها (100/255) محدود می‌شوند تا رکوردهای بلند خطا ندهند.
    const suffix = `.deleted.${Date.now()}`;
    const deletedUsername = `${user.username.slice(0, 100 - suffix.length)}${suffix}`;
    const deletedEmail = `${user.email.slice(0, 255 - suffix.length)}${suffix}`;
    const { passwordHash: _oldHash, ...safeOldUser } = user as any;

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          isDeleted: true,
          isActive: false,
          username: deletedUsername,
          email: deletedEmail,
          tazkiraNumber: null,
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: id, revoked: false },
        data: { revoked: true },
      });
      await this.auditLog.record({
        tx,
        action: 'DELETE',
        entityType: 'User',
        entityId: id,
        marketId: user.marketId,
        userId: actor.id,
        oldData: safeOldUser,
        newData: { isDeleted: true, isActive: false },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });

    return { id, message: 'کاربر حذف شد' };
  }
}
