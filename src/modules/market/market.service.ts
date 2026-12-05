import {
  BadRequestException,
  ConflictException,
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { resolveRateToBase } from '../../common/utils/resolve-rate-to-base';
import { CreateMarketDto } from './dto/create-market.dto';
import { UpdateMarketProfileDto } from './dto/update-market-profile.dto';
import { UpdateExchangeRateDto } from './dto/update-exchange-rate.dto';
import { ConfigService } from '@nestjs/config';
import { ensureCurrencyEnabledForMarket } from '../../common/utils/ensure-currency-enabled-for-market';
import { describeRateJumps, findSuspiciousRateJumps } from '../../common/utils/exchange-rate-sanity';
import { UploadsService } from '../uploads/uploads.service';
import { AuditLogService } from '../../common/audit-log/audit-log.service';
import { RequestMeta } from '../../common/audit-log/request-meta.util';

type Actor = { id: string; role: string; marketId: string | null };

@Injectable()
export class MarketService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly uploadsService: UploadsService,
    private readonly auditLog: AuditLogService,
  ) {}

  // JWT در حال حاضر marketId را حمل نمی‌کند (ن.ک. jwt.strategy.ts)، پس همیشه از دیتابیس
  // تازه خوانده می‌شود تا نقش/مارکت واقعی کاربر معلوم باشد. قبلاً این متد اینجا نبود و
  // کد مستقیم currentUser.marketId (که همیشه undefined بود) را می‌خواند — یعنی هر ADMIN
  // همیشه با ۴۰۳ رد می‌شد، حتی برای مارکت خودش. همین باگ را الان درست می‌کنیم.
  private async getActor(currentUser: { id: string }): Promise<Actor> {
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.id },
      select: { id: true, role: true, marketId: true },
    });
    if (!user) throw new ForbiddenException('کاربر معتبر نیست');
    return user;
  }

  private ensureAccess(actor: Actor, marketId: string) {
    if (actor.role === 'SUPER_ADMIN') return;
    if (actor.marketId !== marketId) {
      throw new ForbiddenException('دسترسی به این مارکت مجاز نیست');
    }
  }

  // هر مارکت یک مستأجر (tenant) مستقل در سیستم است — سوپرادمین برای هر مشتری جدید
  // یک مارکت می‌سازد. اگر baseCurrency همین‌جا داده نشود، مارکت به‌صورت «نیمه‌آماده»
  // ساخته می‌شود و ادمینِ همان مارکت با اولین ورودش، از PATCH /markets/:id/profile
  // ارز پایه را خودش (یک‌بار) تعیین می‌کند.
  async create(currentUser: { id: string }, dto: CreateMarketDto) {
    const actor = await this.getActor(currentUser);
    if (actor.role !== 'SUPER_ADMIN')
      throw new ForbiddenException('Only super admin');

    let currencyId: string | undefined;
    if (dto.baseCurrency) {
      const currency = await this.prisma.currency.findUnique({
        where: { code: dto.baseCurrency },
      });
      if (!currency) {
        throw new NotFoundException(
          `ارز "${dto.baseCurrency}" در سیستم ثبت نشده؛ اول آن را از بخش ارزها اضافه کنید`,
        );
      }
      currencyId = currency.id;
    }

    try {
      const market = await this.prisma.market.create({
        data: {
          name: dto.name,
          nameEn: dto.nameEn ?? null,
          subdomain: dto.subdomain,
          address: dto.address,
          logo: dto.logo || null,
          phone: dto.phone ?? null,
          email: dto.email ?? null,
          baseCurrency: currencyId
            ? { connect: { id: currencyId } }
            : undefined,
          isSetupComplete: !!currencyId,
        },
      });
      // اولین ارز (ارز پایه) به‌محض ساخت مارکت، خودکار برای همان مارکت هم فعال می‌شود —
      // این تنها استثناست، چون قبل از وجود خودِ مارکت راهی برای «فعال‌کردن دستی» نبود.
      if (currencyId) {
        await this.prisma.marketCurrency.upsert({
          where: { marketId_currencyId: { marketId: market.id, currencyId } },
          create: { marketId: market.id, currencyId },
          update: {},
        });
      }
      return market;
    } catch (e: any) {
      if (e.code === 'P2002') {
        throw new ConflictException(
          `ساب‌دومین "${dto.subdomain}" قبلاً برای مارکت دیگری استفاده شده است`,
        );
      }
      throw e;
    }
  }

  async findOne(currentUser: { id: string }, id: string) {
    const actor = await this.getActor(currentUser);
    const market = await this.prisma.market.findUnique({ where: { id } });
    if (!market) throw new NotFoundException('Market not found');
    this.ensureAccess(actor, id);
    return market;
  }

  async updateProfile(
    currentUser: { id: string },
    id: string,
    dto: UpdateMarketProfileDto,
  ) {
    const actor = await this.getActor(currentUser);
    const market = await this.prisma.market.findUnique({ where: { id } });
    if (!market) throw new NotFoundException('Market not found');
    this.ensureAccess(actor, id);

    const { baseCurrency, ...rest } = dto as any;
    const updateData: any = { ...rest };

    if (dto.logo !== undefined && dto.logo !== market.logo) {
      await this.uploadsService.deleteByUrl(market.logo);
    }

    if (baseCurrency) {
      if (market.baseCurrencyId) {
        throw new ConflictException(
          'ارز پایه بعد از تنظیم اولیه قابل تغییر نیست',
        );
      }
      const currency = await this.prisma.currency.findUnique({
        where: { code: baseCurrency },
      });
      if (!currency) {
        throw new NotFoundException(
          `ارز "${baseCurrency}" در سیستم ثبت نشده؛ اول آن را از بخش ارزها اضافه کنید`,
        );
      }
      // ارز پایه هم باید مثل هر ارز دیگر، اول برای همین مارکت فعال شده باشد
      // (از POST /currencies) — نه هر ارزی که در کاتالوگ جهانی وجود دارد.
      await ensureCurrencyEnabledForMarket(this.prisma, id, currency.id);
      updateData.baseCurrency = { connect: { id: currency.id } };
      // با تعیین ارز پایه (یک‌بار و برای همیشه)، راه‌اندازی مارکت کامل تلقی می‌شود —
      // از همین لحظه ساخت طبقه/بانک و بقیهٔ ماژول‌های وابسته به مارکت باز می‌شود.
      updateData.isSetupComplete = true;
    }

    const updated = await this.prisma.market.update({
      where: { id },
      data: updateData,
    });
    return updated;
  }

  async findAll(currentUser: { id: string }) {
    const actor = await this.getActor(currentUser);
    if (actor.role === 'SUPER_ADMIN') return this.prisma.market.findMany();
    if (!actor.marketId) throw new NotFoundException('User has no market');
    const market = await this.prisma.market.findUnique({
      where: { id: actor.marketId },
    });
    return [market];
  }

  // نرخ روزِ یک ارز نسبت به ارز پایهٔ مارکت را ثبت/به‌روزرسانی می‌کند. اگر همان روز قبلاً
  // نرخی برای همین ارز ثبت شده باشد جایگزین می‌شود (نه رکورد جدید)؛ روزهای قبلی در تاریخچه می‌مانند.
  // این مسیر توسط انتقال بین حساب‌ها (transfer) هرگز صدا زده نمی‌شود — نرخ دستیِ یک انتقال
  // فقط روی خودِ آن انتقال ثبت می‌شود و اینجا را تغییر نمی‌دهد.
  async setExchangeRate(
    currentUser: { id: string },
    marketId: string,
    dto: UpdateExchangeRateDto,
    meta: RequestMeta,
  ) {
    const actor = await this.getActor(currentUser);
    const market = await this.prisma.market.findUnique({
      where: { id: marketId },
    });
    if (!market) throw new NotFoundException('Market not found');
    this.ensureAccess(actor, marketId);

    if (!market.baseCurrencyId) {
      throw new BadRequestException(
        'ابتدا ارز پایهٔ مارکت را تنظیم کنید (پروفایل مارکت را تکمیل کنید)',
      );
    }
    if (dto.currencyId === market.baseCurrencyId) {
      throw new BadRequestException(
        'نرخ ارز پایه نسبت به خودش همیشه ۱ است و نیازی به ثبت ندارد',
      );
    }

    const currency = await this.prisma.currency.findUnique({
      where: { id: dto.currencyId },
    });
    if (!currency) throw new NotFoundException('ارز مورد نظر یافت نشد');
    await ensureCurrencyEnabledForMarket(this.prisma, marketId, dto.currencyId);

    const effectiveDate = dto.effectiveDate
      ? new Date(dto.effectiveDate)
      : new Date();
    effectiveDate.setUTCHours(0, 0, 0, 0);

    const whereKey = {
      marketId_currencyId_effectiveDate: {
        marketId,
        currencyId: dto.currencyId,
        effectiveDate,
      },
    };

    // قبل از upsert چک می‌شود تا در audit دقیقاً بدانیم این نرخ اولین‌بار ثبت شده
    // (CREATE) یا نرخِ همان روز جایگزین شده (UPDATE) — نرخ ارز مستقیم روی همهٔ
    // محاسبات تبدیلِ مارکت اثر می‌گذارد، پس باید دقیقاً معلوم باشد قبلش چه بوده.
    const existing = await this.prisma.exchangeRate.findUnique({ where: whereKey });

    // جلوگیری از خطای تایپی: نرخِ جدید با نزدیک‌ترین نرخِ قبل و بعد از همین تاریخ (غیر از خودِ همین
    // روز که دارد جایگزین می‌شود) مقایسه می‌شود؛ جهشِ بیش از ۲۵٪ بدونِ تأییدِ صریح ثبت نمی‌شود.
    const neighborSelect = { rateToBase: true, effectiveDate: true } as const;
    const [previousRow, nextRow] = await Promise.all([
      this.prisma.exchangeRate.findFirst({
        where: { marketId, currencyId: dto.currencyId, effectiveDate: { lt: effectiveDate } },
        orderBy: { effectiveDate: 'desc' },
        select: neighborSelect,
      }),
      this.prisma.exchangeRate.findFirst({
        where: { marketId, currencyId: dto.currencyId, effectiveDate: { gt: effectiveDate } },
        orderBy: { effectiveDate: 'asc' },
        select: neighborSelect,
      }),
    ]);
    const jumps = findSuspiciousRateJumps(dto.rateToBase, {
      previous: previousRow && { rate: previousRow.rateToBase, effectiveDate: previousRow.effectiveDate },
      next: nextRow && { rate: nextRow.rateToBase, effectiveDate: nextRow.effectiveDate },
    });
    if (jumps.length > 0 && !dto.confirmLargeChange) {
      throw new ConflictException(describeRateJumps(dto.rateToBase, jumps));
    }

    const rate = await this.prisma.exchangeRate.upsert({
      where: whereKey,
      create: {
        marketId,
        currencyId: dto.currencyId,
        rateToBase: dto.rateToBase,
        effectiveDate,
        createdById: actor.id,
      },
      update: {
        rateToBase: dto.rateToBase,
        createdById: actor.id,
      },
      include: { currency: true },
    });

    await this.auditLog.record({
      action: existing ? 'UPDATE' : 'CREATE',
      entityType: 'ExchangeRate',
      entityId: rate.id,
      marketId,
      userId: actor.id,
      oldData: existing ?? undefined,
      newData: rate,
      reason: jumps.length > 0 ? 'تأییدِ آگاهانهٔ جهشِ بزرگِ نرخ (confirmLargeChange)' : undefined,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return rate;
  }

  // آخرین نرخ ثبت‌شده برای هر ارز (به‌جز ارز پایه که نرخش همیشه ۱ است).
  async getExchangeRates(currentUser: { id: string }, marketId: string) {
    const actor = await this.getActor(currentUser);
    const market = await this.prisma.market.findUnique({
      where: { id: marketId },
    });
    if (!market) throw new NotFoundException('Market not found');
    this.ensureAccess(actor, marketId);

    return this.prisma.exchangeRate.findMany({
      where: { marketId },
      orderBy: [{ currencyId: 'asc' }, { effectiveDate: 'desc' }],
      distinct: ['currencyId'],
      include: { currency: true },
    });
  }

  /**
   * بازسازیِ کاملِ نرخ‌های پایه برای تمام ردیف‌های لاجرا که معادل ارز پایه ثبت نشده‌اند.
   * این متد برای استفاده توسط ادمین در حالت‌های خاص (مثلاً پس از اضافه کردن نرخ‌های جدید) طراحی شده است.
   */
  async backfillBaseCurrency(currentUser: { id: string }, marketId: string) {
    const actor = await this.getActor(currentUser);
    const market = await this.prisma.market.findUnique({
      where: { id: marketId },
      select: { baseCurrencyId: true },
    });
    if (!market) throw new NotFoundException('Market not found');
    if (!market.baseCurrencyId) {
      throw new BadRequestException('ارز پایهٔ مارکت تنظیم نشده است');
    }
    this.ensureAccess(actor, marketId);

    // دریافت تمام ردیف‌های لاجرا که معادل ارز پایه خالی هستند (فقط این بازار)
    const ledgerEntries = await this.prisma.ledgerEntry.findMany({
      where: {
        marketId,
        baseCurrencyAmount: null,
      },
      select: {
        id: true,
        currencyId: true,
        amount: true,
        entryDate: true,
      },
    });

    // برای هر ردیف، نرخ مناسب را حل می‌کنیم
    let updated = 0;
    let skipped = 0;

    for (const entry of ledgerEntries) {
      try {
        const { id, currencyId, amount, entryDate } = entry;

        // ارز پایه است، نرخ 1 است
        if (currencyId === market.baseCurrencyId) {
          const baseCurrencyAmount = amount; // 1 واحد ارز = مقدار اصلی
          await this.prisma.ledgerEntry.update({
            where: { id },
            data: {
              exchangeRate: new Prisma.Decimal(1),
              baseCurrencyAmount,
            },
          });
          updated++;
          continue;
        }

        // حل نرخ برای ارزهای دیگر
        const resolved = await resolveRateToBase(this.prisma, {
          marketId,
          currencyId,
          date: entryDate,
          amount: new Prisma.Decimal(amount),
        });

        await this.prisma.ledgerEntry.update({
          where: { id },
          data: {
            exchangeRate: resolved.exchangeRate,
            baseCurrencyAmount: resolved.baseCurrencyAmount,
          },
        });
        updated++;
      } catch (e) {
        // اگر نرخ برای این ارز در تاریخ تراکنش یافت نشود، ردیف را حذف نکنیم
        // و فقط بشماریم؛ ادمین باید بعداً نرخ مربوطه را تنظیم کند
        skipped++;
      }
    }

    return { updated, skipped };
  }
}
