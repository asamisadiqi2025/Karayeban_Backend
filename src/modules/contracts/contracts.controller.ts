import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ContractsService } from './contracts.service';
import { IDEMPOTENCY_HEADER, parseIdempotencyKey } from '../../common/idempotency/idempotency';
import { RentService } from '../rent/rent.service';
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { ContractQueryDto } from './dto/contract-query.dto';
import { TerminateContractDto } from './dto/terminate-contract.dto';
import { SettleContractDto } from './dto/settle-contract.dto';
import { CancelContractDto } from './dto/cancel-contract.dto';
import { RenewContractDto } from './dto/renew-contract.dto';
import { AdjustContractRentDto } from './dto/adjust-contract-rent.dto';
import { DiscountDebtDto } from './dto/discount-debt.dto';
import { PayContractDebtDto } from './dto/pay-contract-debt.dto';
import { PayFromDepositDto } from './dto/pay-from-deposit.dto';
import { RefundDepositDto } from './dto/refund-deposit.dto';
import { ContractExpiryForecastQueryDto } from './dto/contract-expiry-forecast-query.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Permission } from '../../common/decorators/permission.decorator';
import { extractRequestMeta } from '../../common/audit-log/request-meta.util';
import { CreateOpeningContractDto } from './dto/create-opening-contract.dto';
import { LiveContractCreatePipe } from './pipes/live-contract-create.pipe';

@Controller('contracts')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ContractsController {
  constructor(
    private readonly contractsService: ContractsService,
    private readonly rentService: RentService,
  ) {}

  @Permission('contracts.create')
  @Post('opening')
  @Roles('SUPER_ADMIN', 'ADMIN')
  createOpening(@Req() req: any, @Body() dto: CreateOpeningContractDto) {
    return this.contractsService.createOpening(req.user, dto, extractRequestMeta(req));
  }

  @Permission('contracts.create')
  @Post()
  @Roles('SUPER_ADMIN', 'ADMIN')
  create(
    @Req() req: any,
    @Body(LiveContractCreatePipe) dto: CreateContractDto,
  ) {
    if (
      dto.securityDepositIsOpeningEntry !== undefined ||
      dto.openingRentPaid !== undefined
    ) {
      throw new BadRequestException(
        'فیلدهای افتتاحیه فقط در POST /contracts/opening مجاز هستند',
      );
    }
    return this.contractsService.create(req.user, dto, extractRequestMeta(req));
  }

  @Permission('contracts.view')
  @Get()
  findAll(@Req() req: any, @Query() query: ContractQueryDto) {
    return this.contractsService.findAll(req.user, query);
  }

  // باید قبل از @Get(':id') ثبت شود، وگرنه Nest کلمهٔ "expiry-forecast" را به‌عنوان :id تطبیق می‌دهد.
  @Permission('contracts.view')
  @Get('expiry-forecast')
  getExpiryForecast(@Req() req: any, @Query() query: ContractExpiryForecastQueryDto) {
    return this.contractsService.getExpiryForecast(req.user, query);
  }

  @Permission('contracts.view')
  @Get(':id')
  findOne(@Req() req: any, @Param('id') id: string) {
    return this.contractsService.findOne(req.user, id);
  }

  @Permission('contracts.update')
  @Patch(':id')
  @Roles('SUPER_ADMIN', 'ADMIN')
  update(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: UpdateContractDto,
  ) {
    return this.contractsService.update(req.user, id, dto, extractRequestMeta(req));
  }

@Permission('contracts.cancel')
  @Post(':id/cancel')
  @Roles('SUPER_ADMIN', 'ADMIN')
  cancel(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: CancelContractDto,
  ) {
    return this.contractsService.cancel(req.user, id, dto, extractRequestMeta(req));
  }

  @Permission('contracts.renew')
  @Post(':id/renew')
  @Roles('SUPER_ADMIN', 'ADMIN')
  renew(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: RenewContractDto,
  ) {
    return this.contractsService.renew(req.user, id, dto, extractRequestMeta(req));
  }

  @Permission('contracts.adjust_rent')
  @Post(':id/adjust-rent')
  @Roles('SUPER_ADMIN', 'ADMIN')
  adjustRent(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: AdjustContractRentDto,
  ) {
    return this.rentService.adjustFutureRent(req.user, id, dto, extractRequestMeta(req));
  }

  @Permission('contracts.discount_debt')
  @Post(':id/discount-debt')
  @Roles('SUPER_ADMIN', 'ADMIN')
  discountDebt(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: DiscountDebtDto,
  ) {
    return this.rentService.discountDebt(req.user, id, dto, extractRequestMeta(req));
  }

  @Permission('contracts.terminate')
  @Post(':id/terminate')
  @Roles('SUPER_ADMIN', 'ADMIN')
  terminate(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: TerminateContractDto,
  ) {
    return this.contractsService.terminate(req.user, id, dto, extractRequestMeta(req));
  }

  @Permission('contracts.settle')
  @Post(':id/settle')
  @Roles('SUPER_ADMIN', 'ADMIN')
  settle(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: SettleContractDto,
  ) {
    return this.contractsService.settle(req.user, id, dto, extractRequestMeta(req));
  }

  @Permission('contracts.pay_debt')
  @Post(':id/pay-debt')
  @Roles('SUPER_ADMIN', 'ADMIN', 'ACCOUNTANT')
  payDebt(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: PayContractDebtDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey?: string,
  ) {
    return this.contractsService.payDebt(
      req.user,
      id,
      dto,
      extractRequestMeta(req),
      parseIdempotencyKey(idempotencyKey),
    );
  }

  // خلاصهٔ تسویه: بدهیِ باز (کرایه + برق به تفکیکِ ارز) در برابرِ امانتِ باقی‌مانده — برای صفحهٔ «تسویهٔ حساب».
  @Permission('contracts.view')
  @Get(':id/settlement-summary')
  getSettlementSummary(@Req() req: any, @Param('id') id: string) {
    return this.contractsService.getSettlementSummary(req.user, id);
  }

  // تسویه از محل امانت: مبلغِ کرایه و برق جدا و دستی. اگر امانت کم بود، باقی را مستأجر نقد می‌دهد (pay-debt).
  @Permission('contracts.pay_from_deposit')
  @Post(':id/pay-from-deposit')
  @Roles('SUPER_ADMIN', 'ADMIN', 'ACCOUNTANT')
  payFromDeposit(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: PayFromDepositDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey?: string,
  ) {
    return this.contractsService.payFromDeposit(
      req.user,
      id,
      dto,
      extractRequestMeta(req),
      parseIdempotencyKey(idempotencyKey),
    );
  }

  // برگرداندنِ امانتِ باقی‌مانده به مستأجر (بعد از فسخ/پایان و تسویهٔ کاملِ بدهی).
  @Permission('contracts.refund_deposit')
  @Post(':id/refund-deposit')
  @Roles('SUPER_ADMIN', 'ADMIN')
  refundDeposit(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: RefundDepositDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey?: string,
  ) {
    return this.contractsService.refundDeposit(
      req.user,
      id,
      dto,
      extractRequestMeta(req),
      parseIdempotencyKey(idempotencyKey),
    );
  }
}
