import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ListBeltRanksQueryDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive search across rank code, name, or description.',
    example: 'Vang',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by activity state.',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsIn(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';

  @ApiPropertyOptional({
    description: 'Filter by rank group.',
    enum: ['LAM', 'VANG', 'DO', 'HUYEN'],
    example: 'VANG',
  })
  @IsOptional()
  @IsEnum(['LAM', 'VANG', 'DO', 'HUYEN'])
  rankGroup?: 'LAM' | 'VANG' | 'DO' | 'HUYEN';
}

export class CreateBeltRankDto {
  @ApiPropertyOptional({
    description:
      'Club code, e.g. LAM_1, VANG_2, DO_6 (unique). Generated as <rankGroup>_<orderIndex> when omitted.',
    example: 'VANG_3',
  })
  @IsOptional()
  @IsString()
  @Length(2, 30)
  code?: string;

  @ApiProperty({ description: 'Display name.', example: 'Vai đai vàng đệ tam' })
  @IsString()
  @Length(2, 100)
  name!: string;

  @ApiPropertyOptional({
    description: 'Rank group (defaults to LAM when omitted).',
    enum: ['LAM', 'VANG', 'DO', 'HUYEN'],
    example: 'VANG',
  })
  @IsOptional()
  @IsEnum(['LAM', 'VANG', 'DO', 'HUYEN'])
  rankGroup?: 'LAM' | 'VANG' | 'DO' | 'HUYEN';

  @ApiPropertyOptional({
    description: 'Global ordering across all groups; promotion always targets a higher order.',
    example: 6,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  orderIndex?: number;

  @ApiPropertyOptional({
    description: 'Alias of orderIndex (BA level).',
    example: 6,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  level?: number;

  @ApiPropertyOptional({
    description: 'Display color label or hex code.',
    example: '#FFD700',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  color?: string;

  @ApiPropertyOptional({
    description: 'Rank curriculum description.',
    example: 'Võ sinh trung cấp đai vàng',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @ApiPropertyOptional({
    description: 'Deactivated ranks cannot be targets of exams or proposals.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Activity state alias of isActive.',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsIn(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}

export class UpdateBeltRankDto {
  @ApiPropertyOptional({ description: 'Club code (unique).', example: 'VANG_3' })
  @IsOptional()
  @IsString()
  @Length(2, 30)
  code?: string;

  @ApiPropertyOptional({ description: 'Display name.', example: 'Vai đai vàng đệ tam' })
  @IsOptional()
  @IsString()
  @Length(2, 100)
  name?: string;

  @ApiPropertyOptional({
    description: 'Rank group.',
    enum: ['LAM', 'VANG', 'DO', 'HUYEN'],
    example: 'VANG',
  })
  @IsOptional()
  @IsEnum(['LAM', 'VANG', 'DO', 'HUYEN'])
  rankGroup?: 'LAM' | 'VANG' | 'DO' | 'HUYEN';

  @ApiPropertyOptional({
    description: 'Global ordering across all groups (unique; blocked with 409 if rank is in use).',
    example: 6,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  orderIndex?: number;

  @ApiPropertyOptional({
    description: 'Alias of orderIndex (blocked with 409 if rank is in use).',
    example: 6,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  level?: number;

  @ApiPropertyOptional({
    description: 'Display color label or hex code.',
    example: '#FFD700',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  color?: string;

  @ApiPropertyOptional({
    description: 'Rank curriculum description.',
    example: 'Võ sinh trung cấp đai vàng',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @ApiPropertyOptional({
    description: 'Deactivated ranks cannot be targets of exams or proposals.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Activity state alias of isActive.',
    enum: ['ACTIVE', 'PAUSED'],
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsIn(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}
