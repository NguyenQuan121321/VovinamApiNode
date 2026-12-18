import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ISO_DATE_PATTERN } from '../../classes/vietnam-time';
import { PageDto } from '../../common/pagination.dto';

export class ListAuditQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by event/action name.',
    example: 'announcement_published',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  event?: string;

  @ApiPropertyOptional({
    description: 'Alias for `event` filter.',
    example: 'announcement_published',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  action?: string;

  @ApiPropertyOptional({
    description: 'Filter by entity table/resource name.',
    example: 'announcements',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  entityType?: string;

  @ApiPropertyOptional({
    description: 'Filter by entity UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  entityId?: string;

  @ApiPropertyOptional({
    description: 'Filter by actor user UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ description: 'Filter by outcome flag.' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  @IsBoolean()
  success?: boolean;

  @ApiPropertyOptional({
    description: 'Case-insensitive search across event, actorName, detail, and reason.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ description: 'Inclusive start date (YYYY-MM-DD in Vietnam time).' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ description: 'Inclusive end date (YYYY-MM-DD in Vietnam time).' })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}
