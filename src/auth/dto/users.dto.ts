import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AccountScope, ActivityState, UserRole } from '@prisma/client';
import { PageDto } from '../../common/pagination.dto';

const LEGACY_ROLES = ['ADMIN', 'INSTRUCTOR', 'STUDENT', 'PARENT'] as const;

export class CreateUserDto {
  @ApiProperty({ description: 'New account email (unique).', example: 'hong.sv@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({
    description: 'Initial password (policy-validated). The admin hands it to the user out of band.',
    example: 'VoSinh2026!a',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password!: string;

  @ApiPropertyOptional({
    description:
      'Legacy static role shorthand (kept for backward compatibility). Prefer roleId or roleCode for dynamic roles (including MASTER and custom roles).',
    enum: LEGACY_ROLES,
    example: 'INSTRUCTOR',
  })
  @IsOptional()
  @IsIn(LEGACY_ROLES)
  role?: Exclude<UserRole, 'DYNAMIC'>;

  @ApiPropertyOptional({
    description: 'Dynamic role UUID from GET /roles.',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({
    description: 'Dynamic role code (ADMIN, MASTER, INSTRUCTOR, STUDENT, PARENT, or custom code).',
    example: 'MASTER',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  roleCode?: string;

  @ApiPropertyOptional({
    description: 'Display name stored on the linked Person identity row.',
    example: 'Nguyen Thi Hong',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  fullName?: string;

  @ApiPropertyOptional({
    description: 'Contact phone number (+84/84 normalized to 0). Subject to the R8 per-phone cap.',
    example: '0901234567',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional({
    description: 'Hierarchical data scope level (must satisfy the role-to-scope invariant).',
    enum: Object.values(AccountScope),
    example: 'WARD',
  })
  @IsOptional()
  @IsEnum(AccountScope)
  scopeLevel?: AccountScope;

  @ApiPropertyOptional({
    description: 'Owning province UUID (defaults to the caller province when scoped).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Single assigned ward UUID (WARD scope).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string | null;

  @ApiPropertyOptional({
    description:
      'Assigned ward UUIDs (WARD scope). Replaces master_wards when linked to a Master profile.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  wardIds?: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Assigned club UUID (CLUB or ASSIGNED scope).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string | null;

  @ApiPropertyOptional({
    description:
      'Verified profile UUID (StudentProfile, Master, or Instructor matching the assigned role) whose Person identity row is linked to this account.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  profileId?: string;

  @ApiPropertyOptional({
    description: 'Initial account status (ACTIVE or PAUSED). Defaults to ACTIVE.',
    enum: Object.values(ActivityState),
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({
    description:
      'Grant global role/permission matrix management. Caller must hold managesGlobalRoles.',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  managesGlobalRoles?: boolean;
}

export class UpdateUserDto {
  @ApiPropertyOptional({
    description:
      'Legacy static role shorthand (revokes all sessions and bumps pwdVersion immediately).',
    enum: LEGACY_ROLES,
    example: 'INSTRUCTOR',
  })
  @IsOptional()
  @IsIn(LEGACY_ROLES)
  role?: Exclude<UserRole, 'DYNAMIC'>;

  @ApiPropertyOptional({
    description: 'Dynamic role UUID (revokes all sessions and bumps pwdVersion immediately).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({
    description: 'Dynamic role code (revokes all sessions and bumps pwdVersion immediately).',
    example: 'MASTER',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  roleCode?: string;

  @ApiPropertyOptional({
    description: 'Updated display name on the linked Person row.',
    example: 'Nguyen Thi Hong',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  fullName?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated contact phone (+84/84 normalized to 0; null clears it).',
    example: '0901234567',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    description: 'Updated hierarchical data scope level.',
    enum: Object.values(AccountScope),
    example: 'WARD',
  })
  @IsOptional()
  @IsEnum(AccountScope)
  scopeLevel?: AccountScope;

  @ApiPropertyOptional({
    description: 'Updated owning province UUID.',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated ward UUID (null clears).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string | null;

  @ApiPropertyOptional({
    description: 'Updated ward UUID list (WARD scope).',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  wardIds?: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated club UUID (null clears).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string | null;

  @ApiPropertyOptional({
    description: 'Link a verified StudentProfile, Master, or Instructor UUID.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  profileId?: string;

  @ApiPropertyOptional({
    description: 'Account status (PAUSED suspends login and revokes all sessions immediately).',
    enum: Object.values(ActivityState),
    example: 'PAUSED',
  })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({
    description:
      'Legacy activation toggle (false pauses and revokes all sessions; true reactivates).',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Grant or revoke global role matrix management (caller must hold it).',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  managesGlobalRoles?: boolean;

  @ApiPropertyOptional({
    description: 'Admin-set replacement password (policy-validated); revokes all sessions.',
    example: 'VoSinh2026!b',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword?: string;
}

export class ListUsersQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by role code (ADMIN, MASTER, INSTRUCTOR, STUDENT, PARENT, or custom).',
    example: 'INSTRUCTOR',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @MaxLength(50)
  role?: string;

  @ApiPropertyOptional({
    description: 'Filter by account status (ACTIVE or PAUSED).',
    enum: Object.values(ActivityState),
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(ActivityState)
  status?: ActivityState;

  @ApiPropertyOptional({
    description: 'Filter by hierarchical scope level.',
    enum: Object.values(AccountScope),
    example: 'WARD',
  })
  @IsOptional()
  @IsEnum(AccountScope)
  scopeLevel?: AccountScope;

  @ApiPropertyOptional({ description: 'Filter by province UUID.' })
  @IsOptional()
  @IsUUID()
  provinceId?: string;

  @ApiPropertyOptional({ description: 'Filter by ward UUID.' })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Filter by club UUID.' })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match on email, full name, or phone.',
    example: '@example.com',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class ListAuditLogQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by acting user id (UUID).',
    example: '5f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  userId?: string;

  @ApiPropertyOptional({
    description: 'Filter by audit event name, e.g. login, user_updated, invoice_created.',
    example: 'login',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  event?: string;
}
