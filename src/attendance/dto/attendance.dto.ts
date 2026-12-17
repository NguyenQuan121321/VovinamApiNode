import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { ISO_DATE_PATTERN, YYYY_MM_PATTERN } from '../../classes/vietnam-time';
import { PageDto } from '../../common/pagination.dto';

export const ENTRY_STATUSES = ['UNMARKED', 'PRESENT', 'LATE', 'ABSENT', 'EXCUSED'] as const;
export const FINAL_ENTRY_STATUSES = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'] as const;

export class ListAttendanceQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Filter by class UUID.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Filter by student profile UUID.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({
    description: 'Filter by training schedule UUID.',
    example: 'd1b2c3d4-1111-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  scheduleId?: string;

  @ApiPropertyOptional({
    description: 'Filter by attendance entry status.',
    enum: ENTRY_STATUSES,
    example: 'PRESENT',
  })
  @IsOptional()
  @IsIn(ENTRY_STATUSES)
  status?: (typeof ENTRY_STATUSES)[number];

  @ApiPropertyOptional({
    description: 'Filter by calendar month YYYY-MM.',
    example: '2026-09',
  })
  @IsOptional()
  @Matches(YYYY_MM_PATTERN)
  month?: string;

  @ApiPropertyOptional({
    description: 'Search by student name/code or class name.',
    example: 'Thảo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

/** Paginated like every other list (plan 9): a student's history can span years. */
export class AttendanceHistoryQueryDto extends PageDto {
  @ApiPropertyOptional({
    description: 'Only sessions on/after this date (ISO 8601).',
    example: '2026-09-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'Only sessions on/before this date (ISO 8601).',
    example: '2026-09-30',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class AttendanceSummaryQueryDto {
  @ApiProperty({
    description: 'StudentProfile id to summarize; ownership guard applies.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Month bucket YYYY-MM (plan 8: summary = present/absent counts).',
    example: '2026-09',
  })
  @Matches(YYYY_MM_PATTERN)
  month!: string;
}

export class AttendanceReportQueryDto {
  @ApiProperty({ description: 'Month bucket YYYY-MM for the report window.', example: '2026-09' })
  @Matches(YYYY_MM_PATTERN)
  month!: string;
}

export class AttendanceWorkflowDatesQueryDto {
  @ApiPropertyOptional({
    description: 'Optional month filter YYYY-MM.',
    example: '2026-09',
  })
  @IsOptional()
  @Matches(YYYY_MM_PATTERN)
  month?: string;

  @ApiPropertyOptional({
    description: 'Optional class UUID filter.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Optional club UUID filter.',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;
}

export class AttendanceWorkflowSessionsQueryDto {
  @ApiProperty({
    description: 'Calendar date YYYY-MM-DD of training schedules to load.',
    example: '2026-09-22',
  })
  @Matches(ISO_DATE_PATTERN)
  date!: string;

  @ApiPropertyOptional({
    description: 'Optional class UUID filter.',
    example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: 'Optional club UUID filter.',
    example: '7f0c9d3a-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  })
  @IsOptional()
  @IsUUID()
  clubId?: string;
}

export class MarkAttendancePresentDto {
  @ApiProperty({
    description: 'List of StudentProfile UUIDs to mark present or late.',
    type: [String],
    example: ['c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  studentIds!: string[];

  @ApiPropertyOptional({
    description: 'Attendance mark to apply (PRESENT or LATE, default PRESENT).',
    enum: ['PRESENT', 'LATE'],
    example: 'PRESENT',
  })
  @IsOptional()
  @IsIn(['PRESENT', 'LATE'])
  status?: 'PRESENT' | 'LATE';

  @ApiPropertyOptional({
    description: 'Optional note recorded with the mark.',
    example: 'Arrived 10 minutes late',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  @ApiPropertyOptional({
    description:
      'Optional reason recorded in attendance_changes when updating an unlocked session.',
    example: 'Corrected after session unlock',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UndoAttendanceMarkDto {
  @ApiProperty({
    description: 'StudentProfile UUID whose PRESENT/LATE mark should be reverted to UNMARKED.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'Mandatory reason recorded in append-only attendance_changes.',
    example: 'Marked wrong student by mistake',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class CloseAttendanceSessionDto {
  @ApiPropertyOptional({
    description: 'Explicit close confirmation (defaults to true).',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

export class CorrectAttendanceEntryDto {
  @ApiProperty({
    description: 'StudentProfile UUID whose CLOSED attendance entry is corrected.',
    example: 'c0a80101-7154-4b6d-8f3d-2f1e0d9c9a01',
  })
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    description: 'New status (never back to UNMARKED).',
    enum: FINAL_ENTRY_STATUSES,
    example: 'EXCUSED',
  })
  @IsIn(FINAL_ENTRY_STATUSES)
  status!: (typeof FINAL_ENTRY_STATUSES)[number];

  @ApiProperty({
    description: 'Mandatory correction reason written to append-only attendance_changes.',
    example: 'Student submitted approved medical leave note',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    description: 'Optional updated note on the attendance entry.',
    example: 'Approved after session close',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class CreateUnlockRequestDto {
  @ApiProperty({
    description: 'Reason for requesting to reopen a CLOSED attendance session.',
    example: 'Need to mark late arrivals after power outage',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class ReviewUnlockRequestDto {
  @ApiProperty({
    description: 'Decision for the pending unlock request.',
    enum: ['APPROVED', 'REJECTED'],
    example: 'APPROVED',
  })
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({
    description: 'Optional specific unlock request UUID; defaults to the active pending request.',
    example: 'e2c3d4e5-3333-4bad-9bdd-2b0d7b3dcb6d',
  })
  @IsOptional()
  @IsUUID()
  unlockRequestId?: string;

  @ApiPropertyOptional({
    description: 'Review reason (required when decision is REJECTED).',
    example: 'Approved for same-day correction',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  reason?: string;
}
