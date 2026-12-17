import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { PageDto } from '../common/pagination.dto';
import type { RequestWithRawBody } from '../common/request-raw-body';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { BillingService } from './billing.service';
import { PaymentsService } from './payments.service';
import {
  BatchCreateInvoicesDto,
  ConfirmCashDto,
  CreateInvoiceDto,
  CreateOtherFeesDto,
  GenerateMonthlyDto,
  ListInvoicesQueryDto,
  ListPaymentsQueryDto,
  PaymentOutcomeDto,
  RevenueQueryDto,
  UpdateInvoiceDto,
} from './dto/billing.dto';
import {
  CreateDiscountCodeDto,
  TuitionReportQueryDto,
  UpdateBankAccountDto,
  UpdateDiscountCodeDto,
  UpdateTuitionRatesDto,
} from './dto/settings.dto';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  /** Role-scoped list: ADMIN province, MASTER wards, STUDENT own, PARENT linked (plan 7.4). */
  @Get('invoices')
  @Roles('ADMIN', 'MASTER', 'STUDENT', 'PARENT')
  @RequirePermission('invoices', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListInvoicesQueryDto) {
    return this.billing.list(user, query);
  }

  /** Batch tuition issuance for a class and month (API-167, UC-26.13, D4). */
  @Post('invoices/batch')
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('invoices', 'C')
  @HttpCode(200)
  createBatch(@CurrentUser() user: AuthenticatedUser, @Body() dto: BatchCreateInvoicesDto) {
    return this.billing.createBatch(user, dto);
  }

  /** Batch issuance of other fees (uniform, insurance, club fund, etc.; API-190). */
  @Post('invoices/other-fees')
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('invoices', 'C')
  createOtherFees(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOtherFeesDto) {
    return this.billing.createOtherFees(user, dto);
  }

  /** Detail with items; the service answers 404 for instructors (plan 7.4). */
  @Get('invoices/:id')
  @RequirePermission('invoices', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.billing.getById(user, id);
  }

  @Post('invoices')
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('invoices', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateInvoiceDto) {
    return this.billing.create(user, dto);
  }

  @Patch('invoices/:id')
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('invoices', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateInvoiceDto,
  ) {
    return this.billing.update(user, id, dto);
  }

  @Delete('invoices/:id')
  @Roles('ADMIN')
  @RequirePermission('invoices', 'D')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.billing.remove(user, id);
  }

  /** Monthly tuition close, idempotent per (student, period) (plan 7.7). */
  @Post('admin/billing/generate-monthly')
  @Roles('ADMIN')
  @HttpCode(200)
  generateMonthly(@CurrentUser() user: AuthenticatedUser, @Body() dto: GenerateMonthlyDto) {
    return this.billing.generateMonthly(user, dto);
  }

  @Get('admin/reports/revenue')
  @Roles('ADMIN')
  revenue(@CurrentUser() user: AuthenticatedUser, @Query() query: RevenueQueryDto) {
    return this.billing.revenue(user, new Date(query.from), new Date(query.to));
  }

  /** Tuition close report for one period (matrix row 27). */
  @Get('admin/reports/tuition')
  @Roles('ADMIN')
  tuitionReport(@Query() query: TuitionReportQueryDto) {
    return this.billing.tuitionReport(query.month, query.year);
  }

  // ── Admin settings (matrix row 29): tuition rates + receiving bank account ──

  @Get('admin/billing/settings')
  @Roles('ADMIN')
  getSettings() {
    return this.billing.getSettings();
  }

  @Put('admin/billing/settings/tuition-rates')
  @Roles('ADMIN')
  updateTuitionRates(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateTuitionRatesDto) {
    return this.billing.updateTuitionRates(user, dto.rates);
  }

  @Put('admin/billing/settings/bank-account')
  @Roles('ADMIN')
  updateBankAccount(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateBankAccountDto) {
    return this.billing.updateBankAccount(user, dto.bankAccount);
  }

  // ── Discount codes (matrix row 23) ──────────────────────────────────────────

  @Get('discounts')
  @Roles('ADMIN')
  listDiscounts(@Query() query: PageDto) {
    return this.billing.listDiscountCodes(query.page ?? 1, query.limit ?? 20);
  }

  @Post('discounts')
  @Roles('ADMIN')
  createDiscount(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateDiscountCodeDto) {
    return this.billing.createDiscountCode(user, dto);
  }

  @Patch('discounts/:id')
  @Roles('ADMIN')
  updateDiscount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateDiscountCodeDto,
  ) {
    return this.billing.updateDiscountCode(user, id, dto);
  }

  @Delete('discounts/:id')
  @Roles('ADMIN')
  deleteDiscount(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.billing.deleteDiscountCode(user, id);
  }
}

@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Payer initiates a QR payment; ownership guard scopes the invoice (plan 7.3).
   * Instructors are excluded from the money domain entirely (AD-06): they run
   * training, not payments, mirroring their exclusion from invoice reads.
   */
  @Post('payments/qr/:invoiceId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'STUDENT', 'PARENT')
  createQrPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('invoiceId', ParseUuidPipe) invoiceId: string,
  ) {
    return this.payments.createQrPayment(user, invoiceId);
  }

  /**
   * Public gateway webhook (plan 7.5): HMAC-verified against the RAW body; 401
   * on a bad signature, 200 for everything else so the gateway stops retrying.
   * Declared before the parameterized cash route so 'webhook' is not captured
   * as an invoice id.
   */
  @Post('payments/webhook/:provider')
  @HttpCode(200)
  webhook(@Param('provider') provider: string, @Req() req: Request) {
    const raw = (req as RequestWithRawBody).rawBody;
    return this.payments.handleWebhook(provider, req.headers, raw?.toString('utf8') ?? '');
  }

  /** ADMIN cash confirmation (plan 7.5, idempotent via the invoice claim). */
  @Post('payments/:invoiceId/confirm-cash')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @HttpCode(200)
  confirmCash(
    @CurrentUser() user: AuthenticatedUser,
    @Param('invoiceId', ParseUuidPipe) invoiceId: string,
    @Body() dto: ConfirmCashDto,
  ) {
    return this.payments.confirmCash(user, invoiceId, dto.note);
  }

  /** ADMIN refunds/disputes a successful payment. */
  @Patch('payments/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  setOutcome(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: PaymentOutcomeDto,
  ) {
    return this.payments.setOutcome(user, id, dto.status, dto.note);
  }

  /** Payment history of one invoice, scoped by plan 7.3. */
  @Get('payments')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'STUDENT', 'PARENT')
  listForInvoice(@CurrentUser() user: AuthenticatedUser, @Query() query: ListPaymentsQueryDto) {
    return this.payments.listForInvoice(user, query.invoiceId);
  }
}
