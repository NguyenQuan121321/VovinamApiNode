import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import type { RequestWithRawBody } from '../common/request-raw-body';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { BillingService } from './billing.service';
import { PaymentsService } from './payments.service';
import {
  BatchCreateInvoicesDto,
  ConfirmCashDto,
  CreateInvoiceDto,
  CreateOtherFeesDto,
  ListInvoicesQueryDto,
  ListPaymentsQueryDto,
  PaymentOutcomeDto,
  UpdateInvoiceDto,
} from './dto/billing.dto';

@ApiTags('Billing')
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
}

@ApiExcludeController()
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
