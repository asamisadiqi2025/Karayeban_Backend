import {
  IsDateString,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
} from 'class-validator';

export class CreateOpeningContractDto {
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

  // امانت قبلاً گرفته‌شده؛ فقط روی قرارداد ثبت می‌شود و حساب/ledger را تغییر نمی‌دهد.
  @IsOptional()
  @IsNumber()
  @IsPositive()
  securityDeposit?: number;

  // مقدار کرایه‌ای که مستأجر تا تاریخ مهاجرت پرداخته است.
  // هیچ حساب یا Ledger را تغییر نمی‌دهد و فقط فاکتورهای گذشته را تسویه می‌کند.
  @IsOptional()
  @IsNumber()
  @IsPositive()
  openingRentPaid?: number;

  @IsOptional()
  @IsUUID()
  marketId?: string;

  @ValidateIf((dto: CreateOpeningContractDto) => dto.meterReadingOnStart !== undefined)
  @IsUUID()
  meterId?: string;

  @ValidateIf((dto: CreateOpeningContractDto) => dto.meterId !== undefined)
  @IsNumber()
  @Min(0)
  meterReadingOnStart?: number;
}
