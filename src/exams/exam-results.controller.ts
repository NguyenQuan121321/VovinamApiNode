import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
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
import { Roles } from '../auth/guards/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SkipEnvelope } from '../common/envelope';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  ApproveExamResultDto,
  CreateExamResultDto,
  ImportExamResultsDto,
  ListExamResultsQueryDto,
  RejectExamResultDto,
  UpdateExamResultDto,
} from './dto/exam-results.dto';
import { ExamResultsService } from './exam-results.service';

@ApiTags('Exam Results')
@Controller('exam-results')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ExamResultsController {
  constructor(private readonly results: ExamResultsService) {}

  @Get('template')
  @SkipEnvelope()
  @RequirePermission('exam-results', 'C')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="mau_ket_qua_thi_vovinam.csv"')
  downloadTemplate(): string {
    return this.results.getTemplateCsv();
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermission('exam-results', 'C')
  importResults(@CurrentUser() user: AuthenticatedUser, @Body() dto: ImportExamResultsDto) {
    return this.results.importResults(user, dto);
  }

  @Get()
  @RequirePermission('exam-results', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListExamResultsQueryDto) {
    return this.results.list(user, query);
  }

  @Get(':id')
  @RequirePermission('exam-results', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.results.getById(user, id);
  }

  @Post()
  @RequirePermission('exam-results', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateExamResultDto) {
    return this.results.create(user, dto);
  }

  @Patch(':id')
  @RequirePermission('exam-results', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateExamResultDto,
  ) {
    return this.results.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermission('exam-results', 'D')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.results.remove(user, id);
  }

  @Post(':id/actions/approve')
  @HttpCode(200)
  @Roles('ADMIN')
  @RequirePermission('exam-results', 'A')
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: ApproveExamResultDto,
  ) {
    return this.results.approve(user, id, dto);
  }

  @Post(':id/actions/reject')
  @HttpCode(200)
  @Roles('ADMIN')
  @RequirePermission('exam-results', 'A')
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: RejectExamResultDto,
  ) {
    return this.results.reject(user, id, dto);
  }
}
