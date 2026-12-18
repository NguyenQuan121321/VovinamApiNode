import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

function parseStrictNumber(value: unknown): unknown {
  if (typeof value === 'boolean' || value === null || value === undefined) {
    return value === undefined ? undefined : NaN;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? NaN : Number(trimmed);
  }
  return value;
}

export class CreateEvaluationDto {
  @ApiProperty({
    description:
      'StudentProfile being evaluated; must have >= 1 enrolled day in classId for period.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Class UUID for this evaluation (INSTRUCTOR is scoped to own classes).',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiProperty({
    description: 'Evaluation month (YYYY-MM or YYYY-MM-DD); server normalizes to YYYY-MM-01.',
    example: '2026-09-01',
  })
  @IsString()
  @IsNotEmpty()
  period!: string;

  @ApiProperty({
    description: 'Rating in 0..10 (up to 2 decimal places, numeric(4,2)).',
    example: 8.5,
  })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10)
  rating!: number;

  @ApiPropertyOptional({
    description: 'Free-text evaluation comment shown to the student and their parents.',
    example: 'Strong progress on đòn thế; keep the guard up',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class UpdateEvaluationDto {
  @ApiPropertyOptional({
    description: 'Updated class UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Updated evaluation month (YYYY-MM or YYYY-MM-DD); normalized to YYYY-MM-01.',
    example: '2026-09-01',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  period?: string;

  @ApiPropertyOptional({
    description: 'New rating (0..10, up to 2 decimal places).',
    example: 9.25,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10)
  rating?: number;

  @ApiPropertyOptional({ description: 'New comment.', example: 'Guard improved after drills' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class ListEvaluationsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Optional StudentProfile UUID filter; ownership guard applies.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({
    description: 'Optional class UUID filter.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Optional evaluation month filter (YYYY-MM or YYYY-MM-DD).',
    example: '2026-09',
  })
  @IsOptional()
  @IsString()
  period?: string;

  @ApiPropertyOptional({
    description: 'Search by student name/code, class name, or comment.',
    example: 'Thảo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
