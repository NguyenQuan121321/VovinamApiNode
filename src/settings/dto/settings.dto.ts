import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDefined,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class ListSettingsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive search across setting name and description.',
    example: 'tuition',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Optional status filter.',
    enum: ['ACTIVE', 'PAUSED'],
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}

export class CreateSystemSettingDto {
  @ApiProperty({
    description: 'Setting key name unique per province (secrets/tokens forbidden).',
    example: 'tuition_exempt_min_level',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[A-Za-z0-9_.-]+$/, {
    message: 'Setting name may only contain letters, digits, underscores, dots, and hyphens',
  })
  name!: string;

  @ApiProperty({
    description: 'JSON value for the setting (primitives, objects, arrays, or null).',
    oneOf: [
      { type: 'number' },
      { type: 'string' },
      { type: 'boolean' },
      { type: 'object' },
      { type: 'array', items: {} },
    ],
    example: 10,
  })
  @ValidateIf((_, value) => value !== null)
  @IsDefined()
  value!: unknown;

  @ApiPropertyOptional({
    description: 'Human-readable description of the setting.',
    example: 'Minimum belt orderIndex exempt from batch tuition invoicing.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @ApiPropertyOptional({
    description: 'Lifecycle state (default ACTIVE).',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}

export class UpdateSystemSettingDto {
  @ApiPropertyOptional({
    description: 'Updated JSON value for the setting (primitives, objects, arrays, or null).',
    oneOf: [
      { type: 'number' },
      { type: 'string' },
      { type: 'boolean' },
      { type: 'object' },
      { type: 'array', items: {} },
    ],
    example: 12,
  })
  @IsOptional()
  value?: unknown;

  @ApiPropertyOptional({
    description: 'Updated description (null clears it).',
    type: String,
    nullable: true,
    example: 'Updated exemption threshold.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Updated lifecycle state.',
    enum: ['ACTIVE', 'PAUSED'],
  })
  @IsOptional()
  @IsEnum(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}
