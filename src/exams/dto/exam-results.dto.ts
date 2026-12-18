import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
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

export class ListExamResultsQueryDto extends PageDto {
  @ApiPropertyOptional({ description: 'Filter by BeltExam UUID.' })
  @IsOptional()
  @IsUUID()
  examId?: string;

  @ApiPropertyOptional({ description: 'Filter by StudentProfile UUID.' })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({ description: 'Filter by Class UUID.' })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by result workflow state.',
    enum: ['PENDING', 'PASS', 'FAIL', 'REJECTED'],
  })
  @IsOptional()
  @IsIn(['PENDING', 'PASS', 'FAIL', 'REJECTED'])
  status?: 'PENDING' | 'PASS' | 'FAIL' | 'REJECTED';

  @ApiPropertyOptional({ description: 'Search by student name, studentCode, class name, or note.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreateExamResultDto {
  @ApiProperty({ description: 'BeltExam UUID.', example: 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d' })
  @IsUUID()
  examId!: string;

  @ApiProperty({
    description: 'StudentProfile UUID.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Class UUID where student was enrolled on examDate.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiPropertyOptional({
    description: 'Optional approved PromotionProposal UUID matching (student, class, targetRank).',
  })
  @IsOptional()
  @IsUUID()
  proposalId?: string;

  @ApiProperty({ description: 'Quyen score (finite, >= 0).', example: 8.5 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  quyenScore!: number;

  @ApiProperty({ description: 'Theory & fitness score (finite, >= 0).', example: 8.0 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  theoryFitnessScore!: number;

  @ApiProperty({ description: 'Basic technique score (finite, >= 0).', example: 8.5 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  basicScore!: number;

  @ApiProperty({ description: 'Sparring score (finite, >= 0).', example: 7.5 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  sparringScore!: number;

  @ApiPropertyOptional({ description: 'Examiner note.', example: 'Good technique' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateExamResultDto {
  @ApiPropertyOptional({ description: 'Updated Class UUID.' })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({ description: 'Updated approved PromotionProposal UUID.' })
  @IsOptional()
  @IsUUID()
  proposalId?: string;

  @ApiPropertyOptional({ description: 'Quyen score (finite, >= 0).' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  quyenScore?: number;

  @ApiPropertyOptional({ description: 'Theory & fitness score (finite, >= 0).' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  theoryFitnessScore?: number;

  @ApiPropertyOptional({ description: 'Basic technique score (finite, >= 0).' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  basicScore?: number;

  @ApiPropertyOptional({ description: 'Sparring score (finite, >= 0).' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  sparringScore?: number;

  @ApiPropertyOptional({ description: 'Examiner note.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ApproveExamResultDto {
  @ApiProperty({
    description:
      'Official decision: PASS awards belt history & promotes rank (unless stale); FAIL leaves rank unchanged.',
    enum: ['PASS', 'FAIL'],
    example: 'PASS',
  })
  @IsIn(['PASS', 'FAIL'])
  outcome!: 'PASS' | 'FAIL';

  @ApiProperty({ description: 'Optimistic-lock version seen by the ADMIN reviewer.', example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({ description: 'Decision reason (mandatory when outcome is FAIL).' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RejectExamResultDto {
  @ApiProperty({ description: 'Optimistic-lock version seen by the ADMIN reviewer.', example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({
    description:
      'Mandatory rejection reason. REJECTED is final and non-re-enterable for (examId, studentId).',
    example: 'Sai đối tượng dự thi',
  })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class ImportExamResultRowDto {
  @ApiProperty({ description: 'Student business code (e.g. VS-A7K2M9Q4).', example: 'VS-A7K2M9Q4' })
  @IsString()
  @MaxLength(32)
  studentCode!: string;

  @ApiProperty({ description: 'Quyen score (finite, >= 0).', example: 8.5 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  quyenScore!: number;

  @ApiProperty({ description: 'Theory & fitness score (finite, >= 0).', example: 8.0 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  theoryFitnessScore!: number;

  @ApiProperty({ description: 'Basic technique score (finite, >= 0).', example: 8.5 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  basicScore!: number;

  @ApiProperty({ description: 'Sparring score (finite, >= 0).', example: 8.0 })
  @Transform(({ value }: { value: unknown }) => parseStrictNumber(value))
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  sparringScore!: number;

  @ApiPropertyOptional({ description: 'Optional note.', example: 'Đạt yêu cầu' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Optional Class UUID when student is enrolled in multiple classes on examDate.',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({ description: 'Optional approved PromotionProposal UUID.' })
  @IsOptional()
  @IsUUID()
  proposalId?: string;
}

export class ImportExamResultsDto {
  @ApiProperty({
    description: 'Target BeltExam UUID.',
    example: 'd4e5f6a7-5555-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  examId!: string;

  @ApiPropertyOptional({
    description: 'Parsed score rows to import.',
    type: [ImportExamResultRowDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportExamResultRowDto)
  rows?: ImportExamResultRowDto[];

  @ApiPropertyOptional({
    description: 'Raw UTF-8 CSV content (BOM tolerated) when uploading CSV text directly.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500_000)
  csv?: string;
}
