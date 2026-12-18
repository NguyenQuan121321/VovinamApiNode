import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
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
import { ActivityState } from '@prisma/client';
import { PageDto } from '../../common/pagination.dto';

const trimCollapse = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

const trimPlain = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ScheduleSlotDto {
  @ApiProperty({ description: 'Day of week (0 = Sunday .. 6 = Saturday).', example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @ApiProperty({ description: 'Start time in 24h HH:mm format.', example: '18:00' })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'startTime must be HH:mm' })
  startTime!: string;

  @ApiProperty({ description: 'End time in 24h HH:mm format.', example: '19:30' })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'endTime must be HH:mm' })
  endTime!: string;
}

// ─── Wards ───────────────────────────────────────────────────────────────────

export class ListWardsQueryDto extends PageDto {
  @ApiPropertyOptional({ description: 'Case-insensitive match on ward code, name, or address.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), description: 'Filter by status.' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({ description: 'Filter wards hosting a specific class UUID.' })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({ description: 'Filter by province UUID.' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;
}

export class CreateWardDto {
  @ApiProperty({ description: 'Ward display name.', example: 'Phường Bến Nghé' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 100)
  name!: string;

  @ApiPropertyOptional({
    description: 'Owning province UUID (defaults to caller province).',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a04',
  })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({
    description: 'Ward office or contact address.',
    example: '45 Lê Lợi, Q.1',
  })
  @IsOptional()
  @Transform(trimPlain)
  @IsString()
  @MaxLength(255)
  address?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'ACTIVE' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class UpdateWardDto {
  @ApiPropertyOptional({ description: 'Updated ward display name.', example: 'Phường Đa Kao' })
  @IsOptional()
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 100)
  name?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated address (null clears it).',
    example: '45 Lê Lợi, Q.1',
  })
  @IsOptional()
  @Transform(trimPlain)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'PAUSED' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

// ─── Clubs ───────────────────────────────────────────────────────────────────

export class ListClubsQueryDto extends PageDto {
  @ApiPropertyOptional({ description: 'Case-insensitive match on club code, name, or address.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), description: 'Filter by status.' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({ description: 'Filter by ward UUID.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Filter clubs containing a specific class UUID.' })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class CreateClubDto {
  @ApiProperty({
    description: 'Owning ward UUID.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a05',
  })
  @IsUUID()
  wardId!: string;

  @ApiProperty({ description: 'Club name.', example: 'CLB Vovinam Tao Đàn' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  name!: string;

  @ApiProperty({ description: 'Club training address.', example: '12 Đường Võ Đạo, Q.1' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 255)
  address!: string;

  @ApiPropertyOptional({
    description: 'Default monthly tuition in VND (>= 0).',
    example: 300000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  monthlyTuition?: number;

  @ApiPropertyOptional({
    type: [ScheduleSlotDto],
    description: 'Optional fallback weekly schedule slots for classes in this club.',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScheduleSlotDto)
  scheduleSlots?: ScheduleSlotDto[];

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'ACTIVE' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class UpdateClubDto {
  @ApiPropertyOptional({ description: 'Move club to another ward UUID in the same province.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Updated club name.' })
  @IsOptional()
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  name?: string;

  @ApiPropertyOptional({ description: 'Updated training address.' })
  @IsOptional()
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 255)
  address?: string;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Updated default monthly tuition in VND (null clears it).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  monthlyTuition?: number | null;

  @ApiPropertyOptional({
    type: [ScheduleSlotDto],
    nullable: true,
    description: 'Updated fallback weekly schedule slots (null clears them).',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScheduleSlotDto)
  scheduleSlots?: ScheduleSlotDto[] | null;

  @ApiPropertyOptional({ enum: Object.values(ActivityState) })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class ReplaceClubDto {
  @ApiProperty({ description: 'Owning ward UUID.' })
  @IsUUID()
  wardId!: string;

  @ApiProperty({ description: 'Club name.', example: 'CLB Vovinam Tao Đàn' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  name!: string;

  @ApiProperty({ description: 'Club training address.', example: '12 Đường Võ Đạo, Q.1' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 255)
  address!: string;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Default monthly tuition in VND (null or omitted clears it on PUT).',
    example: 300000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  monthlyTuition?: number | null;

  @ApiPropertyOptional({
    type: [ScheduleSlotDto],
    nullable: true,
    description: 'Fallback weekly schedule slots (null or omitted clears them on PUT).',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScheduleSlotDto)
  scheduleSlots?: ScheduleSlotDto[] | null;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'ACTIVE' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class AssignClubInstructorDto {
  @ApiProperty({
    description: 'Instructor profile UUID to assign to the club.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a06',
  })
  @IsUUID()
  instructorId!: string;
}

// ─── Venues ──────────────────────────────────────────────────────────────────

export class ListVenuesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive match on venue name, locationKey, or address.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), description: 'Filter by status.' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({ description: 'Filter by province UUID.' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;
}

export class CreateVenueDto {
  @ApiProperty({ description: 'Venue display name.', example: 'Nhà thi đấu Quận 1' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  name!: string;

  @ApiPropertyOptional({
    description: 'Stable lookup key within province (auto-derived from name when omitted).',
    example: 'NHA-THI-DAU-Q1',
  })
  @IsOptional()
  @Transform(trimPlain)
  @IsString()
  @Length(2, 150)
  locationKey?: string;

  @ApiPropertyOptional({ description: 'Venue street address.', example: '123 Nguyễn Du, Q.1' })
  @IsOptional()
  @Transform(trimPlain)
  @IsString()
  @MaxLength(255)
  address?: string;

  @ApiPropertyOptional({ description: 'Owning province UUID (defaults to caller province).' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'ACTIVE' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class UpdateVenueDto {
  @ApiPropertyOptional({ description: 'Updated venue name.' })
  @IsOptional()
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  name?: string;

  @ApiPropertyOptional({ description: 'Updated location key (normalized uppercase slug).' })
  @IsOptional()
  @Transform(trimPlain)
  @IsString()
  @Length(2, 150)
  locationKey?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated venue address (null clears it).',
  })
  @IsOptional()
  @Transform(trimPlain)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({ enum: Object.values(ActivityState) })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

// ─── Provinces ───────────────────────────────────────────────────────────────

export class ListProvincesQueryDto extends PageDto {
  @ApiPropertyOptional({ description: 'Case-insensitive match on province code or name.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), description: 'Filter by status.' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}
