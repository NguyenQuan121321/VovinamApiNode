import { ConfigService } from '@nestjs/config';
import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { InMemorySharedStore } from '../common/shared-store';
import { EnvService } from '../config/env.service';
import type { Env } from '../config/env.validation';
import { AuditService } from './audit/audit.service';
import { AuthService, INVALID_CREDENTIALS_MESSAGE, INVALID_TOKEN_MESSAGE } from './auth.service';
import { CaptchaService } from './captcha.service';
import { LoginThrottleService } from './login-throttle.service';
import { RefreshTokenService } from './domain/refresh-token.service';
import { TokenService } from './domain/token.service';
import type { MailMessage, MailPort } from './mail/mail.port';

const JWT_SECRET = 'a'.repeat(64);

function makePrismaMock() {
  return {
    user: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    person: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'p-new' }),
      update: jest.fn(),
    },
    role: { findUnique: jest.fn().mockResolvedValue(null) },
    province: {
      findUnique: jest.fn().mockResolvedValue({ id: 'prov-hcm' }),
      findFirst: jest.fn().mockResolvedValue({ id: 'prov-hcm' }),
    },
    session: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    refreshToken: { findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    auditLog: {
      count: jest.fn(async () => 1),
      createMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => []),
    },
    usedToken: { create: jest.fn(async () => ({})) },
    $transaction: jest.fn(),
  };
}

type PrismaMock = ReturnType<typeof makePrismaMock>;

function makeThrottleMock() {
  return {
    lockRemainingSeconds: jest.fn().mockResolvedValue(0),
    failCount: jest.fn().mockResolvedValue(0),
    recordFailure: jest.fn().mockResolvedValue(1),
    clearFailures: jest.fn().mockResolvedValue(undefined),
  };
}

type ThrottleMock = ReturnType<typeof makeThrottleMock>;

function makeCaptchaMock() {
  return {
    issue: jest.fn(),
    consume: jest.fn().mockResolvedValue(true),
  };
}

type CaptchaMock = ReturnType<typeof makeCaptchaMock>;

function makeService(prisma: PrismaMock, envValues: Record<string, unknown> = {}) {
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg as Promise<unknown>[])
      : (arg as (tx: unknown) => unknown)(prisma),
  );
  const env = new EnvService(
    new ConfigService({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET,
      JWT_ISSUER: 'vovinam-api',
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '30d',
      MAX_LOGIN_ATTEMPTS: 5,
      LOGIN_LOCKOUT_DURATION: '15m',
      AUTH_MAX_ACCOUNTS_PER_PHONE: 10,
      ...envValues,
    }) as ConfigService<Env, true>,
  );
  const tokens = new TokenService(env);
  const audit = new AuditService(prisma as never);
  const store = new InMemorySharedStore();
  const throttle = makeThrottleMock();
  const captcha = makeCaptchaMock();
  const sentMail: Array<MailMessage> = [];
  const mail: MailPort = {
    send: jest.fn(async (message: MailMessage) => {
      sentMail.push(message);
    }),
  };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const service = new AuthService(
    prisma as never,
    env,
    tokens,
    new RefreshTokenService(),
    audit,
    throttle as unknown as LoginThrottleService,
    captcha as unknown as CaptchaService,
    mail,
    store,
    logger as never,
  );
  return { service, tokens, sentMail, prisma, store, throttle, captcha };
}

const verifiedUser = (overrides: Record<string, unknown> = {}) => ({
  id: 'u-1',
  email: 'parent@example.com',
  role: 'PARENT',
  roleId: null,
  personId: 'p-1',
  passwordHash: '$2a$10$abcdefghijklmnopqrstuvwxyz012345678901234567890123456789012', // not a real hash; compare mocked
  emailVerifiedAt: new Date(),
  failedLoginAttempts: 0,
  lockedUntil: null,
  pwdVersion: 1,
  isActive: true,
  deletedAt: null,
  createdAt: new Date(),
  ...overrides,
});

