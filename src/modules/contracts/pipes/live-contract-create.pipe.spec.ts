import { BadRequestException } from '@nestjs/common';
import { LiveContractCreatePipe } from './live-contract-create.pipe';

describe('LiveContractCreatePipe', () => {
  it('رد کردنِ payload مهاجرتی روی /contracts قبل از validation دیتیل‌های امانت', () => {
    const pipe = new LiveContractCreatePipe();
    const err = (() => {
      try {
        pipe.transform({
          securityDeposit: 10000,
          openingRentPaid: 15000,
          securityDepositIsOpeningEntry: true,
        });
      } catch (e) {
        return e;
      }
    })();

    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      statusCode: 400,
      message: 'فیلدهای افتتاحیه فقط در POST /contracts/opening مجاز هستند',
    });
  });

  it('پذیرفتن payload قرارداد زنده', () => {
    const pipe = new LiveContractCreatePipe();
    expect(pipe.transform({ securityDeposit: 10000, securityDepositAccountId: 'uuid' })).toEqual({
      securityDeposit: 10000,
      securityDepositAccountId: 'uuid',
    });
  });
});
