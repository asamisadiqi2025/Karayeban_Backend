import {
  IsBoolean,
  IsDateString,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
} from 'class-validator';

export class CreateContractDto {
  @IsUUID()
  shopId: string;

  @IsUUID()
  tenantId: string;

  @IsOptional()
  @IsUUID()
  guarantorId?: string;

  @IsDateString()
  startDate: string;

  @IsDateString()
  endDate: string;

  @IsNumber()
  @IsPositive()
  rent: number;

  @IsUUID()
  currencyId: string;

  @IsOptional()
  @IsString()
  notes?: string;

  // امانت برای قرارداد زنده — پول همین الان به حساب می‌رود.
  @IsOptional()
  @IsNumber()
  @IsPositive()
  securityDeposit?: number;

  @ValidateIf((dto: CreateContractDto) => !!dto.securityDeposit)
  @IsUUID()
  securityDepositAccountId?: string;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  securityDepositExchangeRate?: number;

  // فقط برای SUPER_ADMIN: ثبت قرارداد زیر یک بازار مشخص.
  @IsOptional()
  @IsUUID()
  marketId?: string;

  // نقطه قرائت کنتور برای قرارداد تازه در یک دورهٔ میترخوانی جاری.
  @ValidateIf((dto: CreateContractDto) => dto.meterReadingOnStart !== undefined)
  @IsUUID()
  meterId?: string;

  @ValidateIf((dto: CreateContractDto) => dto.meterId !== undefined)
  @IsNumber()
  @Min(0)
  meterReadingOnStart?: number;

  // Internal-only compatibility fields used by POST /contracts/opening.
  // POST /contracts rejects these before opening any transaction.
  @IsOptional()
  @IsBoolean()
  securityDepositIsOpeningEntry?: boolean;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  openingRentPaid?: number;
}
//  just a comment for test