import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { MastersService } from './masters.service';
import {
  CreateMasterDto,
  ListMastersQueryDto,
  SetMasterWardsDto,
  UpdateMasterDto,
} from './dto/staff.dto';

@ApiTags('Masters')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('masters')
export class MastersController {
  constructor(private readonly masters: MastersService) {}

  @Get()
  @RequirePermission('masters', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListMastersQueryDto) {
    return this.masters.list(caller, query);
  }

  @Post()
  @RequirePermission('masters', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateMasterDto) {
    return this.masters.create(caller, dto);
  }

  @Get(':id')
  @RequirePermission('masters', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.masters.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('masters', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateMasterDto,
  ) {
    return this.masters.update(caller, id, dto);
  }

  @Put(':id/wards')
  @RequirePermission('masters', 'E')
  setWards(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: SetMasterWardsDto,
  ) {
    return this.masters.setWards(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('masters', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.masters.remove(caller, id);
  }
}
