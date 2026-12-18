import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';
import { YYYY_MM_PATTERN } from '../../classes/vietnam-time';

export class ReportFilterQueryDto {
  @ApiPropertyOptional({
    description: 'Target month in YYYY-MM (defaults to current Vietnam calendar month).',
    example: '2026-12',
  })
  @IsOptional()
  @Matches(YYYY_MM_PATTERN, { message: 'month must be in YYYY-MM format' })
  month?: string;

  @ApiPropertyOptional({
    description: 'Optional ward UUID filter within caller scope.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({
    description: 'Optional club UUID filter within caller scope.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description: 'Optional class UUID filter within caller scope.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class SystemExportQueryDto {
  @ApiPropertyOptional({
    description: 'Optional month filter in YYYY-MM (defaults to current Vietnam calendar month).',
    example: '2026-12',
  })
  @IsOptional()
  @Matches(YYYY_MM_PATTERN, { message: 'month must be in YYYY-MM format' })
  month?: string;
}
