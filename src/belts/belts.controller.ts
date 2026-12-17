import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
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
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { BeltsService } from './belts.service';
import { CreateBeltRankDto, ListBeltRanksQueryDto, UpdateBeltRankDto } from './dto/belts.dto';

function parseRankId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new BadRequestException('Invalid belt rank id');
  }
  const rankId = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(rankId) || rankId <= 0) {
    throw new BadRequestException('Invalid belt rank id');
  }
  return rankId;
}

@ApiTags('Belts')
@Controller('belt-ranks')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class BeltsController {
  constructor(private readonly belts: BeltsService) {}

  /** Any authenticated role with ranks:V may browse the rank catalog. */
  @Get()
  @RequirePermission('ranks', 'V')
  list(@Query() query: ListBeltRanksQueryDto = {}) {
    return this.belts.list(query);
  }

  @Get(':id')
  @RequirePermission('ranks', 'V')
  getById(@Param('id') id: string) {
    return this.belts.getById(parseRankId(id));
  }

  @Post()
  @RequirePermission('ranks', 'C')
  create(@Body() dto: CreateBeltRankDto) {
    return this.belts.create(dto);
  }

  @Patch(':id')
  @RequirePermission('ranks', 'E')
  update(@Param('id') id: string, @Body() dto: UpdateBeltRankDto) {
    return this.belts.update(parseRankId(id), dto);
  }

  @Delete(':id')
  @RequirePermission('ranks', 'D')
  remove(@Param('id') id: string) {
    return this.belts.remove(parseRankId(id));
  }
}

/** Belt distribution report (matrix row 28); scoped via ScopeService. */
@ApiTags('Belts')
@Controller('admin/reports')
@UseGuards(JwtAuthGuard, RolesGuard)
export class BeltReportsController {
  constructor(private readonly belts: BeltsService) {}

  @Get('belts')
  @Roles('ADMIN', 'MASTER', 'INSTRUCTOR')
  distribution(@CurrentUser() caller: AuthenticatedUser) {
    return this.belts.distribution(caller);
  }
}
