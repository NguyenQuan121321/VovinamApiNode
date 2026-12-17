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
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { PromotionsService } from './promotions.service';
import {
  ApproveProposalDto,
  BulkReviewProposalsDto,
  CreatePromotionProposalDto,
  ListProposalsQueryDto,
  RejectProposalDto,
  UpdateProposalDto,
} from './dto/promotions.dto';

/**
 * Promotion proposals ("đề xuất thăng đai", UC-21.01..UC-21.14):
 * HLV/Master/Admin proposes (C), Master/Admin reviews (A) with optimistic
 * locking (`expectedVersion`) or class-scoped `bulk-review`. Advisory only:
 * belt rank changes exclusively when an ExamResult is approved as PASS.
 */
@ApiTags('Promotions')
@Controller('promotions')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Get()
  @RequirePermission('promotions', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListProposalsQueryDto) {
    return this.promotions.list(caller, query);
  }

  @Post()
  @RequirePermission('promotions', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreatePromotionProposalDto) {
    return this.promotions.create(caller, dto);
  }

  @Post('bulk-review')
  @HttpCode(200)
  @RequirePermission('promotions', 'A')
  bulkReview(@CurrentUser() caller: AuthenticatedUser, @Body() dto: BulkReviewProposalsDto) {
    return this.promotions.bulkReview(caller, dto);
  }

  @Get(':id')
  @RequirePermission('promotions', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.promotions.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('promotions', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateProposalDto,
  ) {
    return this.promotions.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('promotions', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.promotions.remove(caller, id);
  }

  @Post(':id/actions/approve')
  @HttpCode(200)
  @RequirePermission('promotions', 'A')
  approve(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ApproveProposalDto,
  ) {
    return this.promotions.approve(caller, id, dto);
  }

  @Post(':id/actions/reject')
  @HttpCode(200)
  @RequirePermission('promotions', 'A')
  reject(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: RejectProposalDto,
  ) {
    return this.promotions.reject(caller, id, dto);
  }
}
