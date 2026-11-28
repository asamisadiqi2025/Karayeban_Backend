import {
  ArrayMaxSize,
  ArrayMinSize,
  Validate,
  ValidateNested,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CreateElectricityBillDto } from './create-electricity-bill.dto';

// فقط مسیر دسته‌ای: برخلاف POST /bills تکی (که previousReading اختیاری است و از
// meter.lastReading خوانده می‌شود)، اینجا حسابدار باید مبنای هر دوره را صریحاً بفرستد.
// روی یک item DTO جداگانه که از CreateElectricityBillDto ارث ببرد قرار نگرفت، چون
// @IsOptionalِ DTO اصلی هم به فرزند منتقل می‌شود و الزام را خنثی می کند.
const hasReading = (bill: CreateElectricityBillDto): boolean =>
  typeof bill?.previousReading === 'number' && Number.isFinite(bill.previousReading);

@ValidatorConstraint({ name: 'bulkBillsRequirePreviousReading', async: false })
export class BulkBillsRequirePreviousReadingConstraint
  implements ValidatorConstraintInterface
{
  validate(bills: CreateElectricityBillDto[]): boolean {
    // آرایه نامعتبر/خالی را خودِ @ArrayMinSize و @ValidateNested بررسی می کنند.
    if (!Array.isArray(bills)) return true;
    return bills.every(hasReading);
  }

  defaultMessage(args: ValidationArguments): string {
    const bills = args.value as CreateElectricityBillDto[];
    const badIndexes = Array.isArray(bills)
      ? bills
          .map((bill, index) => (hasReading(bill) ? null : index))
          .filter((index): index is number => index !== null)
      : [];
    return `previousReading برای تمام بل‌های دسته‌ای الزامی است (ایندکس‌های ناقص: ${badIndexes.join(', ')}) — برای کنتور نو ۰ بفرستید`;
  }
}

// برای یک دور میترخوانی که همزمان چند دوکان را پوشش میدهد — هر آیتم کاملاً مستقل پردازش
// میشود (هرکدام تراکنش خودش را دارد)، پس اگر یکی خطا داشت بقیه ذخیره میشوند؛ نتیجه در
// created/failed برمیگردد. سقف ۱۰ طبق روال واقعی حسابدار (۱۰تا۱۰تا میترخوانی میکند).
export class CreateElectricityBillsBulkDto {
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @Validate(BulkBillsRequirePreviousReadingConstraint)
  @ValidateNested({ each: true })
  @Type(() => CreateElectricityBillDto)
  bills: CreateElectricityBillDto[];
}
