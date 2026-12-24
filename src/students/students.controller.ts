import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { RequirePermission } from '../auth/guards/permissions.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { AuthenticatedUser } from '../auth/guards/authenticated-request';
import { StudentsService } from './students.service';
import {
  CreateStudentDto,
  ListStudentsQueryDto,
  UnlinkStudentParentQueryDto,
  UpdateOwnStudentDto,
  UpdateStudentDto,
} from './dto/students.dto';
import { ParseUuidPipe } from '../common/parse-uuid.pipe';

@Controller('students')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class StudentsController {
  constructor(private readonly students: StudentsService) {}

  /** STUDENT: view own profile on the web (plan 8). Must precede the :id route. */
  @Get('me')
  @Roles('STUDENT')
  @RequirePermission('students', 'V')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.students.myProfile(user);
  }

  /** STUDENT self-service contact edit (matrix row 4, E*). Must precede the :id route. */
  @Patch('me')
  @Roles('STUDENT')
  @RequirePermission('students', 'E')
  updateOwn(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateOwnStudentDto) {
    return this.students.updateOwn(user, dto);
  }

  @Get()
  @RequirePermission('students', 'V')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListStudentsQueryDto) {
    return this.students.list(user, query);
  }

  @Post()
  @RequirePermission('students', 'C')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateStudentDto) {
    return this.students.create(user, dto);
  }

  @Get(':id')
  @RequirePermission('students', 'V')
  getById(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.students.getById(user, id);
  }

  @Patch(':id')
  @RequirePermission('students', 'E')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Body() dto: UpdateStudentDto,
  ) {
    return this.students.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermission('students', 'D')
  async softDelete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
  ): Promise<{ deleted: boolean }> {
    return this.students.softDelete(user, id);
  }

  @Post(':id/invite-code')
  @Roles('ADMIN', 'MASTER')
  @RequirePermission('students', 'E')
  @HttpCode(200)
  regenerateInviteCode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
  ) {
    return this.students.regenerateInviteCode(user, id);
  }

  @Get(':id/parents')
  @RequirePermission('students', 'V')
  listParents(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUuidPipe) id: string) {
    return this.students.listParents(user, id);
  }

  @Delete(':id/parents/:parentUserId')
  @RequirePermission('students', 'E')
  @HttpCode(200)
  unlinkParent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUuidPipe) id: string,
    @Param('parentUserId', ParseUuidPipe) parentUserId: string,
    @Query() query: UnlinkStudentParentQueryDto,
  ) {
    return this.students.unlinkParent(user, id, parentUserId, query.reason);
  }
}
