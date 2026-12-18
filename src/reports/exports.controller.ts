import { Controller, Get, Header, Query, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SkipEnvelope } from '../common/envelope';
import { SystemExportQueryDto } from './dto/reports.dto';
import { ExportsService } from './exports.service';

@ApiTags('Exports')
@Controller('exports')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ExportsController {
  constructor(private readonly exportsService: ExportsService) {}

  @Get('system')
  @SkipEnvelope()
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @Header('Content-Disposition', 'attachment; filename="vovinam-system-export.xlsx"')
  async exportSystem(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SystemExportQueryDto,
  ): Promise<StreamableFile> {
    const buffer = await this.exportsService.exportSystem(user, query);
    return new StreamableFile(buffer);
  }
}
