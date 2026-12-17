import {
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
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  CreateTuitionRateDto,
  ListTuitionRatesQueryDto,
  UpdateTuitionRateDto,
} from './dto/tuition.dto';
import { TuitionService } from './tuition.service';

@ApiTags('Tuition Rates')
@Controller('tuition')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class TuitionController {
  constructor(private readonly tuition: TuitionService) {}

  @Get()
  @RequirePermission('tuition', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListTuitionRatesQueryDto) {
    return this.tuition.list(user, query);
  }

  @Post()
  @Roles('ADMIN')
  @RequirePermission('tuition', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTuitionRateDto) {
    return this.tuition.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('tuition', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.tuition.getById(user, id);
  }

  @Patch(':id')
  @Roles('ADMIN')
  @RequirePermission('tuition', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateTuitionRateDto,
  ) {
    return this.tuition.update(user, id, dto);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @RequirePermission('tuition', 'D')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.tuition.remove(user, id);
  }
}
