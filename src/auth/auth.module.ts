import { Module } from '@nestjs/common';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth.controller';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { AuthService } from './auth.service';
import { CaptchaService } from './captcha.service';
import { LoginThrottleService } from './login-throttle.service';
import { ProfileService } from './profile.service';
import { TokenService } from './domain/token.service';
import { RefreshTokenService } from './domain/refresh-token.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { RolesGuard } from './guards/roles.guard';
import { ScopeService } from './scope/scope.service';
import { createMailSender } from './mail/mail.factory';
import { MAIL_PORT } from './mail/mail.port';
import { UsedTokenPurgeJob } from './used-token.purge';
import { EnvService } from '../config/env.service';
import { APP_LOGGER } from '../logging/pino-logger.factory';

@Module({
  controllers: [AuthController, AdminUsersController],
  providers: [
    AuthService,
    AdminUsersService,
    ProfileService,
    LoginThrottleService,
    CaptchaService,
    ScopeService,
    TokenService,
    RefreshTokenService,
    AuditService,
    UsedTokenPurgeJob,
    JwtAuthGuard,
    RolesGuard,
    PermissionsGuard,
    {
      provide: MAIL_PORT,
      inject: [EnvService, APP_LOGGER],
      useFactory: createMailSender,
    },
  ],
  exports: [
    TokenService,
    RefreshTokenService,
    AuditService,
    ScopeService,
    JwtAuthGuard,
    RolesGuard,
    PermissionsGuard,
    // The notifications outbox delivers EMAIL through the same mail boundary.
    MAIL_PORT,
  ],
})
export class AuthModule {}
