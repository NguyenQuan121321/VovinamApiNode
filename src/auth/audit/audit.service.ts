import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeAuditSnapshot } from './audit-sanitizer';

export const AUDIT_EVENTS = [
  'register',
  'register_duplicate',
  'login',
  'login_failed',
  'login_locked',
  'login_new_ip',
  'login_account_selection',
  'logout',
  'logout_all',
  'session_revoked',
  'token_reuse_detected',
  'email_verified',
  'email_verification_resent',
  'password_reset_requested',
  'password_reset',
  'password_changed',
  'email_change_requested',
  'email_changed',
  'account_deactivated',
  'account_locked',
  'student_profile_created',
  'student_profile_updated',
  'student_profile_deleted',
  'student_invite_regenerated',
  'parent_link_created',
  'parent_link_removed',
  'class_created',
  'class_updated',
  'class_deleted',
  'enrollment_created',
  'enrollment_removed',
  'enrollment_updated',
  'enrollment_cancelled',
  'enrollment_batch_transferred',
  'schedule_created',
  'schedule_updated',
  'schedule_deleted',
  'club_schedules_synced',
  'attendance_session_created',
  'attendance_recorded',
  'attendance_marked_present',
  'attendance_undone',
  'attendance_session_closed',
  'attendance_corrected',
  'attendance_unlock_requested',
  'attendance_session_unlocked',
  'attendance_unlock_rejected',
  'belt_rank_created',
  'belt_rank_updated',
  'belt_rank_deleted',
  'belt_exam_created',
  'belt_exam_updated',
  'belt_exam_deleted',
  'belt_exam_approved',
  'belt_exam_rejected',
  'belt_exam_completed',
  'belt_exam_results_locked',
  'belt_exam_results_unlocked',
  'exam_candidates_added',
  'exam_candidates_reviewed',
  'exam_fees_sent',
  'exam_registration_created',
  'exam_result_recorded',
  'exam_result_created',
  'exam_result_updated',
  'exam_result_deleted',
  'exam_result_approved',
  'exam_result_rejected',
  'exam_results_imported',
  'invoice_issued',
  'invoice_created',
  'invoice_updated',
  'invoice_deleted',
  'invoices_batch_created',
  'other_fees_created',
  'tuition_generated',
  'tuition_rate_created',
  'tuition_rate_updated',
  'tuition_rate_deleted',
  'tuition_relief_created',
  'tuition_relief_approved',
  'tuition_relief_rejected',
  'payment_created',
  'payment_succeeded',
  'payment_failed',
  'payment_confirmed_cash',
  'payment_flagged',
  'payment_refunded',
  'consent_granted',
  'consent_revoked',
  'announcement_created',
  'announcement_updated',
  'announcement_deleted',
  'announcement_published',
  'user_created',
  'user_updated',
  'user_deactivated',
  'profile_updated',
  'role_created',
  'role_updated',
  'role_deleted',
  'permissions_updated',
  'settings_updated',
  'system_setting_created',
  'system_setting_updated',
  'system_setting_deleted',
  'system_exported',
  'discount_code_created',
  'discount_code_updated',
  'discount_code_deleted',
  'discount_code_applied',
  'leave_request_created',
  'leave_request_updated',
  'leave_request_reviewed',
  'leave_request_cancelled',
  'leave_request_deleted',
  'proposal_created',
  'proposal_updated',
  'proposal_deleted',
  'proposal_reviewed',
  'proposal_bulk_reviewed',
  'evaluation_recorded',
  'evaluation_updated',
  'evaluation_deleted',
  'student_profile_self_updated',
  'ward_created',
  'ward_updated',
  'ward_deleted',
  'club_created',
  'club_updated',
  'club_deleted',
  'club_instructor_assigned',
  'club_instructor_unassigned',
  'venue_created',
  'venue_updated',
  'venue_deleted',
  'master_created',
  'master_updated',
  'master_wards_updated',
  'master_deleted',
  'instructor_created',
  'instructor_updated',
  'instructor_deleted',
] as const;

export type AuditEvent = (typeof AUDIT_EVENTS)[number];

