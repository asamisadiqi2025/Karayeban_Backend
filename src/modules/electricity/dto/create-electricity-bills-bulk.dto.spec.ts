import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateElectricityBillDto } from './create-electricity-bill.dto';
import { CreateElectricityBillsBulkDto } from './create-electricity-bills-bulk.dto';

const CONTRACT_ID = '123e4567-e89b-12d3-a456-426614174000';

const bill = (overrides: Record<string, unknown> = {}) => ({
  contractId: CONTRACT_ID,
  year: 2026,
  periodNumber: 5,
  previousReading: 100,
  currentReading: 140,
  ...overrides,
});

const validateBulk = (bills: unknown[]) =>
  validate(
    plainToInstance(CreateElectricityBillsBulkDto, { bills }, { excludeExtraneousValues: false }),
  );

describe('CreateElectricityBillsBulkDto', () => {
  it('accepts every bill with an explicit previousReading, including 0', async () => {
    const errors = await validateBulk([bill(), bill({ previousReading: 0, periodNumber: 6 })]);
    expect(errors).toHaveLength(0);
  });

  it('rejects an item without previousReading and reports its index', async () => {
    const errors = await validateBulk([bill(), bill({ previousReading: undefined })]);
    const bulkError = errors.find((e) => e.property === 'bills');
    expect(bulkError).toBeDefined();
    expect(Object.values(bulkError!.constraints ?? {}).join(' ')).toContain('previousReading');
    expect(Object.values(bulkError!.constraints ?? {}).join(' ')).toContain('1');
  });

  it('rejects a non-numeric previousReading', async () => {
    const errors = await validateBulk([bill({ previousReading: '100' })]);
    expect(errors.find((e) => e.property === 'bills')).toBeDefined();
  });

  it('keeps previousReading optional on the single-bill endpoint', async () => {
    const { previousReading: _ignored, ...withoutReading } = bill();
    const errors = await validate(plainToInstance(CreateElectricityBillDto, withoutReading));
    expect(errors).toHaveLength(0);
  });
});
