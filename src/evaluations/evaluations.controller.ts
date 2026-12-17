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
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import {
  CreateEvaluationDto,
  ListEvaluationsQueryDto,
  UpdateEvaluationDto,
} from './dto/evaluations.dto';
import { EvaluationsService } from './evaluations.service';

@ApiTags('Evaluations')
@Controller('evaluations')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class EvaluationsController {
  constructor(private readonly evaluations: EvaluationsService) {}

  @Get()
  @RequirePermission('evaluations', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListEvaluationsQueryDto) {
    return this.evaluations.list(caller, query);
  }

  @Get(':id')
  @RequirePermission('evaluations', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.evaluations.getById(caller, id);
  }

  @Post()
  @RequirePermission('evaluations', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateEvaluationDto) {
    return this.evaluations.create(caller, dto);
  }

  @Patch(':id')
  @RequirePermission('evaluations', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateEvaluationDto,
  ) {
    return this.evaluations.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('evaluations', 'D')
  delete(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.evaluations.delete(caller, id);
  }
}
