import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class CreateBeltExamDto {
  @ApiPropertyOptional({
    description:
      'Human-readable exam code (e.g. EXAM-2026-03); generated as EXAM-<year>-NN when omitted.',
    example: 'EXAM-2026-03',
  })
  @IsOptional()
  @IsString()
  @Length(4, 30)
  code?: string;

  @ApiProperty({ description: 'Exam title.', example: 'Kỳ thi thăng đai vàng — tháng 3' })
  @IsString()
  @Length(2, 150)
  title!: string;

  @ApiProperty({ description: 'Exam date (ISO 8601).', example: '2026-03-28' })
  @IsDateString()
  examDate!: string;

  @ApiPropertyOptional({ description: 'Exam start time HH:mm (VN).', example: '08:00' })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'startTime must be HH:mm' })
  startTime?: string;

  @ApiPropertyOptional({ description: 'Exam venue.', example: 'Nhà thi đấu Q.1' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({
    description: 'BeltRank id the exam promotes to (must be an active rank).',
    example: 4,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  targetRankId?: number;

  @ApiPropertyOptional({
    description: 'Alias of targetRankId (BA rankId).',
    example: 4,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rankId?: number;

  @ApiPropertyOptional({
    description: 'Exam fee in VND (integer, defaults to 0).',
    example: 150000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  feeAmount?: number;

  @ApiPropertyOptional({ description: 'Alias of feeAmount (BA fee).', example: 150000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  fee?: number;

  @ApiPropertyOptional({
    description: 'Maximum number of active registrations/candidates; omit for unbounded.',
    example: 40,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  capacity?: number;

  @ApiPropertyOptional({
    description:
      'Registration deadline (ISO 8601); must not be after the exam date. Defaults to examDate when omitted.',
    example: '2026-03-20',
  })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string;

  @ApiPropertyOptional({
    description: 'Organizing Province UUID.',
    example: '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({
    description: 'Organizing Ward UUID.',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({
    description: 'Host Club UUID.',
    example: '8f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  hostClubId?: string;

  @ApiPropertyOptional({
    description: 'Exam scope level.',
    enum: ['PROVINCE', 'WARD', 'CLUB'],
    example: 'WARD',
  })
  @IsOptional()
  @IsIn(['PROVINCE', 'WARD', 'CLUB'])
  examScope?: 'PROVINCE' | 'WARD' | 'CLUB';

  @ApiPropertyOptional({
    description: 'Textual rank range covered by the exam.',
    example: 'LAM_1..VANG_3',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  rankRange?: string;

  @ApiPropertyOptional({
    description: 'Examiner user ids (array of UUID strings or comma-separated string).',
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
  })
  @IsOptional()
  examinerIds?: string | string[];
}

export class UpdateBeltExamDto {
  @ApiPropertyOptional({ description: 'Exam code.', example: 'EXAM-2026-03' })
  @IsOptional()
  @IsString()
  @Length(4, 30)
  code?: string;

  @ApiPropertyOptional({ description: 'Exam title.', example: 'Kỳ thi thăng đai vàng — tháng 3' })
  @IsOptional()
  @IsString()
  @Length(2, 150)
  title?: string;

  @ApiPropertyOptional({ description: 'Exam date (ISO 8601).', example: '2026-03-28' })
  @IsOptional()
  @IsDateString()
  examDate?: string;

  @ApiPropertyOptional({ description: 'Exam start time HH:mm (VN).', example: '08:00' })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'startTime must be HH:mm' })
  startTime?: string;

  @ApiPropertyOptional({ description: 'Exam venue.', example: 'Nhà thi đấu Q.1' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({
    description: 'BeltRank id the exam promotes to (must be an active rank).',
    example: 4,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  targetRankId?: number;

  @ApiPropertyOptional({
    description: 'Alias of targetRankId (BA rankId).',
    example: 4,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rankId?: number;

  @ApiPropertyOptional({ description: 'Exam fee in VND (integer).', example: 150000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  feeAmount?: number;

  @ApiPropertyOptional({ description: 'Alias of feeAmount (BA fee).', example: 150000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  fee?: number;

  @ApiPropertyOptional({
    description: 'Maximum number of active registrations/candidates.',
    example: 40,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  capacity?: number;

  @ApiPropertyOptional({
    description: 'Registration deadline (ISO 8601); must not be after the exam date.',
    example: '2026-03-20',
  })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string;

  @ApiPropertyOptional({
    description:
      'Lifecycle: DRAFT → OPEN → CLOSED → COMPLETED, or CANCELLED. Registration requires OPEN.',
    enum: ['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED'],
    example: 'OPEN',
  })
  @IsOptional()
  @IsIn(['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED'])
  status?: 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';

  @ApiPropertyOptional({ description: 'Organizing Province UUID.' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({ description: 'Organizing Ward UUID.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Host Club UUID.' })
  @IsOptional()
  @IsUUID()
  hostClubId?: string;

  @ApiPropertyOptional({
    description: 'Exam scope level.',
    enum: ['PROVINCE', 'WARD', 'CLUB'],
  })
  @IsOptional()
  @IsIn(['PROVINCE', 'WARD', 'CLUB'])
  examScope?: 'PROVINCE' | 'WARD' | 'CLUB';

  @ApiPropertyOptional({ description: 'Textual rank range covered by the exam.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  rankRange?: string;

  @ApiPropertyOptional({
    description: 'Examiner user ids (array of UUID strings or comma-separated string).',
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
  })
  @IsOptional()
  examinerIds?: string | string[];
}

export class ListExamsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by lifecycle status or v20 approval status.',
    enum: ['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED', 'PENDING', 'APPROVED', 'REJECTED'],
    example: 'OPEN',
  })
  @IsOptional()
  @IsIn(['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED', 'PENDING', 'APPROVED', 'REJECTED'])
  status?:
    'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED' | 'PENDING' | 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({
    description: 'Filter by v20 approval status.',
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
    example: 'APPROVED',
  })
  @IsOptional()
  @IsIn(['PENDING', 'APPROVED', 'REJECTED'])
  approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({ description: 'Filter by Province UUID.' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({ description: 'Filter by Ward UUID.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Filter by host Club UUID.' })
  @IsOptional()
  @IsUUID()
  hostClubId?: string;

  @ApiPropertyOptional({
    description: 'Filter by exam scope.',
    enum: ['PROVINCE', 'WARD', 'CLUB'],
  })
  @IsOptional()
  @IsIn(['PROVINCE', 'WARD', 'CLUB'])
  examScope?: 'PROVINCE' | 'WARD' | 'CLUB';

  @ApiPropertyOptional({ description: 'Search by code, title, or location.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class ApproveBeltExamDto {
  @ApiProperty({ description: 'Optimistic-lock version seen by the reviewer.', example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({ description: 'Optional approval note.', example: 'Approved' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ description: 'Optional approval note alias.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RejectBeltExamDto {
  @ApiProperty({ description: 'Optimistic-lock version seen by the reviewer.', example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({ description: 'Mandatory rejection reason.', example: 'Hồ sơ chưa đủ điều kiện' })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class UnlockBeltExamResultsDto {
  @ApiProperty({
    description: 'Mandatory reason for reopening locked exam results (ADMIN only).',
    example: 'Phúc khảo và cập nhật lại điểm đối kháng',
  })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class ListExamCandidatesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by candidate approval state.',
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
  })
  @IsOptional()
  @IsIn(['PENDING', 'APPROVED', 'REJECTED'])
  approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({ description: 'Filter by candidate Club UUID.' })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({ description: 'Filter by guest candidate source Ward UUID.' })
  @IsOptional()
  @IsUUID()
  sourceWardId?: string;

  @ApiPropertyOptional({ description: 'Search by student name or studentCode.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class AddExamCandidatesDto {
  @ApiProperty({
    description: 'StudentProfile UUIDs to add to the exam candidate list.',
    type: [String],
    example: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  studentIds!: string[];

  @ApiPropertyOptional({
    description: 'Override target BeltRank id (defaults to exam targetRankId).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  targetRankId?: number;

  @ApiPropertyOptional({ description: 'Alias of targetRankId.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rankId?: number;

  @ApiPropertyOptional({ description: 'Override exam fee in VND (defaults to exam feeAmount).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  fee?: number;
}

export class ReviewExamCandidatesDto {
  @ApiProperty({
    description: 'ExamCandidate UUIDs to approve or reject.',
    type: [String],
    example: ['a1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  candidateIds!: string[];

  @ApiProperty({
    description: 'Guest candidate review decision.',
    enum: ['APPROVED', 'REJECTED'],
    example: 'APPROVED',
  })
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({
    description: 'Decision reason (required on REJECTED).',
    example: 'Đủ điều kiện tham dự',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RegisterExamDto {
  @ApiProperty({
    description:
      'The student to register; must pass the ownership guard (self for STUDENT, verified link for PARENT).',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;
}

export class ExamResultDto {
  @ApiProperty({
    description:
      'RESULT_PASS promotes the student to the exam target rank; RESULT_FAIL leaves the belt unchanged.',
    enum: ['RESULT_PASS', 'RESULT_FAIL'],
    example: 'RESULT_PASS',
  })
  @IsIn(['RESULT_PASS', 'RESULT_FAIL'])
  status!: 'RESULT_PASS' | 'RESULT_FAIL';

  @ApiPropertyOptional({
    description: 'Examiner note recorded with the result.',
    example: 'Good spirit; polish đòn thế 5',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  resultNote?: string;

  @ApiPropertyOptional({
    description:
      'ADMIN only: attribute the result to another examiner (user id). Defaults to the caller.',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  examinerId?: string;
}

/** Belt history (matrix row 17): registrations of one student, guard 7.3 scoped. */
export class ListExamRegistrationsQueryDto extends PageDto {
  @ApiProperty({
    description: 'StudentProfile whose exam history to list; ownership guard applies.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;
}
