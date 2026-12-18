import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class CreateAnnouncementDto {
  @ApiProperty({ description: 'Announcement title.', example: 'Nghỉ lễ 2/9' })
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title!: string;

  @ApiProperty({
    description: 'Announcement body (Markdown/plain text).',
    example: 'CLB nghỉ các ngày 1-2/9. Các lớp học lại bình thường từ 3/9.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(10_000)
  body!: string;

  @ApiProperty({
    description:
      'ALL = province-wide (PROVINCE scope only); CLASS = one class only within caller scope.',
    enum: ['ALL', 'CLASS'],
    example: 'CLASS',
  })
  @IsEnum(['ALL', 'CLASS'])
  audience!: 'ALL' | 'CLASS';

  @ApiPropertyOptional({
    description:
      'Target class for audience=CLASS (required; must lie within caller scope); forbidden when audience=ALL.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class UpdateAnnouncementDto {
  @ApiPropertyOptional({ description: 'Announcement title.', example: 'Nghỉ lễ 2/9 (đã cập nhật)' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title?: string;

  @ApiPropertyOptional({
    description: 'Announcement body (Markdown/plain text).',
    example: 'Học bù vào thứ 7 này.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(10_000)
  body?: string;

  @ApiPropertyOptional({
    description: 'New audience; switching to ALL clears the class target (PROVINCE scope only).',
    enum: ['ALL', 'CLASS'],
    example: 'CLASS',
  })
  @IsOptional()
  @IsEnum(['ALL', 'CLASS'])
  audience?: 'ALL' | 'CLASS';

  @ApiPropertyOptional({
    description: 'New target class; must be consistent with the effective audience.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class PublishAnnouncementDto {
  @ApiProperty({
    description: 'Expected optimistic-lock version of the draft announcement.',
    example: 1,
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class ListAnnouncementsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Optional lifecycle status filter.',
    enum: ['DRAFT', 'PUBLISHED'],
    example: 'PUBLISHED',
  })
  @IsOptional()
  @IsEnum(['DRAFT', 'PUBLISHED'])
  status?: 'DRAFT' | 'PUBLISHED';

  @ApiPropertyOptional({
    description: 'Optional audience filter.',
    enum: ['ALL', 'CLASS'],
  })
  @IsOptional()
  @IsEnum(['ALL', 'CLASS'])
  audience?: 'ALL' | 'CLASS';

  @ApiPropertyOptional({
    description: 'Optional class UUID filter.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive title/body substring search.',
    example: 'Nghỉ lễ',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
