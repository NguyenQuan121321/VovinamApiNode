import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Logger } from 'pino';
import bcrypt from 'bcryptjs';
import { Prisma, type User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EnvService } from '../config/env.service';
import { APP_LOGGER } from '../logging/pino-logger.factory';
import { parseDurationSeconds } from '../common/duration';
import { SHARED_STORE, type SharedStore } from '../common/shared-store';
import { AuditService } from './audit/audit.service';
import type { MailPort } from './mail/mail.port';
import { MAIL_PORT } from './mail/mail.port';
import { validatePasswordPolicy } from './domain/password-policy';
import { RefreshTokenService } from './domain/refresh-token.service';
import { TokenService, type ActionPurpose } from './domain/token.service';
import { CAPTCHA_THRESHOLD, LOCK_THRESHOLD, LoginThrottleService } from './login-throttle.service';
import { CaptchaService } from './captcha.service';
import {
  isValidPhone,
  normalizePhone,
  parseIdentifier,
  type Identifier,
} from './domain/identifier';
import type {
  ChangeEmailRequestDto,
  ChangePasswordDto,
  SensitiveOperationDto,
} from './dto/account.dto';
import type {
  EmailOnlyDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/auth.dto';

const BCRYPT_COST = 10;
/**
 * Fixed bcrypt hash used when the account does not exist so that wrong-password and
 * unknown-user logins take the same time (anti-enumeration, plan 4.1 / S-09).
 */
const DUMMY_BCRYPT_HASH = '$2b$10$NhGOVd9LBjmyZWLYA9Lg7.uHTwsOtrAbH.64DYbRgVKWS5MuWl9ii'; // nosemgrep: generic.secrets.security.detected-bcrypt-hash
const VERIFY_EMAIL_TTL_SECONDS = 86_400;
const RESET_PASSWORD_TTL_SECONDS = 900;
const USED_TOKEN_RETENTION_MS = 7 * 86_400_000;
const NEW_IP_WINDOW_DAYS = 30;
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
export const INVALID_TOKEN_MESSAGE = 'Invalid or expired token';
/** UC-01.01 A4: the locked answer is identical for existing and unknown identifiers. */
export const LOCKED_MESSAGE = 'Too many failed login attempts';
/** UC-01.01 A3: the captcha-required answer never reveals identifier existence. */
export const CAPTCHA_REQUIRED_MESSAGE = 'CAPTCHA required';

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
}

/** One selectable account of a requiresAccountSelection list (UC-01.01 A1). */
export interface AccountChoice {
  accountId: string;
  email: string;
  fullName: string | null;
  role: string;
  scopeLevel: string | null;
}

export interface LoginResult {
  tokens?: SessionTokens;
  user?: PublicUser;
  requiresAccountSelection?: boolean;
  accounts?: AccountChoice[];
}

export interface PublicUser {
  id: string;
  email: string;
  role: string;
  emailVerified: boolean;
  createdAt: Date;
}

type LoginCandidate = User & { roleRef?: { code: string } | null };

@Injectable()
export class AuthService {
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly env: EnvService,
    private readonly tokens: TokenService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly audit: AuditService,
    private readonly throttle: LoginThrottleService,
    private readonly captcha: CaptchaService,
    @Inject(MAIL_PORT) private readonly mail: MailPort,
    @Inject(SHARED_STORE) private readonly store: SharedStore,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {
    this.refreshTtlSeconds = parseDurationSeconds(env.refreshTokenTtl);
  }

  // ── Registration and single-use token flows ─────────────────────────────────

