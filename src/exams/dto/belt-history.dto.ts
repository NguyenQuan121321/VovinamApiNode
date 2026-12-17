import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

export class ListBeltHistoryQueryDto extends PageDto {
  @ApiPropertyOptional({ description: 'Filter by StudentProfile UUID.' })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({ description: 'Filter by Class UUID (via linked examResult.classId).' })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({ description: 'Filter by awarded BeltRank id.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rankId?: number;

  @ApiPropertyOptional({ description: 'Search by student name, studentCode, rank name, or note.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
