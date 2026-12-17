import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { EnrollmentsService } from './enrollments.service';
import {
  BatchTransferEnrollmentsDto,
  CancelEnrollmentQueryDto,
  CreateEnrollmentDto,
  ListEnrollmentsQueryDto,
  UpdateEnrollmentDto,
} from './dto/enrollments.dto';

@Controller('enrollments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class EnrollmentsController {
  constructor(private readonly enrollments: EnrollmentsService) {}

  @Post()
  @RequirePermission('enrollments', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateEnrollmentDto) {
    return this.enrollments.create(caller, dto);
  }

  @Get()
  @RequirePermission('enrollments', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListEnrollmentsQueryDto) {
    return this.enrollments.list(caller, query);
  }

  /** Static route MUST precede `:id` routes so "batch-transfer" is not parsed as a UUID. */
  @Post('batch-transfer')
  @HttpCode(200)
  @RequirePermission('enrollments', 'E')
  batchTransfer(
    @CurrentUser() caller: AuthenticatedUser,
    @Body() dto: BatchTransferEnrollmentsDto,
  ) {
    return this.enrollments.batchTransfer(caller, dto);
  }

  @Get(':id')
  @RequirePermission('enrollments', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.enrollments.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('enrollments', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateEnrollmentDto,
  ) {
    return this.enrollments.update(caller, id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  @RequirePermission('enrollments', 'D')
  cancel(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Query() query: CancelEnrollmentQueryDto,
  ) {
    return this.enrollments.cancel(caller, id, query.reason);
  }
}
