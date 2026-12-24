import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';
import { ISO_DATE_PATTERN } from '../../classes/vietnam-time';

function emptyToUndefined(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
}

function emptyToNull(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  return value;
}

export class CreateStudentDto {
  @ApiProperty({ description: 'Full name of the student.', example: 'Võ Văn Thảo' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 100)
  fullName!: string;

  @ApiProperty({ description: 'Date of birth (ISO 8601 date).', example: '2008-05-14' })
  @IsDateString()
  dob!: string;

  @ApiProperty({
    description: 'Recorded gender.',
    enum: ['MALE', 'FEMALE', 'OTHER'],
    example: 'MALE',
  })
  @IsEnum(['MALE', 'FEMALE', 'OTHER'])
  gender!: 'MALE' | 'FEMALE' | 'OTHER';

  @ApiPropertyOptional({
    description:
      'Optional contact email (may be omitted when no login account is provisioned yet).',
    example: 'thao.vovan@example.com',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional({ description: 'Contact phone number.', example: '+84901234567' })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional({ description: 'Home address.', example: '12 Nguyễn Trãi, Q.1, TP.HCM' })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string;

  @ApiPropertyOptional({
    description: 'Parent/guardian full name (required when student age is under 18).',
    example: 'Võ Văn Bảo',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @Length(2, 100)
  parentName?: string;

  @ApiPropertyOptional({
    description: 'Parent/guardian phone number (required when student age is under 18).',
    example: '0909876543',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  parentPhone?: string;

  @ApiPropertyOptional({
    description: 'Emergency contact person.',
    example: 'Võ Văn Bảo',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @Length(2, 100)
  emergencyContactName?: string;

  @ApiPropertyOptional({ description: 'Emergency contact phone.', example: '+84909876543' })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  emergencyContactPhone?: string;

  @ApiPropertyOptional({
    description:
      'Medical notes the instructors must know (injuries, asthma, ...). Shown to instructors for safety.',
    example: 'Mild asthma; inhaler in gym bag',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  medicalNotes?: string;

  @ApiPropertyOptional({
    description: 'BeltRank id the student currently holds; omit for an unranked beginner.',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  currentBeltRankId?: number;

  @ApiPropertyOptional({
    description: 'v20 alias for currentBeltRankId.',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  rankId?: number;

  @ApiPropertyOptional({
    description: 'Optional initial class id to enroll the student atomically at creation.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Optional initial enrollment start date (YYYY-MM-DD, Vietnam timezone).',
    example: '2026-12-17',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN)
  joinedOn?: string;

  @ApiPropertyOptional({
    description: 'Optional owning club id (derived automatically when classId is provided).',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description: 'Lifecycle status on creation (defaults to ACTIVE).',
    enum: ['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'])
  status?: 'PENDING' | 'ACTIVE' | 'PAUSED' | 'LEFT';

  @ApiPropertyOptional({
    description:
      'Links the profile to an existing verified STUDENT account (e.g. an adult self-registration awaiting approval). The account must have no profile yet.',
    example: 'thao.vovan@example.com',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsEmail()
  linkedUserEmail?: string;
}

/**
 * UpdateStudentDto intentionally omits `studentCode`, `personId`, and
 * `currentBeltRankId` / `rankId`: studentCode and personId are immutable, and
 * belt rank changes happen strictly through exam PASS / belt history.
 */
export class UpdateStudentDto {
  @ApiPropertyOptional({ description: 'Full name of the student.', example: 'Võ Văn Thảo' })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @Length(2, 100)
  fullName?: string;

  @ApiPropertyOptional({ description: 'Date of birth (ISO 8601 date).', example: '2008-05-14' })
  @IsOptional()
  @IsDateString()
  dob?: string;

  @ApiPropertyOptional({
    description: 'Recorded gender.',
    enum: ['MALE', 'FEMALE', 'OTHER'],
    example: 'MALE',
  })
  @IsOptional()
  @IsEnum(['MALE', 'FEMALE', 'OTHER'])
  gender?: 'MALE' | 'FEMALE' | 'OTHER';

  @ApiPropertyOptional({
    description: 'Contact email (empty string clears it when no login account is linked).',
    example: 'thao.vovan@example.com',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({
    description: 'Contact phone number.',
    example: '+84901234567',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    description: 'Home address.',
    example: '12 Nguyễn Trãi, Q.1, TP.HCM',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({
    description: 'Parent/guardian full name (required while student age is under 18).',
    example: 'Võ Văn Bảo',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @Length(2, 100)
  parentName?: string | null;

  @ApiPropertyOptional({
    description: 'Parent/guardian phone number (required while student age is under 18).',
    example: '0909876543',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  parentPhone?: string | null;

  @ApiPropertyOptional({
    description: 'Emergency contact person.',
    example: 'Võ Văn Bảo',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @Length(2, 100)
  emergencyContactName?: string | null;

  @ApiPropertyOptional({
    description: 'Emergency contact phone.',
    example: '+84909876543',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  emergencyContactPhone?: string | null;

  @ApiPropertyOptional({
    description: 'Medical notes the instructors must know (injuries, asthma, ...).',
    example: 'Mild asthma; inhaler in gym bag',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  medicalNotes?: string | null;

  @ApiPropertyOptional({
    description: 'Owning club id (within caller scope and province).',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;

  @ApiPropertyOptional({
    description:
      'Lifecycle status. PENDING = awaiting club approval, ACTIVE = training, PAUSED = temporarily away, LEFT = departed.',
    enum: ['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'])
  status?: 'PENDING' | 'ACTIVE' | 'PAUSED' | 'LEFT';
}

export class ListStudentsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by lifecycle status.',
    enum: ['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['PENDING', 'ACTIVE', 'PAUSED', 'LEFT'])
  status?: 'PENDING' | 'ACTIVE' | 'PAUSED' | 'LEFT';

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match on student name or code.',
    example: 'Thảo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Limit to students currently enrolled in one class (role-scoped in the service).',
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
    description: 'Filter by ward id.',
    example: '6f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({
    description: 'Filter by current belt rank id.',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  rankId?: number;
}

export class LinkChildDto {
  @ApiProperty({
    description: 'The 8-character single-use invite code the club handed to the parent.',
    example: 'K7M2PQ4X',
  })
  @IsString()
  @Length(8, 8)
  inviteCode!: string;
}

/** Self-service contact edit (matrix row 4, E*): identity fields stay admin-managed. */
export class UpdateOwnStudentDto {
  @ApiPropertyOptional({
    description: 'Contact phone number.',
    example: '+84901234567',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({
    description: 'Home address.',
    example: '12 Nguyễn Trãi, Q.1, TP.HCM',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({
    description: 'Parent/guardian name.',
    example: 'Võ Văn Bảo',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(100)
  parentName?: string | null;

  @ApiPropertyOptional({
    description: 'Parent/guardian phone.',
    example: '0909876543',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  parentPhone?: string | null;

  @ApiPropertyOptional({
    description: 'Emergency contact person.',
    example: 'Võ Văn Bảo',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(100)
  emergencyContactName?: string | null;

  @ApiPropertyOptional({
    description: 'Emergency contact phone.',
    example: '+84909876543',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(20)
  emergencyContactPhone?: string | null;

  @ApiPropertyOptional({
    description: 'Medical notes visible to instructors for safety.',
    example: 'Recovering ankle sprain',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => emptyToNull(value))
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  medicalNotes?: string | null;
}

export class UnlinkStudentParentQueryDto {
  @ApiPropertyOptional({
    description: 'Optional audit reason for removing the parent-student link.',
    example: 'Custody arrangement updated by guardian',
  })
  @Transform(({ value }: { value: unknown }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
