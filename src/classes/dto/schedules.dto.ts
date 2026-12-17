import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';
import { HH_MM_PATTERN } from '../time';
import { ISO_DATE_PATTERN, YYYY_MM_PATTERN } from '../vietnam-time';

export class CreateTrainingScheduleDto {
  @ApiProperty({
    description: 'Class id (must be an ACTIVE class).',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiProperty({
    description: 'Vietnam local calendar date YYYY-MM-DD.',
    example: '2026-12-21',
  })
  @Matches(ISO_DATE_PATTERN)
  sessionDate!: string;

  @ApiProperty({ description: 'Start time HH:mm in Vietnam time (24h).', example: '18:00' })
  @Matches(HH_MM_PATTERN)
  startTime!: string;

  @ApiProperty({ description: 'End time HH:mm in Vietnam time (24h).', example: '19:30' })
  @Matches(HH_MM_PATTERN)
  endTime!: string;

  @ApiPropertyOptional({
    description: 'Venue id (defaults to the class defaultVenueId).',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  venueId?: string;

  @ApiPropertyOptional({
    description: 'Initial schedule status (defaults to SCHEDULED).',
    enum: ['SCHEDULED', 'COMPLETED', 'CANCELLED'],
    example: 'SCHEDULED',
  })
  @IsOptional()
  @IsEnum(['SCHEDULED', 'COMPLETED', 'CANCELLED'])
  status?: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';

  @ApiPropertyOptional({
    description: 'Optional weekly recurrence count (1..16 weeks, UC-16.13).',
    example: 4,
    minimum: 1,
    maximum: 16,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(16)
  repeatWeeks?: number;
}

export class UpdateTrainingScheduleDto {
  @ApiPropertyOptional({
    description: 'Vietnam local calendar date YYYY-MM-DD.',
    example: '2026-12-22',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  sessionDate?: string;

  @ApiPropertyOptional({ description: 'Start time HH:mm in Vietnam time (24h).', example: '18:30' })
  @IsOptional()
  @Matches(HH_MM_PATTERN)
  startTime?: string;

  @ApiPropertyOptional({ description: 'End time HH:mm in Vietnam time (24h).', example: '20:00' })
  @IsOptional()
  @Matches(HH_MM_PATTERN)
  endTime?: string;

  @ApiPropertyOptional({
    description: 'Venue id (must be ACTIVE and in the same province).',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  venueId?: string;

  @ApiPropertyOptional({
    description: 'Schedule status.',
    enum: ['SCHEDULED', 'COMPLETED', 'CANCELLED'],
    example: 'CANCELLED',
  })
  @IsOptional()
  @IsEnum(['SCHEDULED', 'COMPLETED', 'CANCELLED'])
  status?: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
}

export class ListSchedulesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by class id.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by club id.',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description: 'Filter by venue id.',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  venueId?: string;

  @ApiPropertyOptional({
    description: 'Filter by schedule status.',
    enum: ['SCHEDULED', 'COMPLETED', 'CANCELLED'],
    example: 'SCHEDULED',
  })
  @IsOptional()
  @IsEnum(['SCHEDULED', 'COMPLETED', 'CANCELLED'])
  status?: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';

  @ApiPropertyOptional({
    description: 'Filter by month YYYY-MM.',
    example: '2026-12',
  })
  @IsOptional()
  @Matches(YYYY_MM_PATTERN)
  month?: string;

  @ApiPropertyOptional({
    description: 'Inclusive start date filter YYYY-MM-DD.',
    example: '2026-12-01',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  fromDate?: string;

  @ApiPropertyOptional({
    description: 'Inclusive end date filter YYYY-MM-DD.',
    example: '2026-12-31',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  toDate?: string;

  @ApiPropertyOptional({
    description: 'Substring search on class name, venue name, or instructor name.',
    example: 'Cơ bản',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class SyncClubSchedulesDto {
  @ApiPropertyOptional({
    description: 'Number of weeks to generate from startDate (1..16, default 4).',
    example: 4,
    minimum: 1,
    maximum: 16,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(16)
  weeks?: number;

  @ApiPropertyOptional({
    description: 'Start calendar date YYYY-MM-DD in Vietnam time (default today).',
    example: '2026-12-21',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Optional subset of class ids in this club to sync.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  classIds?: string[];
}
