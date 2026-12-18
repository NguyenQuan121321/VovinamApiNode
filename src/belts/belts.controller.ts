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
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { BeltsService } from './belts.service';
import { CreateBeltRankDto, ListBeltRanksQueryDto, UpdateBeltRankDto } from './dto/belts.dto';

const PG_INT4_MAX = 2_147_483_647;

function parseRankId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new BadRequestException('Invalid belt rank id');
  }
  const rankId = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(rankId) || rankId <= 0 || rankId > PG_INT4_MAX) {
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
  create(@Body() dto: CreateBeltRankDto, @CurrentUser() user?: AuthenticatedUser) {
    return user === undefined ? this.belts.create(dto) : this.belts.create(dto, user);
  }

  @Patch(':id')
  @RequirePermission('ranks', 'E')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBeltRankDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return user === undefined
      ? this.belts.update(parseRankId(id), dto)
      : this.belts.update(parseRankId(id), dto, user);
  }

  @Delete(':id')
  @RequirePermission('ranks', 'D')
  remove(@Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    return user === undefined
      ? this.belts.remove(parseRankId(id))
      : this.belts.remove(parseRankId(id), user);
  }
}
