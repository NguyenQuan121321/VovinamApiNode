import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { OrganizationService } from './organization.service';

@ApiTags('Lookups')
@UseGuards(JwtAuthGuard)
@Controller('lookups')
export class LookupsController {
  constructor(private readonly organization: OrganizationService) {}

  @Get()
  getLookups(@CurrentUser() caller: AuthenticatedUser) {
    return this.organization.getLookups(caller);
  }
}
