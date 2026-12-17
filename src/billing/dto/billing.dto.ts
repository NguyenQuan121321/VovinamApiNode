import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';
import { MAX_MONEY_AMOUNT } from '../money';

export class CreateInvoiceItemDto {
  @ApiProperty({ description: 'Line item description.', example: 'Tuition for September 2026' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  description!: string;

  @ApiProperty({ description: 'Quantity (1..1000).', example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;

  @ApiProperty({
    description:
      'Unit price in VND (integer). Each quantity × unitAmount and the invoice subtotal must not exceed 2147483647 VND; exceeding either bound returns 400.',
    example: 400000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  unitAmount!: number;
}

export class CreateInvoiceDto {
  @ApiProperty({
    description: 'StudentProfile id the invoice is issued to.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiPropertyOptional({
    description:
      'Invoice type. Required for manual line-item invoices; defaults to TUITION when classId/period are provided.',
    enum: ['TUITION', 'EXAM_FEE', 'UNIFORM', 'INSURANCE', 'CLUB_FUND', 'OTHER'],
    example: 'TUITION',
  })
  @IsOptional()
  @IsEnum(['TUITION', 'EXAM_FEE', 'UNIFORM', 'INSURANCE', 'CLUB_FUND', 'OTHER'])
  type?: 'TUITION' | 'EXAM_FEE' | 'UNIFORM' | 'INSURANCE' | 'CLUB_FUND' | 'OTHER';

  @ApiPropertyOptional({
    description: 'Class UUID for v20 server-priced TUITION invoices.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description:
      'Billing period (`YYYY-MM` or `YYYY-MM-DD`, normalized to month-start) for v20 TUITION invoices.',
    example: '2026-10-01',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  period?: string;

  @ApiPropertyOptional({
    description:
      'Line items (1..50) for manual non-class invoices. Forbidden when classId/period are supplied.',
    type: CreateInvoiceItemDto,
    isArray: true,
    maxItems: 50,
  })
  @IsOptional()
  @Type(() => CreateInvoiceItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  items?: CreateInvoiceItemDto[];

  @ApiPropertyOptional({
    description:
      'Manual discount in VND for legacy line-item invoices; forbidden on v20 server-priced invoices.',
    example: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  discount?: number;

  @ApiPropertyOptional({
    description: 'Payment due date (ISO 8601); defaults to 14 days from now.',
    example: '2026-10-15',
  })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional({
    description: 'Free-text note shown on the invoice.',
    example: 'New club uniform',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Legacy billing period month (1..12) for classless TUITION invoices.',
    example: 9,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  periodMonth?: number;

  @ApiPropertyOptional({
    description: 'Legacy billing period year (2000..2100) for classless TUITION invoices.',
    example: 2026,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  periodYear?: number;

  @ApiPropertyOptional({
    description:
      'Active discount code resolved at creation time for legacy manual invoices; forbidden on v20 TUITION invoices.',
    example: 'TET2026',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  discountCode?: string;

  @ApiPropertyOptional({
    description:
      'ADMIN-only override of base tuition amount (VND). Must be paired with priceOverrideReason.',
    example: 300000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY_AMOUNT)
  adjustedBaseAmount?: number;

  @ApiPropertyOptional({
    description: 'Mandatory explanation when adjustedBaseAmount is provided (ADMIN-only).',
    example: 'Mid-month prorated adjustment',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  priceOverrideReason?: string;
}

export class ListInvoicesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by payment status.',
    enum: ['UNPAID', 'PAID', 'OVERDUE', 'CANCELLED', 'REFUNDED', 'WAIVED'],
    example: 'UNPAID',
  })
  @IsOptional()
  @IsEnum(['UNPAID', 'PAID', 'OVERDUE', 'CANCELLED', 'REFUNDED', 'WAIVED'])
  status?: 'UNPAID' | 'PAID' | 'OVERDUE' | 'CANCELLED' | 'REFUNDED' | 'WAIVED';

  @ApiPropertyOptional({
    description: 'Filter by invoice type.',
    enum: ['TUITION', 'EXAM_FEE', 'UNIFORM', 'INSURANCE', 'CLUB_FUND', 'OTHER'],
    example: 'TUITION',
  })
  @IsOptional()
  @IsEnum(['TUITION', 'EXAM_FEE', 'UNIFORM', 'INSURANCE', 'CLUB_FUND', 'OTHER'])
  type?: 'TUITION' | 'EXAM_FEE' | 'UNIFORM' | 'INSURANCE' | 'CLUB_FUND' | 'OTHER';

  @ApiPropertyOptional({
    description: 'Filter by student UUID (scoped to caller access).',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({
    description: 'Filter by class UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by billing period (`YYYY-MM` or `YYYY-MM-DD`, normalized to month-start).',
    example: '2026-10',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  period?: string;

  @ApiPropertyOptional({
    description: 'Alias of `period` (`YYYY-MM` or `YYYY-MM-DD`).',
    example: '2026-10',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  month?: string;

  @ApiPropertyOptional({
    description:
      'Case-insensitive search by invoice code, title, note, student name/code, or class name.',
    example: 'INV-2026',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class BatchCreateInvoicesDto {
  @ApiProperty({
    description: 'Target class UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiProperty({
    description: 'Billing period (`YYYY-MM` or `YYYY-MM-DD`), normalized to YYYY-MM-01.',
    example: '2026-10-01',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  period!: string;

  @ApiProperty({
    description: 'Payment due date (ISO 8601).',
    example: '2026-10-10',
  })
  @IsDateString()
  dueDate!: string;

  @ApiPropertyOptional({
    description:
      'Optional list of student UUIDs; when omitted, targets all ACTIVE students enrolled in the class during `period`.',
    type: String,
    isArray: true,
    maxItems: 200,
    example: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'],
  })
  @IsOptional()
  @Type(() => String)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  studentIds?: string[];

  @ApiPropertyOptional({
    description:
      'ADMIN-only override of base tuition amount (VND). Must be paired with priceOverrideReason.',
    example: 350000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY_AMOUNT)
  adjustedBaseAmount?: number;

  @ApiPropertyOptional({
    description: 'Mandatory explanation when adjustedBaseAmount is provided (ADMIN-only).',
    example: 'Holiday month discount for the whole class',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  priceOverrideReason?: string;

  @ApiPropertyOptional({
    description: 'Optional free-text note attached to the created invoices.',
    example: 'October 2026 tuition',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateOtherFeesDto {
  @ApiProperty({
    description: 'Fee title displayed to students (2..150 characters).',
    example: 'Đồng phục Vovinam 2026',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  title!: string;

  @ApiProperty({
    description: 'Non-tuition fee category.',
    enum: ['UNIFORM', 'INSURANCE', 'CLUB_FUND', 'EXAM_FEE', 'OTHER'],
    example: 'UNIFORM',
  })
  @IsEnum(['UNIFORM', 'INSURANCE', 'CLUB_FUND', 'EXAM_FEE', 'OTHER'])
  feeType!: 'UNIFORM' | 'INSURANCE' | 'CLUB_FUND' | 'EXAM_FEE' | 'OTHER';

  @ApiProperty({
    description: 'Fee amount per student in VND (integer > 0).',
    example: 350000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_MONEY_AMOUNT)
  amount!: number;

  @ApiPropertyOptional({
    description: 'Optional period (`YYYY-MM` or `YYYY-MM-DD`, normalized to month-start).',
    example: '2026-12',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  period?: string;

  @ApiProperty({
    description: 'Payment due date (ISO 8601).',
    example: '2026-12-25',
  })
  @IsDateString()
  dueDate!: string;

  @ApiPropertyOptional({
    description: 'Class UUID to bill all active enrolled students (or filter `studentIds`).',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Explicit list of target student UUIDs.',
    type: String,
    isArray: true,
    maxItems: 200,
    example: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'],
  })
  @IsOptional()
  @Type(() => String)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  studentIds?: string[];

  @ApiPropertyOptional({
    description: 'Optional fee note (e.g., uniform size or instructions).',
    example: 'Size M',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateInvoiceDto {
  @ApiPropertyOptional({
    description: 'Updated payment due date (ISO 8601).',
    example: '2026-10-20',
  })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional({
    description:
      'ADMIN-only override of base tuition amount (VND), or null to clear an existing override. Must be paired with priceOverrideReason.',
    type: Number,
    example: 300000,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY_AMOUNT)
  adjustedBaseAmount?: number | null;

  @ApiPropertyOptional({
    description:
      'Mandatory explanation when adjustedBaseAmount is set, or null when clearing the override.',
    type: String,
    example: 'Approved late-join proration',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  priceOverrideReason?: string | null;

  @ApiPropertyOptional({
    description: 'Updated invoice note.',
    type: String,
    example: 'Adjusted due date',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    description:
      'Explicitly trigger server-side re-pricing from current active tuition rate and approved relief (true by default for v20 TUITION invoices).',
    example: true,
  })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  reprice?: boolean;
}

export class GenerateMonthlyDto {
  @ApiProperty({ description: 'Billing period month (1..12).', example: 9 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @ApiProperty({ description: 'Billing period year (2000..2100).', example: 2026 })
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year!: number;

  @ApiProperty({
    description: 'Classes to close tuition for; every class needs a configured tuition rate.',
    type: String,
    isArray: true,
    maxItems: 50,
    example: ['9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'],
  })
  @Type(() => String)
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  classIds!: string[];
}

export class ConfirmCashDto {
  @ApiPropertyOptional({
    description: 'Note recorded with the cash payment (who paid, receipt number, ...).',
    example: 'Cash at dojo, receipt #014',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class PaymentOutcomeDto {
  @ApiProperty({
    description:
      'REFUNDED records an externally completed refund; this API does not initiate a bank transfer. SUCCESS or DISPUTED receipts may be refunded. Only SUCCESS receipts may be marked DISPUTED.',
    enum: ['REFUNDED', 'DISPUTED'],
    example: 'REFUNDED',
  })
  @IsEnum(['REFUNDED', 'DISPUTED'])
  status!: 'REFUNDED' | 'DISPUTED';

  @ApiPropertyOptional({
    description: 'Reason recorded in the audit trail.',
    example: 'Wrong transfer, refunded in person',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListPaymentsQueryDto {
  @ApiProperty({
    description: 'Invoice id whose payment history to list; ownership guard applies.',
    example: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  })
  @IsUUID()
  invoiceId!: string;
}

export class RevenueQueryDto {
  @ApiProperty({
    description: 'Revenue window start (ISO 8601 date, inclusive).',
    example: '2026-09-01',
  })
  @IsDateString()
  from!: string;

  @ApiProperty({
    description: 'Revenue window end (ISO 8601 date, inclusive).',
    example: '2026-09-30',
  })
  @IsDateString()
  to!: string;
}
