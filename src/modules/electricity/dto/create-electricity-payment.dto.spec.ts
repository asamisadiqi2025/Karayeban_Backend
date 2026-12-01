import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PaymentMethod } from '@prisma/client';
import { CreateElectricityPaymentDto } from './create-electricity-payment.dto';

const ID = '123e4567-e89b-12d3-a456-426614174000';

const payment = (overrides: Record<string, unknown> = {}) => ({
  shopId: ID,
  tenantId: ID,
  amount: 100,
  accountId: ID,
  paymentMethod: PaymentMethod.cash,
  ...overrides,
});

const validateDto = (value: Record<string, unknown>) =>
  validate(
    plainToInstance(CreateElectricityPaymentDto, value, {
      excludeExtraneousValues: false,
    }),
  );

describe('CreateElectricityPaymentDto', () => {
  it('accepts a payment without exchangeRate', async () => {
    const errors = await validateDto(payment());
    expect(errors).toHaveLength(0);
  });

  it('rejects a non-positive exchangeRate when it is provided', async () => {
    const errors = await validateDto(payment({ exchangeRate: 0 }));
    const error = errors.find((e) => e.property === 'exchangeRate');
    expect(error).toBeDefined();
  });
});
