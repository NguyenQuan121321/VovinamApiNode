import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { BeltHistoryService } from './belt-history.service';
import { ListBeltHistoryQueryDto } from './dto/belt-history.dto';

@ApiTags('Belt History')
@Controller('belt-history')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class BeltHistoryController {
  constructor(private readonly history: BeltHistoryService) {}

  @Get()
  @RequirePermission('belt-history', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListBeltHistoryQueryDto) {
    return this.history.list(caller, query);
  }

  @Get(':id')
  @RequirePermission('belt-history', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.history.getById(caller, id);
  }
}
