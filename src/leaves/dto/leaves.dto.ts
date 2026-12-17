import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { YYYY_MM_PATTERN } from '../../classes/vietnam-time';
import { PageDto } from '../../common/pagination.dto';

export class CreateLeaveRequestDto {
  @ApiProperty({
    description:
      'StudentProfile who will miss the session; ownership guard applies (self/linked child).',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Class whose scheduled session will be missed.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiProperty({
    description: 'TrainingSchedule UUID for the exact session this leave request applies to.',
    example: 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  scheduleId!: string;

  @ApiProperty({ description: 'Reason for the absence.', example: 'School event in the evening' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class UpdateLeaveRequestDto {
  @ApiPropertyOptional({
    description: 'Updated TrainingSchedule UUID (must belong to the same class).',
    example: 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  scheduleId?: string;

  @ApiPropertyOptional({
    description: 'Updated reason for the absence.',
    example: 'Updated reason: family trip',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason?: string;
}

export class ApproveLeaveRequestDto {
  @ApiProperty({
    description: 'Expected record version for optimistic locking (409 on mismatch).',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({
    description: 'Optional approval note.',
    example: 'Approved — study well',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Optional approval reason alias.',
    example: 'Approved',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RejectLeaveRequestDto {
  @ApiProperty({
    description: 'Expected record version for optimistic locking (409 on mismatch).',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({
    description: 'Mandatory reason when rejecting a leave request.',
    example: 'Insufficient supporting details',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class ListLeaveRequestsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by workflow status.',
    enum: ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'],
    example: 'PENDING',
  })
  @IsOptional()
  @IsEnum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'])
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

  @ApiPropertyOptional({
    description: 'Filter by class.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by student.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({
    description: 'Filter by training schedule UUID.',
    example: 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  scheduleId?: string;

  @ApiPropertyOptional({
    description: 'Filter by calendar month YYYY-MM.',
    example: '2026-09',
  })
  @IsOptional()
  @Matches(YYYY_MM_PATTERN)
  month?: string;

  @ApiPropertyOptional({
    description: 'Search by student name/code, class name, or reason.',
    example: 'Thảo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