  async register(
    dto: RegisterDto,
    ip?: string,
  ): Promise<{ email: string; requiresVerification: boolean }> {
    if (!validatePasswordPolicy(dto.password, [dto.email, dto.email.split('@')[0] ?? ''])) {
      throw new BadRequestException(
        'Password must be at least 8 characters, contain letters and digits, and not include your email',
      );
    }
    if (dto.role === 'STUDENT' && yearsFrom(new Date(dto.dateOfBirth)) < 18) {
      // Minors never self-register (plan 7.1 / S-06): a parent registers and links them.
      throw new BadRequestException('Students under 18 must be registered by a parent or guardian');
    }
    let phone: string | null = null;
    if (dto.phone !== undefined && dto.phone !== '') {
      phone = normalizePhone(dto.phone);
      if (!isValidPhone(phone)) {
        throw new BadRequestException('Invalid phone number format');
      }
      await this.assertPhoneCap(phone);
    }
    const normalizedEmail = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing !== null) {
      // Anti-enumeration: identical response either way; the existing account is notified.
      this.audit.record({ event: 'register_duplicate', success: true, ip });
      await this.notify(
        normalizedEmail,
        'REGISTER_DUPLICATE',
        'Registration attempt for an existing account',
        'Someone tried to register with this email. If this was you, use password recovery instead.',
      );
      return { email: normalizedEmail, requiresVerification: true };
    }
    const role = await this.prisma.role.findUnique({
      where: { code: dto.role },
      select: { id: true },
    });
    const defaultProvince =
      (await this.prisma.province.findUnique({ where: { code: 'HCM' }, select: { id: true } })) ??
      (await this.prisma.province.findFirst({
        where: { status: 'ACTIVE' },
        orderBy: [{ code: 'asc' }],
        select: { id: true },
      }));
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_COST);
    let user: User;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const person = await this.createPersonSafely(tx, {
          fullName: dto.fullName,
          email: normalizedEmail,
          phone,
        });
        return tx.user.create({
          data: {
            email: normalizedEmail,
            passwordHash,
            role: dto.role,
            personId: person.id,
            roleId: role?.id,
            provinceId: defaultProvince?.id ?? null,
            scopeLevel: 'SELF',
          },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        this.audit.record({ event: 'register_duplicate', success: true, ip });
        return { email: normalizedEmail, requiresVerification: true };
      }
      throw error;
    }
    const token = this.tokens.signActionToken(user.id, 'VERIFY_EMAIL', VERIFY_EMAIL_TTL_SECONDS);
    await this.notify(
      user.email,
      'VERIFY_EMAIL',
      'Verify your email',
      `Use this token to verify your email (valid 24 hours): ${token}`,
    );
    this.audit.record({ userId: user.id, event: 'register', success: true, ip });
    return { email: user.email, requiresVerification: true };
  }

  /**
   * Identity row for a new account (v20 `people`). When another identity already
   * holds the lowercased email (case-twin registration), the new identity is
   * created without an email: the account keeps its exact users.email for login
   * and nothing else is claimed (same posture as the migration's case-twin
   * resolution).
   */
  private async createPersonSafely(
    tx: Prisma.TransactionClient,
    data: {
      fullName: string;
      email: string;
      phone: string | null;
    },
  ): Promise<{ id: string }> {
    const existingPerson = await tx.person.findUnique({
      where: { email: data.email },
      select: { id: true },
    });
    return tx.person.create({
      data: {
        ...data,
        email: existingPerson === null || existingPerson === undefined ? data.email : null,
      },
      select: { id: true },
    });
  }

  /** R8: refuses to attach a phone when the active-account cap is already reached. */
  private async assertPhoneCap(phone: string, excludePersonId?: string): Promise<void> {
    const count = await this.prisma.user.count({
      where: {
        deletedAt: null,
        isActive: true,
        person: {
          phone,
          ...(excludePersonId === undefined ? {} : { id: { not: excludePersonId } }),
        },
      },
    });
    if (count >= this.env.authMaxAccountsPerPhone) {
      throw new BadRequestException('Phone number is linked to too many accounts');
    }
  }

  async verifyEmail(dto: VerifyEmailDto, ip?: string): Promise<{ emailVerified: boolean }> {
    const { userId, jti } = this.parseActionToken(dto.token, 'VERIFY_EMAIL');
    try {
      await this.prisma.$transaction([
        this.prisma.usedToken.create({
          data: {
            jti,
            userId,
            purpose: 'VERIFY_EMAIL',
            expiresAt: new Date(Date.now() + USED_TOKEN_RETENTION_MS),
          },
        }),
        this.prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } }),
      ]);
    } catch {
      // Replay of a consumed token hits the used_tokens unique constraint.
      throw new BadRequestException(INVALID_TOKEN_MESSAGE);
    }
    this.audit.record({ userId, event: 'email_verified', success: true, ip });
    return { emailVerified: true };
  }

  /** Uniform response regardless of account existence (anti-enumeration). */
  async resendVerification(dto: EmailOnlyDto, ip?: string): Promise<{ sent: boolean }> {
    const trimmed = dto.email.trim();
    const user =
      (await this.prisma.user.findUnique({ where: { email: trimmed } })) ??
      (trimmed.toLowerCase() !== trimmed
        ? await this.prisma.user.findUnique({ where: { email: trimmed.toLowerCase() } })
        : null);
    if (
      user !== null &&
      user.deletedAt === null &&
      user.isActive &&
      user.emailVerifiedAt === null
    ) {
      const token = this.tokens.signActionToken(user.id, 'VERIFY_EMAIL', VERIFY_EMAIL_TTL_SECONDS);
      // Per-account mail budget (plan 4.1): beyond 5/hour the mail is silently
      // skipped while the response stays uniform (anti-enumeration, plan 5.1).
      if (this.store.increment(`mail:VERIFY_EMAIL:${user.id}`, 3_600_000) <= 5) {
        await this.notify(
          user.email,
          'VERIFY_EMAIL',
          'Verify your email',
          `Use this token to verify your email (valid 24 hours): ${token}`,
        );
      }
      this.audit.record({ userId: user.id, event: 'email_verification_resent', success: true, ip });
    }
    return { sent: true };
  }

  async forgotPassword(dto: EmailOnlyDto, ip?: string): Promise<{ sent: boolean }> {
    const trimmed = dto.email.trim();
    const user =
      (await this.prisma.user.findUnique({ where: { email: trimmed } })) ??
      (trimmed.toLowerCase() !== trimmed
        ? await this.prisma.user.findUnique({ where: { email: trimmed.toLowerCase() } })
        : null);
    if (user !== null && user.deletedAt === null && user.isActive) {
      const token = this.tokens.signActionToken(
        user.id,
        'RESET_PASSWORD',
        RESET_PASSWORD_TTL_SECONDS,
      );
      // Same per-account mail budget as resend-verification (plan 4.1).
      if (this.store.increment(`mail:RESET_PASSWORD:${user.id}`, 3_600_000) <= 5) {
        await this.notify(
          user.email,
          'RESET_PASSWORD',
          'Password recovery',
          `Use this token to reset your password (valid 15 minutes): ${token}`,
        );
      }
      this.audit.record({ userId: user.id, event: 'password_reset_requested', success: true, ip });
    }
    return { sent: true };
  }

  async resetPassword(dto: ResetPasswordDto, ip?: string): Promise<{ reset: boolean }> {
    if (!validatePasswordPolicy(dto.password, [])) {
      throw new BadRequestException(
        'Password must be at least 8 characters and contain letters and digits',
      );
    }
    const { userId, jti } = this.parseActionToken(dto.token, 'RESET_PASSWORD');
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_COST);
    try {
      await this.prisma.$transaction([
        this.prisma.usedToken.create({
          data: {
            jti,
            userId,
            purpose: 'RESET_PASSWORD',
            expiresAt: new Date(Date.now() + USED_TOKEN_RETENTION_MS),
          },
        }),
        this.prisma.user.update({
          where: { id: userId },
          data: { passwordHash, pwdVersion: { increment: 1 } },
        }),
        this.prisma.session.updateMany({
          where: { userId, revoked: false },
          data: { revoked: true },
        }),
        this.prisma.refreshToken.updateMany({
          where: { userId, revoked: false },
          data: { revoked: true },
        }),
      ]);
    } catch {
      // Replay of a consumed token hits the used_tokens unique constraint.
      throw new BadRequestException(INVALID_TOKEN_MESSAGE);
    }
    this.audit.record({ userId, event: 'password_reset', success: true, ip });
    return { reset: true };
  }

  // ── Login / refresh / logout ─────────────────────────────────────────────────

  /**
   * UC-01.01 v20: email OR Vietnamese-phone login with the Redis failure counter,
   * one-shot SVG CAPTCHA from the 3rd failure and the 10-minute lock (HTTP 423).
   * When several active accounts share a phone and the password matches more than
   * one, the answer is a selection list — the follow-up call re-submits the
   * identifier + password + accountId and the password is re-verified against
   * THAT account before any session is issued (never a session from the id alone).
   */
  async login(dto: LoginDto, ip?: string, userAgent?: string): Promise<LoginResult> {
    const rawIdentifier = dto.identifier ?? dto.email;
    if (rawIdentifier === undefined || rawIdentifier === '') {
      throw new BadRequestException('identifier or email is required');
    }
    const identifier = parseIdentifier(rawIdentifier);
    if (identifier === null) {
      throw new BadRequestException('Invalid identifier format');
    }

    // Lock check first (UC-01.01 basic flow step 4): a locked identifier never
    // reaches credential verification. The answer is identical for unknown
    // identifiers (nothing is revealed).
    const lockSeconds = await this.throttle.lockRemainingSeconds(identifier.value);
    if (lockSeconds > 0) {
      throw new HttpException(
        {
          message: LOCKED_MESSAGE,
          data: { locked: true, retryAfterSeconds: lockSeconds },
        },
        423,
      );
    }

    await this.enforceCaptchaGate(identifier.value, dto);

    const candidates = await this.resolveAccounts(identifier);
    const targeted =
      dto.accountId === undefined ? candidates : candidates.filter((u) => u.id === dto.accountId);

    const matches: LoginCandidate[] = [];
    for (const candidate of targeted) {
      if (await bcrypt.compare(dto.password, candidate.passwordHash)) {
        matches.push(candidate);
      }
    }
    if (matches.length === 0) {
      if (targeted.length === 0) {
        // Timing equalization for unknown identifiers or non-matching accountId (plan 4.1 / S-09).
        await bcrypt.compare(dto.password, DUMMY_BCRYPT_HASH);
      }
      await this.registerLoginFailure(
        identifier,
        ip,
        targeted.length === 1 ? targeted[0] : undefined,
      );
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    if (matches.length > 1) {
      // UC-01.01 A1: several active accounts match — no session, reset failure counter
      // (the password was correct). The list is capped by the R8 limit.
      await this.throttle.clearFailures(identifier.value);
      this.audit.record({ event: 'login_account_selection', success: true, ip });
      const persons = await this.prisma.person.findMany({
        where: {
          id: { in: matches.map((m) => m.personId).filter((id): id is string => id !== null) },
        },
        select: { id: true, fullName: true },
      });
      const nameByPerson = new Map(persons.map((person) => [person.id, person.fullName]));
      return {
        requiresAccountSelection: true,
        accounts: matches.slice(0, this.env.authMaxAccountsPerPhone).map((user) => ({
          accountId: user.id,
          email: user.email,
          fullName: user.personId !== null ? (nameByPerson.get(user.personId) ?? null) : null,
          role: user.roleRef?.code ?? user.role,
          scopeLevel: user.scopeLevel ?? null,
        })),
      };
    }
    const user = matches[0] as LoginCandidate;

    if (user.deletedAt !== null || !user.isActive) {
      await this.notify(
        user.email,
        'LOGIN_BLOCKED_DISABLED',
        'Sign-in attempt on a disabled account',
        'A correct password was used for an account that is no longer active. No action is needed if this was you.',
      );
      this.audit.record({
        userId: user.id,
        event: 'login_failed',
        success: false,
        ip,
        detail: 'disabled',
      });
      const count = await this.throttle.recordFailure(identifier.value);
      if (count >= LOCK_THRESHOLD) {
        throw await this.lockedException(identifier.value);
      }
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    if (user.lockedUntil !== null && user.lockedUntil > new Date()) {
      await this.notify(
        user.email,
        'LOGIN_BLOCKED_LOCKED',
        'Sign-in attempt on a temporarily locked account',
        'Your account is temporarily locked after repeated failed sign-ins. Try again later.',
      );
      this.audit.record({ userId: user.id, event: 'login_locked', success: false, ip });
      const count = await this.throttle.recordFailure(identifier.value);
      if (count >= LOCK_THRESHOLD) {
        throw await this.lockedException(identifier.value);
      }
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    if (user.emailVerifiedAt === null) {
      await this.notify(
        user.email,
        'LOGIN_BLOCKED_UNVERIFIED',
        'Verify your email to sign in',
        'A sign-in was attempted before the email address was verified. Check your inbox for the verification token.',
      );
      this.audit.record({
        userId: user.id,
        event: 'login_failed',
        success: false,
        ip,
        detail: 'unverified',
      });
      const count = await this.throttle.recordFailure(identifier.value);
      if (count >= LOCK_THRESHOLD) {
        throw await this.lockedException(identifier.value);
      }
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    // Success (UC-01.01 postcondition): clear both Redis counter and DB lockout state, then issue.
    await this.throttle.clearFailures(identifier.value);
    if (user.failedLoginAttempts > 0 || user.lockedUntil !== null) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lockedUntil: null },
      });
    }
    const tokens = await this.issueSession(user.id, ip, userAgent);
    await this.alertOnNewIp(user, ip);
    this.audit.record({ userId: user.id, event: 'login', success: true, ip });
    return { tokens, user: toPublicUser(user, user.roleRef?.code ?? user.role) };
  }

  /**
   * CAPTCHA gate (UC-01.01 A3): from the 3rd recorded failure every attempt must
   * carry token + answer. A missing challenge is a malformed request (400, no
   * attempt consumed); a wrong/expired/reused one IS a failed attempt (400 with
   * the remaining attempts, or the 423 lock when it reaches the threshold).
   */
  private async enforceCaptchaGate(identifier: string, dto: LoginDto): Promise<void> {
    const failCount = await this.throttle.failCount(identifier);
    if (failCount < CAPTCHA_THRESHOLD) {
      return;
    }
    const remaining = Math.max(0, LOCK_THRESHOLD - failCount);
    if (dto.captchaToken === undefined || dto.captchaAnswer === undefined) {
      throw new HttpException(
        {
          message: CAPTCHA_REQUIRED_MESSAGE,
          data: { captchaRequired: true, remainingAttempts: remaining },
        },
        400,
      );
    }
    const solved = await this.captcha.consume(dto.captchaToken, dto.captchaAnswer);
    if (!solved) {
      const count = await this.throttle.recordFailure(identifier);
      if (count >= LOCK_THRESHOLD) {
        throw await this.lockedException(identifier);
      }
      throw new HttpException(
        {
          message: CAPTCHA_REQUIRED_MESSAGE,
          data: { captchaRequired: true, remainingAttempts: Math.max(0, LOCK_THRESHOLD - count) },
        },
        400,
      );
    }
  }

  /** Records one failed attempt against the identifier; answers 423 at the threshold. */
  private async registerLoginFailure(
    identifier: Identifier,
    ip: string | undefined,
    targetUser: User | undefined,
  ): Promise<void> {
    const count = await this.throttle.recordFailure(identifier.value);
    if (targetUser !== undefined) {
      // Per-account DB lockout stays on the single-target (email) path — it keeps
      // the ACCOUNT_LOCKED alert and the account state; phone logins are protected
      // by the identifier counter alone (V20-02 decisions).
      await this.registerFailedAttempt(targetUser, ip);
    } else {
      this.audit.record({ event: 'login_failed', success: false, ip, detail: 'unknown account' });
    }
    if (count >= LOCK_THRESHOLD) {
      throw await this.lockedException(identifier.value);
    }
  }

  private async lockedException(identifier: string): Promise<HttpException> {
    const retryAfterSeconds = await this.throttle.lockRemainingSeconds(identifier);
    return new HttpException(
      { message: LOCKED_MESSAGE, data: { locked: true, retryAfterSeconds } },
      423,
    );
  }

  /**
   * Candidate accounts for an identifier (UC-01.01 step 5). Emails resolve
   * exactly (legacy posture) first, then through the linked identity's
   * lowercased email; phones resolve through people.phone (normalized), bounded
   * by the R8 cap. Only ACTIVE, non-deleted accounts are candidates.
   */
  private async resolveAccounts(identifier: Identifier): Promise<LoginCandidate[]> {
    if (identifier.kind === 'email') {
      const byEmail = await this.prisma.user.findUnique({
        where: { email: identifier.value },
        include: { roleRef: { select: { code: true } } },
      });
      if (byEmail !== null) {
        return [byEmail];
      }
      const person = await this.prisma.person.findUnique({
        where: { email: identifier.value },
        include: { userAccount: { include: { roleRef: { select: { code: true } } } } },
      });
      return person?.userAccount !== null && person?.userAccount !== undefined
        ? [person.userAccount]
        : [];
    }
    // Phone login (UC-01.01 A1): only ACTIVE, non-deleted accounts are selectable
    // candidates, bounded by the R8 per-phone cap.
    return this.prisma.user.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        person: { phone: identifier.value },
      },
      include: { roleRef: { select: { code: true } } },
      orderBy: { createdAt: 'asc' },
      take: this.env.authMaxAccountsPerPhone,
    });
  }

  /** Issues a session plus access/refresh pair. Caller must have fully authenticated the user. */
  async issueSession(userId: string, ip?: string, userAgent?: string): Promise<SessionTokens> {
    const expiresAt = new Date(Date.now() + this.refreshTtlSeconds * 1000);
    const refreshToken = this.refreshTokens.generate();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { roleRef: { select: { code: true } } },
    });
    const session = await this.prisma.$transaction(async (tx) => {
      const created = await tx.session.create({ data: { userId, ip, userAgent, expiresAt } });
      await tx.refreshToken.create({
        data: {
          userId,
          sessionId: created.id,
          tokenHash: this.refreshTokens.hash(refreshToken),
          expiresAt,
        },
      });
      return created;
    });
    const roleCode = user.roleRef?.code ?? user.role;
    return {
      accessToken: this.tokens.signAccessToken(
        { id: user.id, role: roleCode, pwdVersion: user.pwdVersion },
        session.id,
      ),
      refreshToken,
      sessionId: session.id,
    };
  }

  /**
   * Rotation with reuse detection (plan 5.1 / S-08): replaying a consumed token (or
   * losing the atomic revoke race) revokes EVERY session of the user and raises an
   * out-of-band alert.
   */
  async refresh(refreshToken: string, ip?: string): Promise<SessionTokens> {
    const tokenHash = this.refreshTokens.hash(refreshToken);
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: { include: { roleRef: { select: { code: true } } } } },
    });
    if (row === null) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    const user = row.user;
    if (row.revoked) {
      await this.revokeEverythingForUser(user.id, ip);
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    if (row.expiresAt <= new Date()) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    // Atomic single-consumption: only one concurrent caller wins the revoke.
    const consumed = await this.prisma.refreshToken.updateMany({
      where: { id: row.id, revoked: false },
      data: { revoked: true },
    });
    if (consumed.count === 0) {
      await this.revokeEverythingForUser(user.id, ip);
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    if (user.deletedAt !== null || !user.isActive || user.emailVerifiedAt === null) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    const session = await this.prisma.session.findUniqueOrThrow({ where: { id: row.sessionId } });
    if (session.revoked || session.expiresAt <= new Date()) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    const nextExpiresAt = new Date(Date.now() + this.refreshTtlSeconds * 1000);
    const nextRefresh = this.refreshTokens.generate();
    await this.prisma.$transaction([
      this.prisma.refreshToken.create({
        data: {
          userId: user.id,
          sessionId: row.sessionId,
          tokenHash: this.refreshTokens.hash(nextRefresh),
          expiresAt: nextExpiresAt,
        },
      }),
      this.prisma.session.update({
        where: { id: row.sessionId },
        data: { lastActiveAt: new Date(), expiresAt: nextExpiresAt },
      }),
    ]);
    const roleCode = user.roleRef?.code ?? user.role;
    return {
      accessToken: this.tokens.signAccessToken(
        { id: user.id, role: roleCode, pwdVersion: user.pwdVersion },
        row.sessionId,
      ),
      refreshToken: nextRefresh,
      sessionId: row.sessionId,
    };
  }

  async logout(
    accessToken: string,
    jti: string,
    sessionId: string,
    ip?: string,
  ): Promise<{ loggedOut: boolean }> {
    const ttlMs = Math.max(1_000, this.tokens.remainingLifetimeSeconds(accessToken) * 1000);
    await this.prisma.$transaction([
      this.prisma.session.updateMany({
        where: { id: sessionId, revoked: false },
        data: { revoked: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { sessionId, revoked: false },
        data: { revoked: true },
      }),
    ]);
    this.store.set(`jti:denylist:${jti}`, true, ttlMs);
    this.audit.record({ event: 'logout', success: true, ip });
    return { loggedOut: true };
  }

  async logoutAll(
    userId: string,
    currentJti: string,
    ip?: string,
  ): Promise<{ loggedOut: boolean }> {
    await this.prisma.$transaction([
      this.prisma.session.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
      // pwd_version bump instantly kills every remaining access token (plan 4.1).
      this.prisma.user.update({ where: { id: userId }, data: { pwdVersion: { increment: 1 } } }),
    ]);
    this.store.set(`jti:denylist:${currentJti}`, true, this.tokens.accessTtlMs);
    this.audit.record({ userId, event: 'logout_all', success: true, ip });
    return { loggedOut: true };
  }

  async listSessions(userId: string): Promise<Array<Record<string, unknown>>> {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revoked: false, expiresAt: { gt: new Date() } },
      orderBy: { lastActiveAt: 'desc' },
    });
    return sessions.map((s) => ({
      id: s.id,
      ip: s.ip,
      userAgent: s.userAgent,
      deviceName: s.deviceName,
      lastActiveAt: s.lastActiveAt,
      createdAt: s.createdAt,
    }));
  }

  async revokeSession(userId: string, sessionId: string, ip?: string): Promise<void> {
    const updated = await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revoked: false },
      data: { revoked: true },
    });
    if (updated.count === 0) {
      // Uniform 401: no existence disclosure for foreign or already-revoked sessions.
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    await this.prisma.refreshToken.updateMany({
      where: { sessionId, revoked: false },
      data: { revoked: true },
    });
    this.audit.record({ userId, event: 'session_revoked', success: true, ip, detail: sessionId });
  }

  async auditLog(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
  }> {
    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where: { userId } }),
    ]);
    return {
      items: items.map((entry) => ({
        id: entry.id,
        event: entry.event,
        ip: entry.ip,
        success: entry.success,
        detail: entry.detail,
        createdAt: entry.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  // ── Account lifecycle ───────────────────────────────────────────────────────

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    currentJti: string,
    ip?: string,
  ): Promise<{ changed: boolean }> {
    if (!validatePasswordPolicy(dto.newPassword, [])) {
      throw new BadRequestException(
        'Password must be at least 8 characters and contain letters and digits',
      );
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.verifySensitiveCredentials(user, dto.currentPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: await bcrypt.hash(dto.newPassword, BCRYPT_COST),
          pwdVersion: { increment: 1 },
        },
      }),
      this.prisma.session.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
    ]);
    this.store.set(`jti:denylist:${currentJti}`, true, this.tokens.accessTtlMs);
    this.audit.record({ userId, event: 'password_changed', success: true, ip });
    return { changed: true };
  }

  async requestChangeEmail(
    userId: string,
    dto: ChangeEmailRequestDto,
    ip?: string,
  ): Promise<{ sent: boolean }> {
    const normalizedNewEmail = dto.newEmail.trim().toLowerCase();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.verifySensitiveCredentials(user, dto.currentPassword);
    const taken = await this.prisma.user.findUnique({ where: { email: normalizedNewEmail } });
    if (taken !== null) {
      throw new ConflictException('Email already in use');
    }
    const token = this.tokens.signActionToken(
      userId,
      'CHANGE_EMAIL',
      VERIFY_EMAIL_TTL_SECONDS,
      normalizedNewEmail,
    );
    await this.notify(
      normalizedNewEmail,
      'CHANGE_EMAIL',
      'Confirm your new email address',
      `Use this token to confirm the email change (valid 24 hours): ${token}`,
    );
    this.audit.record({ userId, event: 'email_change_requested', success: true, ip });
    return { sent: true };
  }

  async confirmChangeEmail(token: string, ip?: string): Promise<{ changed: boolean }> {
    const { userId, jti, target } = this.parseActionToken(token, 'CHANGE_EMAIL');
    if (target === undefined) {
      throw new BadRequestException(INVALID_TOKEN_MESSAGE);
    }
    const taken = await this.prisma.user.findUnique({ where: { email: target } });
    if (taken !== null) {
      throw new ConflictException('Email already in use');
    }
    const normalizedEmail = target.toLowerCase();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.usedToken.create({
          data: {
            jti,
            userId,
            purpose: 'CHANGE_EMAIL',
            expiresAt: new Date(Date.now() + USED_TOKEN_RETENTION_MS),
          },
        });
        const currentUser = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { personId: true },
        });
        await tx.user.update({
          where: { id: userId },
          data: { email: target, emailVerifiedAt: new Date(), pwdVersion: { increment: 1 } },
        });
        if (currentUser.personId !== null) {
          const otherOwner = await tx.person.findUnique({
            where: { email: normalizedEmail },
            select: { id: true },
          });
          await tx.person.update({
            where: { id: currentUser.personId },
            data: {
              email:
                otherOwner === null || otherOwner.id === currentUser.personId
                  ? normalizedEmail
                  : null,
            },
          });
        }
        await tx.session.updateMany({
          where: { userId, revoked: false },
          data: { revoked: true },
        });
        await tx.refreshToken.updateMany({
          where: { userId, revoked: false },
          data: { revoked: true },
        });
      });
    } catch {
      throw new BadRequestException(INVALID_TOKEN_MESSAGE);
    }
    this.audit.record({ userId, event: 'email_changed', success: true, ip, detail: target });
    return { changed: true };
  }

  async deactivate(
    userId: string,
    dto: SensitiveOperationDto,
    currentJti: string,
    ip?: string,
  ): Promise<{ deactivated: boolean }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.verifySensitiveCredentials(user, dto.password);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { deletedAt: new Date(), isActive: false },
      }),
      this.prisma.session.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
    ]);
    this.store.set(`jti:denylist:${currentJti}`, true, this.tokens.accessTtlMs);
    this.audit.record({ userId, event: 'account_deactivated', success: true, ip });
    return { deactivated: true };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  private async registerFailedAttempt(user: User, ip?: string): Promise<void> {
    const attempts = user.failedLoginAttempts + 1;
    const shouldLock = attempts >= this.env.maxLoginAttempts;
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginAttempts: shouldLock ? 0 : attempts,
        lockedUntil: shouldLock
          ? new Date(Date.now() + parseDurationSeconds(this.env.loginLockoutDuration) * 1000)
          : null,
      },
    });
    if (shouldLock) {
      this.audit.record({ userId: user.id, event: 'account_locked', success: false, ip });
      await this.notify(
        user.email,
        'ACCOUNT_LOCKED',
        'Account temporarily locked',
        'Too many failed sign-ins locked your account temporarily.',
      );
    }
    this.audit.record({ userId: user.id, event: 'login_failed', success: false, ip });
  }

  private async alertOnNewIp(user: User, ip?: string): Promise<void> {
    if (ip === undefined || ip === '') {
      return;
    }
    const since = new Date(Date.now() - NEW_IP_WINDOW_DAYS * 86_400_000);
    const known = await this.prisma.auditLog.count({
      where: { userId: user.id, event: 'login', success: true, ip, createdAt: { gte: since } },
    });
    if (known === 0) {
      await this.notify(
        user.email,
        'LOGIN_NEW_IP',
        'New location sign-in',
        `A sign-in to your account was recorded from a new IP address (${ip}). If this was not you, reset your password immediately.`,
      );
      this.audit.record({ userId: user.id, event: 'login_new_ip', success: true, ip });
    }
  }

  /** Signature/type/purpose check only; callers must consume the jti in used_tokens. */
  private parseActionToken(
    token: string,
    purpose: ActionPurpose,
  ): { userId: string; jti: string; target?: string } {
    let claims: { sub?: string; purpose?: ActionPurpose; jti?: string; target?: string };
    try {
      claims = this.tokens.verify(token, 'action') as typeof claims;
    } catch {
      // Signature, issuer, expiry or type mismatch: one uniform rejection (plan 9).
      throw new BadRequestException(INVALID_TOKEN_MESSAGE);
    }
    if (claims.sub === undefined || claims.jti === undefined || claims.purpose !== purpose) {
      throw new BadRequestException(INVALID_TOKEN_MESSAGE);
    }
    return { userId: claims.sub, jti: claims.jti, target: claims.target };
  }

  /** Inline confirmation for sensitive operations: current password (plan 4.2). */
  private async verifySensitiveCredentials(user: User, password: string): Promise<void> {
    const passwordOk = await bcrypt.compare(password, user.passwordHash);
    if (!passwordOk) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
  }

  private async revokeEverythingForUser(userId: string, ip?: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.session.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revoked: false },
        data: { revoked: true },
      }),
    ]);
    this.audit.record({ userId, event: 'token_reuse_detected', success: false, ip });
    const user = (await this.prisma.user.findUnique({ where: { id: userId } })) ?? null;
    if (user !== null) {
      await this.notify(
        user.email,
        'TOKEN_REUSE',
        'Security alert: all sessions were signed out',
        'A refresh token was reused, which usually means a token was stolen. All sessions have been revoked.',
      );
    }
    this.logger.warn({ userId }, 'refresh_token_reuse_detected');
  }

  private async notify(
    to: string,
    templateCode: string,
    subject: string,
    body: string,
  ): Promise<void> {
    try {
      await this.mail.send({ to, templateCode, subject, body });
    } catch (error) {
      this.logger.warn(
        { templateCode, err: error instanceof Error ? error.message : 'unknown' },
        'mail_send_failed',
      );
    }
  }
}

export function toPublicUser(user: User, roleCode?: string): PublicUser {
  return {
    id: user.id,
    email: user.email,
    role: roleCode ?? user.role,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt,
  };
}

function yearsFrom(date: Date): number {
  const now = new Date();
  let age = now.getUTCFullYear() - date.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - date.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < date.getUTCDate())) {
    age -= 1;
  }
  return age;
}
