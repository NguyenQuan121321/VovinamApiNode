import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class ListNotificationsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'When true, returns only unread notifications for the caller.',
    example: false,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  @IsBoolean()
  unreadOnly?: boolean;
}

export class MarkNotificationReadDto {
  @ApiProperty({
    description: 'Notification UUID to mark as read.',
    example: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  })
  @IsUUID()
  id!: string;
}
