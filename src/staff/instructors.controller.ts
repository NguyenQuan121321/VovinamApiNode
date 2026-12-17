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
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';
import { InstructorsService } from './instructors.service';
import { CreateInstructorDto, ListInstructorsQueryDto, UpdateInstructorDto } from './dto/staff.dto';

@ApiTags('Instructors')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('instructors')
export class InstructorsController {
  constructor(private readonly instructors: InstructorsService) {}

  @Get()
  @RequirePermission('instructors', 'V')
  list(@CurrentUser() caller: AuthenticatedUser, @Query() query: ListInstructorsQueryDto) {
    return this.instructors.list(caller, query);
  }

  @Post()
  @RequirePermission('instructors', 'C')
  create(@CurrentUser() caller: AuthenticatedUser, @Body() dto: CreateInstructorDto) {
    return this.instructors.create(caller, dto);
  }

  @Get(':id')
  @RequirePermission('instructors', 'V')
  getById(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.instructors.getById(caller, id);
  }

  @Patch(':id')
  @RequirePermission('instructors', 'E')
  update(
    @CurrentUser() caller: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateInstructorDto,
  ) {
    return this.instructors.update(caller, id, dto);
  }

  @Delete(':id')
  @RequirePermission('instructors', 'D')
  remove(@CurrentUser() caller: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.instructors.remove(caller, id);
  }
}
