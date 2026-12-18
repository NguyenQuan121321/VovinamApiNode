import { MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppConfigModule } from './config/app-config.module';
import { EnvService } from './config/env.service';
import { validateEnv } from './config/env.validation';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { IpThrottlerGuard } from './common/ip-throttler.guard';
import { RequestIdMiddleware } from './common/request-id.middleware';
import { RequestLoggingInterceptor } from './common/request-logging.interceptor';
import { ResponseInterceptor } from './common/response.interceptor';
import { SharedStoreModule } from './common/shared-store.module';
import { HealthModule } from './health/health.module';
import { MetricsMiddleware } from './health/metrics.middleware';
import { LoggingModule } from './logging/logging.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { AuthModule } from './auth/auth.module';
import { RbacModule } from './rbac/rbac.module';
import { OrganizationModule } from './organization/organization.module';
import { StaffModule } from './staff/staff.module';
import { BillingModule } from './billing/billing.module';
import { ClassesModule } from './classes/classes.module';
import { AttendanceModule } from './attendance/attendance.module';
import { BeltsModule } from './belts/belts.module';
import { ExamsModule } from './exams/exams.module';
import { StudentsModule } from './students/students.module';
import { ParentsModule } from './parents/parents.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ConsentModule } from './consent/consent.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { LeavesModule } from './leaves/leaves.module';
import { PromotionsModule } from './promotions/promotions.module';
import { EvaluationsModule } from './evaluations/evaluations.module';
import { SettingsModule } from './settings/settings.module';
import { AuditModule } from './audit/audit.module';
import { ReportsModule } from './reports/reports.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    AppConfigModule,
    LoggingModule,
    SharedStoreModule,
    // Per-IP rate limiting (plan 4.1): the guard buckets IPv6 by /64 (S-10).
    ThrottlerModule.forRootAsync({
      inject: [EnvService],
      useFactory: (env: EnvService) => [
        { ttl: env.rateLimitTtlSeconds * 1000, limit: env.rateLimitMaxRequests },
      ],
    }),
    PrismaModule,
    RedisModule,
    HealthModule,
    AuthModule,
    RbacModule,
    OrganizationModule,
    StaffModule,
    BillingModule,
    ClassesModule,
    AttendanceModule,
    BeltsModule,
    ExamsModule,
    StudentsModule,
    ParentsModule,
    NotificationsModule,
    ConsentModule,
    AnnouncementsModule,
    LeavesModule,
    PromotionsModule,
    EvaluationsModule,
    SettingsModule,
    AuditModule,
    ReportsModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_GUARD, useClass: IpThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestLoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Named wildcard (Nest 11 / path-to-regexp v8): the legacy bare '*' is
    // auto-converted with a warning per boot. The request-id and metrics
    // middleware must wrap every route, including the prefix-less ops probes.
    consumer.apply(RequestIdMiddleware, MetricsMiddleware).forRoutes('{*splat}');
  }
}