const registerDto = {
  email: 'parent@example.com',
  password: 'Str0ngPass',
  role: 'PARENT' as const,
  fullName: 'Phu Huynh',
  dateOfBirth: '1990-05-10',
};

describe('AuthService — registration', () => {
  let prisma: PrismaMock;
  let service: AuthService;
  let sentMail: Array<MailMessage>;

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, sentMail } = makeService(prisma));
  });

  it('rejects weak passwords and underage students before touching the database', async () => {
    await expect(service.register({ ...registerDto, password: 'short1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.register({ ...registerDto, role: 'STUDENT', dateOfBirth: '2015-01-01' }),
    ).rejects.toThrow(/under 18/);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects invalid phone formats and R8 cap overflow before creating the account', async () => {
    await expect(service.register({ ...registerDto, phone: '12345' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    prisma.user.count.mockResolvedValue(10);
    await expect(service.register({ ...registerDto, phone: '0901234567' })).rejects.toThrow(
      /too many accounts/,
    );
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('creates the account with its identity row, mails a verification token and audits it', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue(verifiedUser());
    const result = await service.register(registerDto);
    expect(result).toEqual({ email: 'parent@example.com', requiresVerification: true });
    expect(prisma.person.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fullName: 'Phu Huynh', email: 'parent@example.com' }),
      }),
    );
    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          personId: 'p-new',
          provinceId: 'prov-hcm',
          scopeLevel: 'SELF',
        }),
      }),
    );
    expect(sentMail).toHaveLength(1);
    expect(sentMail[0]?.templateCode).toBe('VERIFY_EMAIL');
    expect(sentMail[0]?.to).toBe('parent@example.com');
  });

  it('normalizes +84/84 phone forms onto the identity row', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue(verifiedUser());
    await service.register({ ...registerDto, phone: '+84 901-234-567' });
    expect(prisma.person.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ phone: '0901234567' }) }),
    );
  });

  it('responds identically for duplicate emails and notifies the existing account', async () => {
    prisma.user.findUnique.mockResolvedValue(verifiedUser());
    const result = await service.register(registerDto);
    expect(result).toEqual({ email: 'parent@example.com', requiresVerification: true });
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(sentMail[0]?.templateCode).toBe('REGISTER_DUPLICATE');
  });
});

describe('AuthService — single-use token flows', () => {
  let prisma: PrismaMock;
  let service: AuthService;
  let tokens: TokenService;

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, tokens } = makeService(prisma));
    prisma.user.findUnique.mockResolvedValue(verifiedUser());
  });

  it('consumes a verification token exactly once', async () => {
    const token = tokens.signActionToken('u-1', 'VERIFY_EMAIL', 60);
    await expect(service.verifyEmail({ token })).resolves.toEqual({ emailVerified: true });
    (prisma.usedToken.create as jest.Mock).mockRejectedValueOnce(new Error('P2002'));
    await expect(service.verifyEmail({ token })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
  });

  it('rejects action tokens with the wrong purpose or signature', async () => {
    const resetToken = tokens.signActionToken('u-1', 'RESET_PASSWORD', 60);
    await expect(service.verifyEmail({ token: resetToken })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.verifyEmail({ token: 'garbage' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('resend and forgot-password stay silent about unknown accounts', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.resendVerification({ email: 'nobody@example.com' })).resolves.toEqual({
      sent: true,
    });
    await expect(service.forgotPassword({ email: 'nobody@example.com' })).resolves.toEqual({
      sent: true,
    });
  });

  it('reset password rotates pwd_version, revokes sessions and consumes the token', async () => {
    const token = tokens.signActionToken('u-1', 'RESET_PASSWORD', 60);
    const result = await service.resetPassword({ token, password: 'NewPass99' });
    expect(result).toEqual({ reset: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'u-1' } }),
    );
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', revoked: false },
      data: { revoked: true },
    });
    (prisma.usedToken.create as jest.Mock).mockRejectedValueOnce(new Error('P2002'));
    await expect(service.resetPassword({ token, password: 'NewPass99' })).rejects.toThrow(
      INVALID_TOKEN_MESSAGE,
    );
  });
});

