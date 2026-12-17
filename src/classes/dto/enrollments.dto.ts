import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';
import { ISO_DATE_PATTERN } from '../vietnam-time';

export class CreateEnrollmentDto {
  @ApiProperty({
    description: 'StudentProfile id to enroll (must be an ACTIVE profile).',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Class id to enroll into (must be an ACTIVE class with free capacity).',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiPropertyOptional({
    description: 'Local Vietnam enrollment start date YYYY-MM-DD (defaults to today).',
    example: '2026-12-17',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  joinedOn?: string;

  @ApiPropertyOptional({
    description: 'Alias for joinedOn (YYYY-MM-DD).',
    example: '2026-12-17',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  joinedAt?: string;
}

export class UpdateEnrollmentDto {
  @ApiProperty({
    description: 'Last-day-excluded end date YYYY-MM-DD (must be strictly after joinedOn).',
    example: '2027-01-15',
  })
  @Matches(ISO_DATE_PATTERN)
  leftOn!: string;
}

export class CancelEnrollmentQueryDto {
  @ApiProperty({
    description: 'Required reason for cancelling an unused future enrollment.',
    example: 'Student switched schedule before start date',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 500)
  reason!: string;
}

export class ListEnrollmentsQueryDto extends PageDto {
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
    description: 'Filter by club.',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description: 'Filter by ward.',
    example: '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({
    description: 'Filter by derived enrollment lifecycle status.',
    enum: ['UPCOMING', 'ACTIVE', 'LEFT', 'CANCELLED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['UPCOMING', 'ACTIVE', 'LEFT', 'CANCELLED'])
  status?: 'UPCOMING' | 'ACTIVE' | 'LEFT' | 'CANCELLED';
}

export class BatchTransferEnrollmentsDto {
  @ApiProperty({
    description: 'Destination ACTIVE class id.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  targetClassId!: string;

  @ApiProperty({
    description: 'Enrollment ids (NOT student ids) to transfer atomically.',
    example: ['a1b2c3d4-2222-4bad-9bdd-2b0d7b3dcb6d'],
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  ids!: string[];

  @ApiProperty({
    description: 'Transfer effective date YYYY-MM-DD (closes old and opens new on this date).',
    example: '2026-12-20',
  })
  @Matches(ISO_DATE_PATTERN)
  effectiveDate!: string;
}