export interface AuditEntry {
  userId?: string;
  event: AuditEvent;
  ip?: string;
  success: boolean;
  detail?: string;
  provinceId?: string | null;
  actorName?: string | null;
  actorRole?: string | null;
  entityType?: string;
  entityId?: string;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  scopeSnapshot?: Record<string, unknown> | null;
  reason?: string;
  requestId?: string;
}

const BATCH_SIZE = 50;
const MAX_QUEUE_SIZE = 10_000;
const FLUSH_INTERVAL_MS = 5_000;

/**
 * Async batched audit writes (plan 4.1). record() never awaits the database and
 * never throws into the request path. Failed batches retain stable IDs for
 * idempotent retry; bounded buffering and failures are observable without PII.
 */
@Injectable()
export class AuditService implements OnModuleInit, OnModuleDestroy {
  private readonly queue: Prisma.AuditLogCreateManyInput[] = [];
  private flushPromise: Promise<void> | null = null;
  private consecutiveFailures = 0;
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  record(entry: AuditEntry): void {
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.logger.error({ event: 'audit_queue_capacity_exceeded', buffered: this.queue.length });
      return;
    }
    const ctx = requestContext.get();
    const actor = ctx?.actor;
    const defaultScopeSnapshot: Record<string, unknown> | undefined =
      actor !== undefined
        ? {
            actorScope: actor.scopeLevel,
            provinceId: actor.provinceId,
            wardId: actor.wardId,
            clubId: actor.clubId,
          }
        : undefined;
    const resolvedScopeSnapshot =
      entry.scopeSnapshot !== undefined ? (entry.scopeSnapshot ?? undefined) : defaultScopeSnapshot;
    const resolvedProvinceId =
      entry.provinceId !== undefined ? entry.provinceId : (actor?.provinceId ?? undefined);
    const resolvedActorName =
      entry.actorName !== undefined ? entry.actorName : (actor?.name ?? undefined);
    const resolvedActorRole =
      entry.actorRole !== undefined ? entry.actorRole : (actor?.role ?? undefined);
    const resolvedRequestId = entry.requestId ?? ctx?.requestId;

    this.queue.push({
      eventId: randomUUID(),
      userId: entry.userId ?? actor?.id,
      event: entry.event,
      ip: entry.ip,
      success: entry.success,
      detail: entry.detail?.slice(0, 500),
      provinceId: resolvedProvinceId ?? undefined,
      actorName: resolvedActorName?.slice(0, 150),
      actorRole: resolvedActorRole?.slice(0, 50),
      entityType: entry.entityType?.slice(0, 50),
      entityId: entry.entityId,
      beforeData: sanitizeAuditSnapshot(entry.beforeData),
      afterData: sanitizeAuditSnapshot(entry.afterData),
      scopeSnapshot: resolvedScopeSnapshot as Prisma.InputJsonValue | undefined,
      reason: entry.reason?.slice(0, 500),
      requestId: resolvedRequestId?.slice(0, 64),
    });
    if (this.queue.length >= BATCH_SIZE && this.flushPromise === null) {
      this.startFlush();
    }
  }

  /** Awaits the in-flight flush, then drains whatever is queued. */
  async flush(): Promise<void> {
    if (this.flushPromise === null) {
      this.startFlush();
    }
    await this.flushPromise;
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    await this.flush();
    if (this.queue.length > 0) {
      this.logger.error({ event: 'audit_shutdown_pending', buffered: this.queue.length });
    }
  }

  private startFlush(): void {
    this.flushPromise = this.drain().finally(() => {
      this.flushPromise = null;
    });
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, BATCH_SIZE);
      try {
        await this.prisma.auditLog.createMany({ data: batch, skipDuplicates: true });
        this.consecutiveFailures = 0;
      } catch {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures < 3) {
          this.queue.unshift(...batch);
          this.logger.error({ event: 'audit_flush_failed', buffered: this.queue.length });
          return;
        }
        for (const row of batch) {
          try {
            await this.prisma.auditLog.createMany({ data: [row], skipDuplicates: true });
          } catch {
            this.logger.error({ event: 'audit_row_dropped', auditEvent: row.event });
          }
        }
        this.consecutiveFailures = 0;
      }
    }
  }
}
