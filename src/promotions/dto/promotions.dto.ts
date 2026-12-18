import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PageDto } from '../../common/pagination.dto';

const PG_INT4_MAX = 2_147_483_647;

export class CreatePromotionProposalDto {
  @ApiProperty({
    description:
      'StudentProfile to propose; ownership guard applies (instructors: own-class students only).',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Class UUID in which the student holds an active enrollment.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiPropertyOptional({
    description:
      'BeltRank id proposed; must be an active rank strictly above the student current rank. Advisory only — approval never moves the belt.',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PG_INT4_MAX)
  proposedRankId?: number;

  @ApiPropertyOptional({
    description: 'Alias of proposedRankId (BA rankId).',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PG_INT4_MAX)
  rankId?: number;

  @ApiPropertyOptional({
    description: 'Motivation shown to the master when reviewing.',
    example: 'Consistent training, ready for the exam',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Alias of note (BA reason).',
    example: 'Consistent training, ready for the exam',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UpdateProposalDto {
  @ApiPropertyOptional({
    description: 'Updated Class UUID (must hold active enrollment for the student).',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Updated target BeltRank id (active and higher than current rank).',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PG_INT4_MAX)
  proposedRankId?: number;

  @ApiPropertyOptional({
    description: 'Alias of proposedRankId (BA rankId).',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PG_INT4_MAX)
  rankId?: number;

  @ApiPropertyOptional({
    description: 'Replacement note while PENDING.',
    example: 'Also passed the grading test',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Alias of note (BA reason).',
    example: 'Also passed the grading test',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ApproveProposalDto {
  @ApiProperty({
    description: 'Optimistic-lock version seen by the reviewer.',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({
    description: 'Optional approval note.',
    example: 'Approved — schedule exam',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({ description: 'Optional approval reason alias.', example: 'Approved' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RejectProposalDto {
  @ApiProperty({
    description: 'Optimistic-lock version seen by the reviewer.',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({
    description: 'Mandatory rejection reason.',
    example: 'Hồ sơ chưa đủ điều kiện',
  })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class BulkReviewProposalsDto {
  @ApiProperty({
    description: 'Class UUID shared by all proposals in the batch.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsUUID()
  classId!: string;

  @ApiProperty({
    description: 'Proposal UUIDs in the same class to approve or reject atomically.',
    type: [String],
    example: ['d1e2f3a4-1111-4bad-9bdd-2b0d7b3dcb6d'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  ids!: string[];

  @ApiProperty({
    description: 'Batch decision.',
    enum: ['approve', 'reject', 'APPROVED', 'REJECTED'],
    example: 'approve',
  })
  @IsIn(['approve', 'reject', 'APPROVED', 'REJECTED'])
  action!: 'approve' | 'reject' | 'APPROVED' | 'REJECTED';

  @ApiProperty({
    description: 'Map of proposalId -> expectedVersion seen by the reviewer.',
    example: { 'd1e2f3a4-1111-4bad-9bdd-2b0d7b3dcb6d': 1 },
  })
  @IsObject()
  versions!: Record<string, number>;

  @ApiPropertyOptional({
    description: 'Decision reason (required when action is reject/REJECTED).',
    example: 'Đủ điều kiện thi lên đai',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ListProposalsQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by workflow status.',
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
    example: 'PENDING',
  })
  @IsOptional()
  @IsIn(['PENDING', 'APPROVED', 'REJECTED'])
  status?: 'PENDING' | 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({
    description: 'Filter by student.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({
    description: 'Filter by class.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive search by student name, student code, class name, or note.',
    example: 'Thao',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
