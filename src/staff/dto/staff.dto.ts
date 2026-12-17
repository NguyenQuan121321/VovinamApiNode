import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';
import { ActivityState } from '@prisma/client';
import { PageDto } from '../../common/pagination.dto';

const trimCollapse = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

const nullableEmail = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim().toLowerCase();
  return trimmed === '' ? null : trimmed;
};

const nullableText = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

// ─── Masters ─────────────────────────────────────────────────────────────────

export class ListMastersQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive match on name, email, phone, or qualification.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), description: 'Filter by status.' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({ description: 'Filter masters assigned to a specific ward UUID.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({
    description: 'Filter masters overseeing the ward of a specific class UUID.',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class CreateMasterDto {
  @ApiProperty({ description: 'Master full name.', example: 'Nguyễn Minh An' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  fullName!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional contact email (may be omitted when account is not yet provisioned).',
    example: 'master.an@example.com',
  })
  @IsOptional()
  @Transform(nullableEmail)
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional Vietnamese phone number (+84/84 normalized to 0).',
    example: '0901234567',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional contact address.',
    example: '12 Nguyễn Trãi, Q.1',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Vovinam rank or coaching qualification.',
    example: 'Chuẩn Hồng đai',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(150)
  qualification?: string | null;

  @ApiPropertyOptional({ description: 'Owning province UUID (defaults to caller province).' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Assigned ward UUIDs (empty array allowed for 0-ward isolation).',
  })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  wardIds?: string[];

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'ACTIVE' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class UpdateMasterDto {
  @ApiPropertyOptional({ description: 'Updated full name.' })
  @IsOptional()
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  fullName?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated contact email (null clears it if not linked to a login account).',
  })
  @IsOptional()
  @Transform(nullableEmail)
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated phone number (null clears it).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated address (null clears it).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated qualification (null clears it).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(150)
  qualification?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Replace assigned ward UUIDs in master_wards (pass [] to clear all wards).',
  })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  wardIds?: string[];

  @ApiPropertyOptional({
    enum: Object.values(ActivityState),
    description: 'Setting PAUSED suspends the linked user account and revokes active sessions.',
  })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class SetMasterWardsDto {
  @ApiProperty({
    type: [String],
    description: 'Authoritative ward UUID list for this master (pass [] for 0-ward isolation).',
  })
  @IsArray()
  @IsUUID(undefined, { each: true })
  wardIds!: string[];
}

// ─── Instructors ─────────────────────────────────────────────────────────────

export class ListInstructorsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive match on name, email, phone, or qualification.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), description: 'Filter by status.' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({ description: 'Filter by primary or assigned club UUID.' })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({ description: 'Filter by ward UUID of primary or assigned clubs.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Filter instructors teaching a specific class UUID.' })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class CreateInstructorDto {
  @ApiProperty({
    description: 'Primary (origin) club UUID; immutable once created.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a07',
  })
  @IsUUID()
  clubId!: string;

  @ApiProperty({ description: 'Instructor full name.', example: 'Trần Quốc Bảo' })
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  fullName!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional contact email (may be omitted when account is not yet provisioned).',
  })
  @IsOptional()
  @Transform(nullableEmail)
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional Vietnamese phone number (+84/84 normalized to 0).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional contact address.',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Coaching qualification.',
    example: 'HLV cấp II',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(150)
  qualification?: string | null;

  @ApiPropertyOptional({ enum: Object.values(ActivityState), example: 'ACTIVE' })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}

export class UpdateInstructorDto {
  @ApiPropertyOptional({ description: 'Updated full name.' })
  @IsOptional()
  @Transform(trimCollapse)
  @IsString()
  @Length(2, 150)
  fullName?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated contact email (null clears it if not linked to a login account).',
  })
  @IsOptional()
  @Transform(nullableEmail)
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated phone number (null clears it).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated address (null clears it).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated qualification (null clears it).',
  })
  @IsOptional()
  @Transform(nullableText)
  @IsString()
  @MaxLength(150)
  qualification?: string | null;

  @ApiPropertyOptional({
    enum: Object.values(ActivityState),
    description: 'Setting PAUSED suspends the linked user account and revokes active sessions.',
  })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;
}
