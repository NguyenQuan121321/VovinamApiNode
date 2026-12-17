import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';
import { MAX_MONEY_AMOUNT } from '../money';

export class ListTuitionRatesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by class UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by rate lifecycle status.',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';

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
    description: 'Case-insensitive search by rate name or class name.',
    example: 'Cơ bản',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreateTuitionRateDto {
  @ApiProperty({
    description: 'Class UUID this tuition rate applies to.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiPropertyOptional({
    description: 'Human-readable label for the rate.',
    example: 'Học phí tháng 10/2026',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiProperty({
    description: 'Billing period (`YYYY-MM` or `YYYY-MM-DD`); normalized to YYYY-MM-01.',
    example: '2026-10-01',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  period!: string;

  @ApiProperty({
    description: 'Monthly tuition amount in VND (integer >= 0).',
    example: 400000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY_AMOUNT)
  amount!: number;

  @ApiPropertyOptional({
    description: 'Rate status (at most one ACTIVE rate per class and month). Defaults to ACTIVE.',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}

export class UpdateTuitionRateDto {
  @ApiPropertyOptional({
    description: 'Target class UUID (cannot change once referenced by invoices).',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Updated rate label.',
    example: 'Học phí tháng 10/2026 — Điều chỉnh',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    description:
      'Updated billing period (`YYYY-MM` or `YYYY-MM-DD`); cannot change once referenced by invoices.',
    example: '2026-11-01',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  period?: string;

  @ApiPropertyOptional({
    description: 'Updated monthly amount in VND (integer >= 0).',
    example: 450000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY_AMOUNT)
  amount?: number;

  @ApiPropertyOptional({
    description: 'Updated rate status.',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'PAUSED',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}
