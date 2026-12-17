import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';
import { HH_MM_PATTERN } from '../time';

export class ClassScheduleSlotDto {
  @ApiProperty({ description: 'Day of week (0 = Sunday .. 6 = Saturday).', example: 2 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @ApiProperty({ description: 'Start time HH:mm (24h).', example: '18:00' })
  @Matches(HH_MM_PATTERN)
  startTime!: string;

  @ApiProperty({ description: 'End time HH:mm (24h).', example: '19:30' })
  @Matches(HH_MM_PATTERN)
  endTime!: string;
}

export class CreateClassDto {
  @ApiProperty({
    description: 'Owning club id (must be an ACTIVE club within caller scope).',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsUUID()
  clubId!: string;

  @ApiProperty({ description: 'Class name.', example: 'Cơ bản A1 — Thứ 3/5' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 100)
  name!: string;

  @ApiProperty({
    description:
      'User id or Instructor profile id of the assigned instructor (must be ACTIVE and assigned to the same club).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsUUID()
  instructorId!: string;

  @ApiPropertyOptional({
    description: 'Default training venue id (must be ACTIVE and in the same province).',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  defaultVenueId?: string;

  @ApiPropertyOptional({
    description: 'Alias for defaultVenueId.',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  venueId?: string;

  @ApiProperty({
    description: 'Maximum number of simultaneously active enrollments (1..500).',
    example: 30,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  capacity!: number;

  @ApiProperty({
    description: 'Default monthly tuition in VND (>= 0).',
    example: 400000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  defaultTuition!: number;

  @ApiPropertyOptional({ description: 'Where the class trains.', example: 'Sân A — CLB Q.1' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({
    description: 'Initial lifecycle status (defaults to ACTIVE).',
    enum: ['ACTIVE', 'PAUSED', 'ARCHIVED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED', 'ARCHIVED'])
  status?: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';

  @ApiPropertyOptional({
    description: 'R3: per-class weekly schedule slots used by club sync-schedules.',
    type: [ClassScheduleSlotDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ClassScheduleSlotDto)
  scheduleSlots?: ClassScheduleSlotDto[];
}

export class UpdateClassDto {
  @ApiPropertyOptional({ description: 'Class name.', example: 'Cơ bản A1 — Thứ 3/5' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @Length(2, 100)
  name?: string;

  @ApiPropertyOptional({
    description:
      'User id or Instructor profile id of the new instructor (must be ACTIVE and assigned to the same club).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  instructorId?: string;

  @ApiPropertyOptional({
    description: 'Default training venue id (must be ACTIVE and in the same province).',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  defaultVenueId?: string;

  @ApiPropertyOptional({
    description: 'Alias for defaultVenueId.',
    example: '4a0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  venueId?: string;

  @ApiPropertyOptional({
    description: 'Where the class trains.',
    example: 'Sân A — CLB Q.1',
    type: String,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string | null;

  @ApiPropertyOptional({
    description: 'New capacity; cannot be lower than current or future scheduled occupancy.',
    example: 35,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  capacity?: number;

  @ApiPropertyOptional({
    description: 'Default monthly tuition in VND (>= 0).',
    example: 450000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  defaultTuition?: number;

  @ApiPropertyOptional({
    description:
      'Lifecycle status. PAUSED/ARCHIVED block new sessions and enrollments; history stays readable.',
    enum: ['ACTIVE', 'PAUSED', 'ARCHIVED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED', 'ARCHIVED'])
  status?: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';

  @ApiPropertyOptional({
    description: 'R3: per-class weekly schedule slots (null clears override to club fallback).',
    type: [ClassScheduleSlotDto],
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ClassScheduleSlotDto)
  scheduleSlots?: ClassScheduleSlotDto[] | null;
}

export class CreateScheduleDto {
  @ApiProperty({
    description: 'Day of week, 0 = Sunday .. 6 = Saturday (Postgres DOW convention).',
    example: 2,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @ApiProperty({ description: 'Start time HH:MM (24h).', example: '18:00' })
  @Matches(HH_MM_PATTERN)
  startTime!: string;

  @ApiProperty({
    description: 'End time HH:MM (24h); must be after the start time.',
    example: '19:30',
  })
  @Matches(HH_MM_PATTERN)
  endTime!: string;

  @ApiProperty({
    description: 'First date the slot applies (ISO 8601 date).',
    example: '2026-09-01',
  })
  @IsDateString()
  effectiveFrom!: string;

  @ApiPropertyOptional({
    description: 'Last date the slot applies; omit for an open-ended slot.',
    example: '2026-12-31',
  })
  @IsOptional()
  @IsDateString()
  effectiveTo?: string;
}

export class ListClassesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by lifecycle status.',
    enum: ['ACTIVE', 'PAUSED', 'ARCHIVED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED', 'ARCHIVED'])
  status?: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';

  @ApiPropertyOptional({
    description: 'Filter by club id.',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description: 'Filter by ward id.',
    example: '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({
    description: 'Filter by instructor User id or Instructor profile id.',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  instructorId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match on class name or location.',
    example: 'Cơ bản',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
