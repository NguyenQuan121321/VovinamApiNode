import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ProvincesService } from './provinces.service';
import { ListProvincesQueryDto } from './dto/organization.dto';

@ApiTags('Provinces')
@UseGuards(JwtAuthGuard)
@Controller('provinces')
export class ProvincesController {
  constructor(private readonly provinces: ProvincesService) {}

  @Get()
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListProvincesQueryDto) {
    return this.provinces.list(caller, query);
  }
}
