import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import type Redis from 'ioredis';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';
import { REDIS_CLIENT, REDIS_KEYS } from '../../src/redis/redis.constants';

describe('V20-02 Auth Profile, Phone Login, Users & Dynamic RBAC (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let redis: Redis;
  const stamp = Date.now();
  const password = 'Str0ngPass';
  const sharedPhone = `098${String(stamp).slice(-7)}`;
  const provinceCodeA = `PA${String(stamp).slice(-6)}`;
  const provinceCodeB = `PB${String(stamp).slice(-6)}`;
  let provinceAId = '';
  let provinceBId = '';
  let wardAId = '';
  let globalAdminToken = '';
  let plainAdminToken = '';
  let plainAdminId = '';

  const get = (url: string, token?: string) => {
    const req = request(app.getHttpServer()).get(url);
    return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
  };
  const send = (
    method: 'post' | 'patch' | 'delete',
    url: string,
    body: unknown,
    token?: string,
  ) => {
    const agent = request(app.getHttpServer());
    const req =
      method === 'post'
        ? agent.post(url)
        : method === 'patch'
          ? agent.patch(url)
          : agent.delete(url);
    const withAuth = token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
    return withAuth.set('Content-Type', 'application/json').send(body as object);
  };

  beforeAll(async () => {
    if (process.env.DATABASE_URL === undefined || process.env.DATABASE_URL === '') {
      throw new Error('DATABASE_URL must be set for e2e tests');
    }
    app = await createApp();
    await app.init();
    prisma = new PrismaClient();
    redis = app.get<Redis>(REDIS_CLIENT);

    const [provA, provB] = await Promise.all([
      prisma.province.create({ data: { code: provinceCodeA, name: 'Province A' } }),
      prisma.province.create({ data: { code: provinceCodeB, name: 'Province B' } }),
    ]);
    provinceAId = provA.id;
    provinceBId = provB.id;
    wardAId = (
      await prisma.ward.create({
        data: { provinceId: provinceAId, code: `WA${String(stamp).slice(-5)}`, name: 'Ward A' },
      })
    ).id;

    const adminRole = await prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const passwordHash = await bcrypt.hash(password, 10);

    const globalPerson = await prisma.person.create({
      data: {
        fullName: 'Global Admin',
        email: `v20-gadmin-${stamp}@example.com`,
        phone: sharedPhone,
      },
    });
    await prisma.user.create({
      data: {
        email: `v20-gadmin-${stamp}@example.com`,
        passwordHash,
        role: 'ADMIN',
        roleId: adminRole.id,
        personId: globalPerson.id,
        provinceId: provinceAId,
        scopeLevel: 'PROVINCE',
        managesGlobalRoles: true,
        emailVerifiedAt: new Date(),
      },
    });

    const plainPerson = await prisma.person.create({
      data: {
        fullName: 'Plain Admin',
        email: `v20-padmin-${stamp}@example.com`,
        phone: sharedPhone,
      },
    });
    plainAdminId = (
      await prisma.user.create({
        data: {
          email: `v20-padmin-${stamp}@example.com`,
          passwordHash,
          role: 'ADMIN',
          roleId: adminRole.id,
          personId: plainPerson.id,
          provinceId: provinceAId,
          scopeLevel: 'PROVINCE',
          managesGlobalRoles: false,
          emailVerifiedAt: new Date(),
        },
      })
    ).id;

    const gLogin = await send('post', '/api/v1/auth/login', {
      identifier: `v20-gadmin-${stamp}@example.com`,
      password,
    }).expect(200);
    globalAdminToken = gLogin.body.data.tokens.accessToken as string;

    const pLogin = await send('post', '/api/v1/auth/login', {
      identifier: `v20-padmin-${stamp}@example.com`,
      password,
    }).expect(200);
    plainAdminToken = pLogin.body.data.tokens.accessToken as string;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('PATCH /auth/profile updates Person identity and GET /auth/me returns v20 scope and permissions', async () => {
    const newPhone = `097${String(stamp).slice(-7)}`;
    const patched = await send(
      'patch',
      '/api/v1/auth/profile',
      { fullName: '  Plain   Admin   Updated ', phone: `+84${newPhone.slice(1)}` },
      plainAdminToken,
    ).expect(200);
    expect(patched.body.data).toEqual({ fullName: 'Plain Admin Updated', phone: newPhone });

    const me = await get('/api/v1/auth/me', plainAdminToken).expect(200);
    expect(me.body.data).toMatchObject({
      fullName: 'Plain Admin Updated',
      phone: newPhone,
      role: 'ADMIN',
      scopeLevel: 'PROVINCE',
      provinceId: provinceAId,
      managesGlobalRoles: false,
    });
    expect(me.body.data.permissions.users).toContain('V');
  });

  it('multi-account phone login returns selection list on password match and re-verifies password for chosen accountId', async () => {
    const multiPhone = `096${String(stamp).slice(-7)}`;
    await send(
      'post',
      '/api/v1/users',
      {
        email: `phone-a-${stamp}@example.com`,
        password,
        roleCode: 'STUDENT',
        fullName: 'Phone User A',
        phone: multiPhone,
      },
      globalAdminToken,
    ).expect(201);
    const createdB = await send(
      'post',
      '/api/v1/users',
      {
        email: `phone-b-${stamp}@example.com`,
        password,
        roleCode: 'STUDENT',
        fullName: 'Phone User B',
        phone: `+84${multiPhone.slice(1)}`,
      },
      globalAdminToken,
    ).expect(201);
    const accountBId = createdB.body.data.id as string;

    // Wrong password never leaks accounts.
    await send('post', '/api/v1/auth/login', {
      identifier: `+84 ${multiPhone.slice(1)}`,
      password: 'WrongPassword1',
    }).expect(401);
    await redis.del(REDIS_KEYS.authFail(multiPhone));

    // Matching password returns selection list without tokens.
    const selection = await send('post', '/api/v1/auth/login', {
      identifier: `84${multiPhone.slice(1)}`,
      password,
    }).expect(200);
    expect(selection.body.data.requiresAccountSelection).toBe(true);
    expect(selection.body.data.tokens).toBeUndefined();
    expect(selection.body.data.accounts).toHaveLength(2);

    // Follow-up with wrong password + accountId fails (password re-verified).
    await send('post', '/api/v1/auth/login', {
      identifier: multiPhone,
      password: 'WrongPassword1',
      accountId: accountBId,
    }).expect(401);
    await redis.del(REDIS_KEYS.authFail(multiPhone));

    // Follow-up with right password + accountId issues tokens for that specific account.
    const finalLogin = await send('post', '/api/v1/auth/login', {
      identifier: multiPhone,
      password,
      accountId: accountBId,
    }).expect(200);
    expect(finalLogin.body.data.user.id).toBe(accountBId);
    expect(finalLogin.body.data.tokens.accessToken).toEqual(expect.any(String));
  });

  it('enforces one-shot Redis CAPTCHA from the 3rd failure and 423 lockout on the 5th failure', async () => {
    const targetEmail = `captcha-e2e-${stamp}@example.com`;
    await send(
      'post',
      '/api/v1/users',
      { email: targetEmail, password, roleCode: 'STUDENT', fullName: 'Captcha Target' },
      globalAdminToken,
    ).expect(201);

    for (let i = 0; i < 3; i += 1) {
      await send('post', '/api/v1/auth/login', {
        identifier: targetEmail,
        password: 'Bad1',
      }).expect(401);
    }

    // 4th attempt without CAPTCHA fails with 400 captchaRequired without consuming an attempt.
    const promptRes = await send('post', '/api/v1/auth/login', {
      identifier: targetEmail,
      password: 'Bad1',
    }).expect(400);
    expect(promptRes.body.data).toMatchObject({ captchaRequired: true, remainingAttempts: 2 });

    const captchaRes = await get('/api/v1/auth/captcha').expect(200);
    const captchaToken = captchaRes.body.data.captchaToken as string;
    const answer = await redis.get(REDIS_KEYS.authCaptcha(captchaToken));
    expect(answer).toMatch(/^[A-HJ-NP-Z2-9]{5}$/);

    // 4th failure with valid CAPTCHA consumes token atomically and returns 401.
    await send('post', '/api/v1/auth/login', {
      identifier: targetEmail,
      password: 'Bad1',
      captchaToken,
      captchaAnswer: answer,
    }).expect(401);

    // Replaying the same CAPTCHA token fails (one-shot -> 400 and counts as 5th failure -> 423).
    const lockRes = await send('post', '/api/v1/auth/login', {
      identifier: targetEmail,
      password: 'Bad1',
      captchaToken,
      captchaAnswer: answer,
    }).expect(423);
    expect(lockRes.body.data.locked).toBe(true);
    expect(lockRes.body.data.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('supports GET /users/:id, scope isolation (404), and role-scope invariants', async () => {
    const foreignUser = await prisma.user.create({
      data: {
        email: `foreign-prov-${stamp}@example.com`,
        passwordHash: await bcrypt.hash(password, 10),
        role: 'STUDENT',
        provinceId: provinceBId,
        scopeLevel: 'SELF',
        emailVerifiedAt: new Date(),
      },
    });

    await get(`/api/v1/users/${plainAdminId}`, globalAdminToken).expect(200);
    await get(`/api/v1/users/${foreignUser.id}`, globalAdminToken).expect(404);
    await get('/api/v1/users/not-a-uuid', globalAdminToken).expect(400);

    // Role-scope invariant mismatch (ADMIN cannot have WARD scope).
    await send(
      'post',
      '/api/v1/users',
      {
        email: `bad-scope-${stamp}@example.com`,
        password,
        roleCode: 'ADMIN',
        scopeLevel: 'WARD',
        wardId: wardAId,
      },
      globalAdminToken,
    ).expect(400);

    // Non-global admin cannot modify a global admin.
    await send(
      'patch',
      `/api/v1/users/${(await prisma.user.findUniqueOrThrow({ where: { email: `v20-gadmin-${stamp}@example.com` } })).id}`,
      { fullName: 'Hijacked' },
      plainAdminToken,
    ).expect(403);
  });

  it('supports /roles CRUD with system-role protection and /permissions revocation of stale tokens', async () => {
    // Non-global admin cannot write roles or permissions.
    await send('post', '/api/v1/roles', { name: `Denied Role ${stamp}` }, plainAdminToken).expect(
      403,
    );
    await send(
      'patch',
      '/api/v1/permissions',
      { matrix: { evaluations: { INSTRUCTOR: 'VCE' } } },
      plainAdminToken,
    ).expect(403);

    // Global admin creates, fetches, updates, and protects custom role.
    const createdRole = await send(
      'post',
      '/api/v1/roles',
      { name: `Club Coach ${stamp}`, description: 'Custom test role' },
      globalAdminToken,
    ).expect(201);
    const roleId = createdRole.body.data.id as string;
    const roleCode = createdRole.body.data.code as string;
    expect(roleCode).toMatch(/^R-/);

    await get(`/api/v1/roles/${roleId}`, globalAdminToken).expect(200);
    await send(
      'patch',
      `/api/v1/roles/${roleId}`,
      { name: `Lead Coach ${stamp}` },
      globalAdminToken,
    ).expect(200);

    // System role cannot be renamed or deleted (409).
    const systemRole = await prisma.role.findUniqueOrThrow({ where: { code: 'MASTER' } });
    await send(
      'patch',
      `/api/v1/roles/${systemRole.id}`,
      { name: 'Renamed Master' },
      globalAdminToken,
    ).expect(409);
    await send('delete', `/api/v1/roles/${systemRole.id}`, {}, globalAdminToken).expect(409);

    // Assign custom role to a user, verify in-use delete is refused (409), and test PATCH /permissions invalidation.
    const customUserRes = await send(
      'post',
      '/api/v1/users',
      {
        email: `dyn-user-${stamp}@example.com`,
        password,
        roleId,
        scopeLevel: 'WARD',
        wardId: wardAId,
      },
      globalAdminToken,
    ).expect(201);
    const customUserId = customUserRes.body.data.id as string;

    await send('delete', `/api/v1/roles/${roleId}`, {}, globalAdminToken).expect(409);

    const customLogin = await send('post', '/api/v1/auth/login', {
      identifier: `dyn-user-${stamp}@example.com`,
      password,
    }).expect(200);
    const customToken = customLogin.body.data.tokens.accessToken as string;
    await get('/api/v1/users', customToken).expect(403);

    // Grant users:V to the custom role: existing token is immediately revoked (401); fresh token passes (200).
    await send(
      'patch',
      '/api/v1/permissions',
      { matrix: { users: { [roleCode]: 'V' } } },
      globalAdminToken,
    ).expect(200);
    await get('/api/v1/users', customToken).expect(401);

    const freshLogin = await send('post', '/api/v1/auth/login', {
      identifier: `dyn-user-${stamp}@example.com`,
      password,
    }).expect(200);
    const freshToken = freshLogin.body.data.tokens.accessToken as string;
    await get('/api/v1/users', freshToken).expect(200);

    // Revoking users:V immediately invalidates and fresh token gets 403.
    await send(
      'patch',
      '/api/v1/permissions',
      { matrix: { users: { [roleCode]: '' } } },
      globalAdminToken,
    ).expect(200);
    await get('/api/v1/users', freshToken).expect(401);

    const postRevokeLogin = await send('post', '/api/v1/auth/login', {
      identifier: `dyn-user-${stamp}@example.com`,
      password,
    }).expect(200);
    await get('/api/v1/users', postRevokeLogin.body.data.tokens.accessToken as string).expect(403);

    // Unlink user (switch to STUDENT), then deleting the custom role succeeds.
    await send(
      'patch',
      `/api/v1/users/${customUserId}`,
      { roleCode: 'STUDENT', scopeLevel: 'SELF', wardId: null },
      globalAdminToken,
    ).expect(200);
    await send('delete', `/api/v1/roles/${roleId}`, {}, globalAdminToken).expect(200);
  });

  it('excludes soft-deleted users from role userCount and allows deleting unused custom roles (BUG-03)', async () => {
    const roleRes = await send(
      'post',
      '/api/v1/roles',
      { name: `Temp SoftDel Role ${stamp}`, description: 'BUG-03 regression' },
      globalAdminToken,
    ).expect(201);
    const roleId = roleRes.body.data.id as string;

    const tempEmail = `temp-softdel-${stamp}@example.com`;
    const userRes = await send(
      'post',
      '/api/v1/users',
      { email: tempEmail, password, roleId, scopeLevel: 'SELF' },
      globalAdminToken,
    ).expect(201);
    const userId = userRes.body.data.id as string;

    const detailActive = await get(`/api/v1/roles/${roleId}`, globalAdminToken).expect(200);
    expect(detailActive.body.data.userCount).toBe(1);
    const listActive = await get(
      `/api/v1/roles?search=${encodeURIComponent(`Temp SoftDel Role ${stamp}`)}`,
      globalAdminToken,
    ).expect(200);
    expect(listActive.body.data.items[0].userCount).toBe(1);

    // Still in use by an active user -> 409
    await send('delete', `/api/v1/roles/${roleId}`, {}, globalAdminToken).expect(409);

    // Soft-delete user -> userCount drops to 0 and deleting the custom role succeeds
    await send('delete', `/api/v1/users/${userId}`, {}, globalAdminToken).expect(200);

    const detailAfter = await get(`/api/v1/roles/${roleId}`, globalAdminToken).expect(200);
    expect(detailAfter.body.data.userCount).toBe(0);

    await send('delete', `/api/v1/roles/${roleId}`, {}, globalAdminToken).expect(200);

    const deletedUser = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(deletedUser.deletedAt).not.toBeNull();
    expect(deletedUser.roleId).toBeNull();
    await send('post', '/api/v1/auth/login', { identifier: tempEmail, password }).expect(401);
  });
});
