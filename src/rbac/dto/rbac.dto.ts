import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBooleanString,
  IsNotEmptyObject,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class CreateRoleDto {
  @ApiProperty({
    description: 'Display name of the role (trimmed, 2..100 characters).',
    example: 'Club Lead',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value))
  @IsString()
  @Length(2, 100)
  name!: string;

  @ApiPropertyOptional({
    description: 'Optional description of the role responsibilities.',
    example: 'Manages club operations and class schedules',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(255)
  description?: string;
}

export class UpdateRoleDto {
  @ApiPropertyOptional({
    description:
      'Updated display name (read-only code cannot be changed; system roles cannot be renamed).',
    example: 'Head Instructor',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value))
  @IsString()
  @Length(2, 100)
  name?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated description (null clears it).',
    example: 'Leads technical curriculum for the club',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(255)
  description?: string | null;
}

export class ListRolesQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive substring match on role code, name, or description.',
    example: 'master',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by system roles (true) or custom roles (false).',
    example: 'true',
  })
  @IsOptional()
  @IsBooleanString()
  isSystem?: string;
}

export class UpdatePermissionsDto {
  @ApiProperty({
    description:
      'Map of moduleCode -> roleCode -> action letters (V, C, E, D, A, P). Empty string clears all actions for that role and module.',
    example: { evaluations: { INSTRUCTOR: 'VCE' } },
  })
  @IsObject()
  @IsNotEmptyObject()
  matrix!: Record<string, Record<string, string>>;
}
