import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class ListTuitionReliefsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by class UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by student UUID.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({
    description: 'Filter by review status.',
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
    example: 'PENDING',
  })
  @IsOptional()
  @IsEnum(['PENDING', 'APPROVED', 'REJECTED'])
  status?: 'PENDING' | 'APPROVED' | 'REJECTED';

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
    description: 'Case-insensitive search by reason, student name/code, or class name.',
    example: 'hoàn cảnh',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreateTuitionReliefDto {
  @ApiProperty({
    description: 'StudentProfile UUID receiving the relief.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Class UUID where the student is enrolled during `period`.',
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
    description:
      'Relief kind: EXEMPTION requires percent = 100; REDUCTION requires 0 < percent < 100.',
    enum: ['REDUCTION', 'EXEMPTION'],
    example: 'REDUCTION',
  })
  @IsEnum(['REDUCTION', 'EXEMPTION'])
  reliefType!: 'REDUCTION' | 'EXEMPTION';

  @ApiProperty({
    description: 'Discount percent (0..100, up to 2 decimal places).',
    example: 25,
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  percent!: number;

  @ApiProperty({
    description: 'Justification for the tuition relief proposal.',
    example: 'Học sinh thuộc diện gia đình chính sách',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class ApproveTuitionReliefDto {
  @ApiProperty({
    description: 'Optimistic-lock version seen before approving.',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({
    description: 'Optional approval note.',
    example: 'Đã xác minh hồ sơ',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RejectTuitionReliefDto {
  @ApiProperty({
    description: 'Optimistic-lock version seen before rejecting.',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({
    description: 'Mandatory reason for rejecting the relief proposal.',
    example: 'Hồ sơ chưa đủ điều kiện',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}
