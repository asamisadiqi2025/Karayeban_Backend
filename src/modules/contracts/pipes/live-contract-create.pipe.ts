import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

@Injectable()
export class LiveContractCreatePipe implements PipeTransform<Record<string, unknown>, Record<string, unknown>> {
  transform(value: Record<string, unknown>): Record<string, unknown> {
    if (
      value?.securityDepositIsOpeningEntry !== undefined ||
      value?.openingRentPaid !== undefined
    ) {
      throw new BadRequestException(
        'فیلدهای افتتاحیه فقط در POST /contracts/opening مجاز هستند',
      );
    }

    return value;
  }
}
