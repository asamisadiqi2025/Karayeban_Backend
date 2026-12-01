import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AccountTransactionType,
  InventoryTransactionType,
  ShareholderTransactionType,
} from '@prisma/client';
import { CreateAccountTransactionDto } from '../../modules/accounts/dto/create-account-transaction.dto';
import { CreateOpeningBalanceDto } from '../../modules/accounts/dto/opening-balance.dto';
import { TransferFundsDto } from '../../modules/accounts/dto/transfer-funds.dto';
import { CreateContractDto } from '../../modules/contracts/dto/create-contract.dto';
import { CreateDealerLoanDto } from '../../modules/dealers/dto/create-dealer-loan.dto';
import { CreateDealerRepaymentDto } from '../../modules/dealers/dto/create-dealer-repayment.dto';
import { CreateElectricityPaymentDto } from '../../modules/electricity/dto/create-electricity-payment.dto';
import { CreateExpenseDto } from '../../modules/expenses/dto/create-expense.dto';
import { UpdateExpenseDto } from '../../modules/expenses/dto/update-expense.dto';
import { CreateInventoryTransactionDto } from '../../modules/inventory/dto/create-inventory-transaction.dto';
import { CreateMiscellaneousIncomeDto } from '../../modules/miscellaneous-income/dto/create-miscellaneous-income.dto';
import { UpdateMiscellaneousIncomeDto } from '../../modules/miscellaneous-income/dto/update-miscellaneous-income.dto';
import { CreateRentPaymentDto } from '../../modules/rent/dto/create-rent-payment.dto';
import { CreateShareholderTransactionDto } from '../../modules/shareholders/dto/create-shareholder-transaction.dto';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const OTHER_ID = '223e4567-e89b-12d3-a456-426614174000';

// هر DTOای که exchangeRate اختیاری دارد، بدون این فیلد هم باید معتبر باشد.
const cases: Array<[string, new () => object, Record<string, unknown>]> = [
  ['account transaction', CreateAccountTransactionDto, { type: AccountTransactionType.DEPOSIT, amount: 100 }],
  ['opening balance', CreateOpeningBalanceDto, { amount: 100 }],
  ['fund transfer', TransferFundsDto, { fromAccountId: ID, toAccountId: OTHER_ID, amount: 100 }],
  ['contract', CreateContractDto, { shopId: ID, tenantId: ID, startDate: '2026-01-01', endDate: '2027-01-01', rent: 100, currencyId: ID }],
  ['dealer loan', CreateDealerLoanDto, { dealerId: ID, accountId: ID, amount: 100 }],
  ['dealer repayment', CreateDealerRepaymentDto, { accountId: ID, amount: 100 }],
  ['electricity payment', CreateElectricityPaymentDto, { shopId: ID, tenantId: ID, amount: 100, accountId: ID }],
  ['expense', CreateExpenseDto, { categoryId: ID, amount: 100, accountId: ID }],
  ['expense update', UpdateExpenseDto, {}],
  ['inventory transaction', CreateInventoryTransactionDto, { itemId: ID, type: InventoryTransactionType.ADJUSTMENT, quantity: 1 }],
  ['miscellaneous income', CreateMiscellaneousIncomeDto, { categoryId: ID, amount: 100, accountId: ID }],
  ['miscellaneous income update', UpdateMiscellaneousIncomeDto, {}],
  ['rent payment', CreateRentPaymentDto, { contractId: ID, amount: 100, accountId: ID }],
  ['shareholder transaction', CreateShareholderTransactionDto, { type: ShareholderTransactionType.DEPOSIT, amount: 100, accountId: ID }],
];

describe('exchangeRate is optional on every write DTO', () => {
  it.each(cases)('%s accepts a payload without exchangeRate', async (_name, Dto, payload) => {
    const errors = await validate(plainToInstance(Dto, payload));
    expect(errors).toHaveLength(0);
  });
});