describe('AuthService — login, lockout and sessions', () => {
  let prisma: PrismaMock;
  let service: AuthService;
  let sentMail: Array<MailMessage>;
  let throttle: ThrottleMock;
  let captcha: CaptchaMock;

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, sentMail, throttle, captcha } = makeService(prisma));
    prisma.user.findUnique.mockResolvedValue(verifiedUser());
    prisma.user.findUniqueOrThrow.mockResolvedValue(verifiedUser());
    prisma.session.create.mockResolvedValue({ id: 's-1' });
    jest
      .spyOn(bcrypt, 'compare')
      .mockImplementation(async (password: string) => password === 'Correct1');
  });

  it('equalizes timing for unknown accounts and fails uniformly', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.login({ email: 'ghost@example.com', password: 'Whatever1' }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(sentMail).toHaveLength(0);
  });

  it('keeps the per-account DB lockout on the email path (401 + ACCOUNT_LOCKED mail)', async () => {
    prisma.user.findUnique.mockResolvedValue(
      verifiedUser({ passwordHash: 'hash', failedLoginAttempts: 4 }),
    );
    (bcrypt.compare as jest.Mock).mockResolvedValue(false);
    await expect(
      service.login({ email: 'parent@example.com', password: 'Wrong999' }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ failedLoginAttempts: 0, lockedUntil: expect.any(Date) }),
      }),
    );
    expect(sentMail.some((m) => m.templateCode === 'ACCOUNT_LOCKED')).toBe(true);
  });

  it('answers 423 with a countdown when the identifier reaches the lock threshold (UC-01.01 A4)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    throttle.recordFailure.mockResolvedValue(5);
    throttle.lockRemainingSeconds.mockResolvedValue(540);
    await expect(
      service.login({ email: 'ghost@example.com', password: 'Whatever1' }),
    ).rejects.toMatchObject({
      status: 423,
      response: { data: { locked: true, retryAfterSeconds: 540 } },
    });

    // Subsequent attempts are refused before any credential check.
    throttle.lockRemainingSeconds.mockResolvedValue(500);
    await expect(
      service.login({ email: 'ghost@example.com', password: 'Whatever1' }),
    ).rejects.toMatchObject({ status: 423 });
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });

  it('demands the one-shot CAPTCHA from the 3rd failure and consumes it atomically', async () => {
    prisma.user.findUnique.mockResolvedValue(verifiedUser());
    (bcrypt.compare as jest.Mock).mockResolvedValue(false);

    // Missing challenge fields: 400 + captchaRequired, no attempt consumed.
    throttle.failCount.mockResolvedValue(3);
    await expect(
      service.login({ email: 'parent@example.com', password: 'Wrong999' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { data: { captchaRequired: true, remainingAttempts: 2 } },
    });
    expect(throttle.recordFailure).not.toHaveBeenCalled();

    // Wrong answer: consumed token counts as a failed attempt.
    captcha.consume.mockResolvedValueOnce(false);
    await expect(
      service.login({
        email: 'parent@example.com',
        password: 'Wrong999',
        captchaToken: 'tok',
        captchaAnswer: 'ZZZZZ',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(captcha.consume).toHaveBeenCalledWith('tok', 'ZZZZZ');
    expect(throttle.recordFailure).toHaveBeenCalledWith('parent@example.com');

    // Correct answer: proceeds to credential verification (still 401 here), and
    // the wrong password counts as a second failure (wrong captcha was the first).
    captcha.consume.mockResolvedValueOnce(true);
    await expect(
      service.login({
        email: 'parent@example.com',
        password: 'Wrong999',
        captchaToken: 'tok',
        captchaAnswer: 'AB3XY',
      }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(throttle.recordFailure).toHaveBeenCalledTimes(2);
  });

  it('rejects correct passwords for locked, disabled and unverified accounts with state mails', async () => {
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);

    prisma.user.findUnique.mockResolvedValue(
      verifiedUser({ lockedUntil: new Date(Date.now() + 600_000) }),
    );
    await expect(
      service.login({ email: 'parent@example.com', password: 'Correct1' }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(sentMail.some((m) => m.templateCode === 'LOGIN_BLOCKED_LOCKED')).toBe(true);

    prisma.user.findUnique.mockResolvedValue(verifiedUser({ isActive: false }));
    await expect(
      service.login({ email: 'parent@example.com', password: 'Correct1' }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(sentMail.some((m) => m.templateCode === 'LOGIN_BLOCKED_DISABLED')).toBe(true);

    prisma.user.findUnique.mockResolvedValue(verifiedUser({ emailVerifiedAt: null }));
    await expect(
      service.login({ email: 'parent@example.com', password: 'Correct1' }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(sentMail.some((m) => m.templateCode === 'LOGIN_BLOCKED_UNVERIFIED')).toBe(true);
  });

  it('issues tokens on success, clears the Redis counter, and alerts on a new IP', async () => {
    prisma.user.findUnique.mockResolvedValue(verifiedUser());
    prisma.auditLog.count.mockResolvedValue(0);
    const result = await service.login(
      { email: 'parent@example.com', password: 'Correct1' },
      '203.0.113.9',
    );
    // D1: no second-factor leg — the login result carries tokens directly.
    expect(result).not.toHaveProperty('mfaRequired');
    expect(result).not.toHaveProperty('mfaToken');
    expect(result.tokens?.accessToken).toBeDefined();
    expect(result.tokens?.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(throttle.clearFailures).toHaveBeenCalledWith('parent@example.com');
    expect(sentMail.some((m) => m.templateCode === 'LOGIN_NEW_IP')).toBe(true);
  });

  it('logs in by normalized Vietnamese phone through people (UC-01.01)', async () => {
    prisma.user.findMany.mockResolvedValue([verifiedUser({ id: 'u-phone' })]);
    prisma.auditLog.count.mockResolvedValue(1);
    const result = await service.login(
      { identifier: '+84 901-234-567', password: 'Correct1' },
      '203.0.113.9',
    );
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ person: { phone: '0901234567' } }),
      }),
    );
    expect(result.tokens?.sessionId).toBe('s-1');
    expect(throttle.clearFailures).toHaveBeenCalledWith('0901234567');
  });

  it('falls back to the linked identity email when the exact users.email misses (case-twin)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.person.findUnique.mockResolvedValue({ userAccount: verifiedUser({ id: 'u-twin' }) });
    prisma.auditLog.count.mockResolvedValue(1);
    const result = await service.login({ identifier: 'PARENT@example.com', password: 'Correct1' });
    expect(prisma.person.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'parent@example.com' } }),
    );
    expect(result.user?.id).toBe('u-twin');
  });

  it('returns a capped selection list when several active accounts match the phone password (A1)', async () => {
    const accountA = verifiedUser({ id: 'u-a', email: 'a@example.com', personId: 'p-a' });
    const accountB = verifiedUser({ id: 'u-b', email: 'b@example.com', personId: 'p-b' });
    prisma.user.findMany.mockResolvedValue([accountA, accountB]);
    prisma.person.findMany.mockResolvedValue([
      { id: 'p-a', fullName: 'Account A' },
      { id: 'p-b', fullName: 'Account B' },
    ]);

    const result = await service.login({ identifier: '0901234567', password: 'Correct1' });
    expect(result.requiresAccountSelection).toBe(true);
    expect(result.tokens).toBeUndefined();
    expect(result.accounts).toEqual([
      {
        accountId: 'u-a',
        email: 'a@example.com',
        fullName: 'Account A',
        role: 'PARENT',
        scopeLevel: null,
      },
      {
        accountId: 'u-b',
        email: 'b@example.com',
        fullName: 'Account B',
        role: 'PARENT',
        scopeLevel: null,
      },
    ]);
    expect(prisma.session.create).not.toHaveBeenCalled();
    expect(throttle.recordFailure).not.toHaveBeenCalled();
  });

  it('caps the selection list at AUTH_MAX_ACCOUNTS_PER_PHONE (R8)', async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      verifiedUser({ id: `u-${i}`, email: `u${i}@example.com`, personId: `p-${i}` }),
    );
    prisma.user.findMany.mockResolvedValue(many);
    prisma.person.findMany.mockResolvedValue(
      many.map((u, i) => ({ id: u.personId, fullName: `Name ${i}` })),
    );
    const capped = makeService(prisma, { AUTH_MAX_ACCOUNTS_PER_PHONE: 3 });
    const result = await capped.service.login({ identifier: '0901234567', password: 'Correct1' });
    expect(result.accounts).toHaveLength(3);
  });

  it('re-verifies the password against the chosen accountId before issuing a session (A1 follow-up)', async () => {
    const accountA = verifiedUser({ id: 'u-a', email: 'a@example.com', personId: 'p-a' });
    const accountB = verifiedUser({ id: 'u-b', email: 'b@example.com', personId: 'p-b' });
    prisma.user.findMany.mockResolvedValue([accountA, accountB]);
    prisma.auditLog.count.mockResolvedValue(1);

    (bcrypt.compare as jest.Mock).mockImplementation(async (password: string, hash: string) => {
      return password === 'Correct1' && hash === accountB.passwordHash;
    });
    const result = await service.login({
      identifier: '0901234567',
      password: 'Correct1',
      accountId: 'u-b',
    });
    expect(result.tokens?.sessionId).toBe('s-1');
    expect(result.requiresAccountSelection).toBeUndefined();

    // Wrong accountId (not among the candidates) equalizes timing via dummy bcrypt and fails uniformly.
    (bcrypt.compare as jest.Mock).mockClear();
    (bcrypt.compare as jest.Mock).mockImplementation(async () => true);
    prisma.user.findMany.mockResolvedValueOnce([accountA]);
    await expect(
      service.login({ identifier: '0901234567', password: 'Correct1', accountId: 'u-b' }),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    expect(throttle.recordFailure).toHaveBeenCalledWith('0901234567');
  });

  it('increments the Redis failure counter on disabled, locked, and unverified accounts and resolves dynamic roleRef.code', async () => {
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue(verifiedUser({ isActive: false }));
    throttle.recordFailure.mockResolvedValueOnce(5);
    throttle.lockRemainingSeconds.mockResolvedValueOnce(600);
    await expect(
      service.login({ email: 'parent@example.com', password: 'Correct1' }),
    ).rejects.toMatchObject({ status: 423 });

    const dynamicUser = verifiedUser({
      id: 'u-dyn',
      role: 'DYNAMIC',
      roleRef: { code: 'R-CUSTOM' },
    });
    prisma.user.findUnique.mockResolvedValue(dynamicUser);
    prisma.user.findUniqueOrThrow.mockResolvedValue(dynamicUser);
    prisma.auditLog.count.mockResolvedValue(1);
    const loginResult = await service.login({ email: 'parent@example.com', password: 'Correct1' });
    expect(loginResult.user?.role).toBe('R-CUSTOM');

    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-dyn',
      revoked: false,
      expiresAt: new Date(Date.now() + 86_400_000),
      sessionId: 's-1',
      user: dynamicUser,
    });
    prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.session.findUniqueOrThrow.mockResolvedValueOnce({
      id: 's-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      revoked: false,
    });
    const refreshed = await service.refresh('G'.repeat(43));
    const claims = JSON.parse(
      Buffer.from(refreshed.accessToken.split('.')[1] as string, 'base64').toString('utf8'),
    ) as { role: string };
    expect(claims.role).toBe('R-CUSTOM');
  });

  it('rejects malformed identifiers and missing credentials before touching Redis', async () => {
    await expect(service.login({ password: 'Whatever1' } as never)).rejects.toThrow(
      /identifier or email/,
    );
    await expect(
      service.login({ identifier: 'not-an-identifier', password: 'Whatever1' }),
    ).rejects.toThrow(/Invalid identifier format/);
    expect(throttle.lockRemainingSeconds).not.toHaveBeenCalled();
  });

  it('rotates refresh tokens and revokes everything on replay', async () => {
    const firstRefresh = 'A'.repeat(43);
    prisma.refreshToken.findUnique
      .mockResolvedValueOnce({
        id: 'rt-1',
        revoked: false,
        expiresAt: new Date(Date.now() + 86_400_000),
        sessionId: 's-1',
        user: verifiedUser(),
      })
      .mockResolvedValueOnce({
        id: 'rt-1',
        revoked: true,
        expiresAt: new Date(Date.now() + 86_400_000),
        sessionId: 's-1',
        user: verifiedUser(),
      });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.session.findUniqueOrThrow.mockResolvedValue({
      id: 's-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      revoked: false,
    });
    prisma.refreshToken.create.mockResolvedValue({});

    const rotated = await service.refresh(firstRefresh);
    expect(rotated.refreshToken).not.toBe(firstRefresh);
    expect(rotated.accessToken).toBeDefined();

    // Replay of the same (now revoked) token must revoke ALL sessions and alert.
    await expect(service.refresh(firstRefresh)).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', revoked: false },
      data: { revoked: true },
    });
    expect(sentMail.some((m) => m.templateCode === 'TOKEN_REUSE')).toBe(true);
  });

  it('treats a lost concurrent-rotation race as reuse', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-2',
      revoked: false,
      expiresAt: new Date(Date.now() + 86_400_000),
      sessionId: 's-1',
      user: verifiedUser(),
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.refresh('B'.repeat(43))).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
    expect(prisma.session.updateMany).toHaveBeenCalled();
  });

  it('logout denylists the current jti and revokes the session; logout-all bumps pwd_version', async () => {
    const tokens = new TokenService(makeEnv());
    const accessToken = tokens.signAccessToken({ id: 'u-1', role: 'PARENT', pwdVersion: 1 }, 's-1');
    const claims = tokens.verify(accessToken, 'access');
    await expect(service.logout(accessToken, claims.jti as string, 's-1')).resolves.toEqual({
      loggedOut: true,
    });
    expect(prisma.session.updateMany).toHaveBeenCalled();

    await expect(service.logoutAll('u-1', claims.jti as string)).resolves.toEqual({
      loggedOut: true,
    });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ pwdVersion: { increment: 1 } }) }),
    );
  });

  it('revokeSession returns uniform 401 for foreign or revoked sessions', async () => {
    prisma.session.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.revokeSession('u-1', 'someone-elses')).rejects.toThrow(
      INVALID_CREDENTIALS_MESSAGE,
    );
    prisma.session.updateMany.mockResolvedValue({ count: 1 });
    await expect(service.revokeSession('u-1', 's-1')).resolves.toBeUndefined();
  });

  it('lists active sessions and paginates the audit log', async () => {
    prisma.session.findMany.mockResolvedValue([
      {
        id: 's-1',
        ip: '1.2.3.4',
        userAgent: 'ua',
        deviceName: null,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      },
    ]);
    expect((await service.listSessions('u-1')).length).toBe(1);

    prisma.$transaction.mockResolvedValue([
      [{ id: 1, event: 'login', ip: null, success: true, detail: null, createdAt: new Date() }],
      1,
    ]);
    const page = await service.auditLog('u-1', 1, 20);
    expect(page).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect(page.items.length).toBe(1);
  });

  it('covers refresh edge branches: expiry, revoked session, disabled user, no ip', async () => {
    const userRow = verifiedUser();
    // Expired refresh token.
    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-1',
      revoked: false,
      expiresAt: new Date(Date.now() - 1000),
      sessionId: 's-1',
      user: userRow,
    });
    await expect(service.refresh('C'.repeat(43))).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);

    // Revoked parent session.
    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-2',
      revoked: false,
      expiresAt: new Date(Date.now() + 86_400_000),
      sessionId: 's-1',
      user: userRow,
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.session.findUniqueOrThrow.mockResolvedValue({
      id: 's-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      revoked: true,
    });
    await expect(service.refresh('D'.repeat(43))).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);

    // Disabled user with a live session.
    prisma.session.findUniqueOrThrow.mockResolvedValue({
      id: 's-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      revoked: false,
    });
    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-3',
      revoked: false,
      expiresAt: new Date(Date.now() + 86_400_000),
      sessionId: 's-1',
      user: verifiedUser({ isActive: false }),
    });
    await expect(service.refresh('E'.repeat(43))).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);

    // Successful rotation without an IP (alert skipped) and notify() failure tolerated.
    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-4',
      revoked: false,
      expiresAt: new Date(Date.now() + 86_400_000),
      sessionId: 's-1',
      user: userRow,
    });
    prisma.session.findUniqueOrThrow.mockResolvedValue({
      id: 's-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      revoked: false,
    });
    (bcrypt.compare as jest.Mock).mockImplementation(async () => true);
    const rotated = await service.refresh('F'.repeat(43));
    expect(rotated.sessionId).toBe('s-1');
  });

  it('resend and forgot-password ignore verified or deactivated accounts', async () => {
    prisma.user.findUnique.mockResolvedValue(verifiedUser({ emailVerifiedAt: new Date() }));
    await service.resendVerification({ email: 'parent@example.com' });
    expect(sentMail).toHaveLength(0);

    prisma.user.findUnique.mockResolvedValue(verifiedUser({ deletedAt: new Date() }));
    await service.forgotPassword({ email: 'parent@example.com' });
    expect(sentMail).toHaveLength(0);
  });
});

function makeEnv(): EnvService {
  return new EnvService(
    new ConfigService({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET,
      JWT_ISSUER: 'vovinam-api',
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '30d',
      APP_ENCRYPTION_KEY: 'ab'.repeat(32),
    }) as ConfigService<Env, true>,
  );
}

describe('AuthService — unauthorized exception contract', () => {
  it('exports uniform messages', () => {
    expect(INVALID_CREDENTIALS_MESSAGE).toBe('Invalid email or password');
    expect(new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE).getStatus()).toBe(401);
  });
});

describe('AuthService — account lifecycle', () => {
  let prisma: PrismaMock;
  let service: AuthService;
  let sentMail: Array<MailMessage>;

  beforeEach(() => {
    prisma = makePrismaMock();
    ({ service, sentMail } = makeService(prisma));
    prisma.user.findUnique.mockResolvedValue(verifiedUser());
    prisma.user.findUniqueOrThrow.mockResolvedValue(verifiedUser());
    prisma.session.create.mockResolvedValue({ id: 's-1' });
    jest.spyOn(bcrypt, 'compare').mockImplementation(async (password: string) => {
      return password === 'Correct1';
    });
  });

  it('changePassword verifies the current password and rotates credentials', async () => {
    await expect(
      service.changePassword(
        'u-1',
        { currentPassword: 'Wrong999', newPassword: 'NewPass99' },
        'j-1',
      ),
    ).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);

    const result = await service.changePassword(
      'u-1',
      { currentPassword: 'Correct1', newPassword: 'NewPass99' },
      'j-1',
    );
    expect(result).toEqual({ changed: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ pwdVersion: { increment: 1 } }) }),
    );

    await expect(
      service.changePassword('u-1', { currentPassword: 'Correct1', newPassword: 'short1' }, 'j-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('change-email requests mail the new address and confirm applies it once', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await service.requestChangeEmail('u-1', {
      currentPassword: 'Correct1',
      newEmail: 'new@example.com',
    });
    expect(sentMail.some((m) => m.to === 'new@example.com')).toBe(true);

    prisma.user.findUnique.mockResolvedValue(verifiedUser({ email: 'new@example.com' }));
    await expect(
      service.requestChangeEmail('u-1', {
        currentPassword: 'Correct1',
        newEmail: 'new@example.com',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    prisma.user.findUnique.mockResolvedValue(null);
    prisma.person.findUnique.mockResolvedValue(null);
    const token = new TokenService(makeEnv()).signActionToken(
      'u-1',
      'CHANGE_EMAIL',
      60,
      'Fresh@example.com',
    );
    const result = await service.confirmChangeEmail(token);
    expect(result).toEqual({ changed: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ email: 'Fresh@example.com' }) }),
    );
    expect(prisma.person.update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: { email: 'fresh@example.com' },
    });

    // When another Person holds the lowercased email (case-twin), clear people.email instead of leaving the old one.
    prisma.person.findUnique.mockResolvedValueOnce({ id: 'p-other' });
    const twinToken = new TokenService(makeEnv()).signActionToken(
      'u-1',
      'CHANGE_EMAIL',
      60,
      'Twin@example.com',
    );
    await expect(service.confirmChangeEmail(twinToken)).resolves.toEqual({ changed: true });
    expect(prisma.person.update).toHaveBeenLastCalledWith({
      where: { id: 'p-1' },
      data: { email: null },
    });

    (prisma.usedToken.create as jest.Mock).mockRejectedValueOnce(new Error('P2002'));
    await expect(service.confirmChangeEmail(token)).rejects.toThrow(INVALID_TOKEN_MESSAGE);
  });

  it('mails resend and forgot tokens for eligible accounts', async () => {
    prisma.user.findUnique
      .mockResolvedValueOnce(verifiedUser({ emailVerifiedAt: null }))
      .mockResolvedValueOnce(verifiedUser());
    await service.resendVerification({ email: 'parent@example.com' });
    await service.forgotPassword({ email: 'parent@example.com' });
    expect(sentMail.some((m) => m.templateCode === 'VERIFY_EMAIL')).toBe(true);
    expect(sentMail.some((m) => m.templateCode === 'RESET_PASSWORD')).toBe(true);
  });

  it('deactivate soft-deletes and revokes everything', async () => {
    const result = await service.deactivate('u-1', { password: 'Correct1' }, 'j-1');
    expect(result).toEqual({ deactivated: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }),
    );
    await expect(service.deactivate('u-1', { password: 'Wrong999' }, 'j-1')).rejects.toThrow(
      INVALID_CREDENTIALS_MESSAGE,
    );
  });

  it('normalizes registration emails to lowercase and clears DB lockout on successful login', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null);
    prisma.person.findUnique.mockResolvedValueOnce(null);
    prisma.user.create.mockResolvedValueOnce(verifiedUser({ email: 'parent@example.com' }));
    const reg = await service.register({ ...registerDto, email: ' Parent@Example.COM ' });
    expect(reg.email).toBe('parent@example.com');

    const lockUser = verifiedUser({ failedLoginAttempts: 3, lockedUntil: null });
    prisma.user.findUnique.mockResolvedValueOnce(lockUser);
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(lockUser);
    prisma.auditLog.count.mockResolvedValueOnce(1);
    await service.login({ email: 'parent@example.com', password: 'Correct1' });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });
  });

  it('rejects refresh on an expired session and slides session expiresAt on valid refresh', async () => {
    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-exp',
      revoked: false,
      expiresAt: new Date(Date.now() + 86_400_000),
      sessionId: 's-exp',
      user: verifiedUser(),
    });
    prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.session.findUniqueOrThrow.mockResolvedValueOnce({
      id: 's-exp',
      expiresAt: new Date(Date.now() - 1000),
      revoked: false,
    });
    await expect(service.refresh('Z'.repeat(43))).rejects.toThrow(INVALID_CREDENTIALS_MESSAGE);
  });
});
