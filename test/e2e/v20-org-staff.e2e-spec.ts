import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { createApp } from '../../src/bootstrap';

describe('V20-03 Organization Units & Staff (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const stamp = Date.now();
  const password = 'Str0ngPass';

  let provinceAId = '';
  let provinceBId = '';
  let foreignWardId = '';
  let foreignClubId = '';
  let foreignVenueId = '';
  let foreignMasterId = '';
  let foreignInstructorId = '';
  let adminAToken = '';

  const get = (url: string, token?: string) => {
    const req = request(app.getHttpServer()).get(url);
    return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
  };

  const send = (
    method: 'post' | 'patch' | 'put' | 'delete',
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
          : method === 'put'
            ? agent.put(url)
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

    const [provA, provB] = await Promise.all([
      prisma.province.create({
        data: { code: `OA${String(stamp).slice(-6)}`, name: 'Org Prov A' },
      }),
      prisma.province.create({
        data: { code: `OB${String(stamp).slice(-6)}`, name: 'Org Prov B' },
      }),
    ]);
    provinceAId = provA.id;
    provinceBId = provB.id;

    // Foreign province fixtures for cross-province 404 anti-probing tests.
    const fWard = await prisma.ward.create({
      data: {
        provinceId: provinceBId,
        code: `W-F${String(stamp).slice(-5)}`,
        name: 'Foreign Ward',
      },
    });
    foreignWardId = fWard.id;
    const fClub = await prisma.club.create({
      data: {
        wardId: foreignWardId,
        code: `C-F${String(stamp).slice(-5)}`,
        name: 'Foreign Club',
        address: '99 Foreign St',
      },
    });
    foreignClubId = fClub.id;
    const fVenue = await prisma.venue.create({
      data: {
        provinceId: provinceBId,
        name: 'Foreign Venue',
        locationKey: `F-VENUE-${stamp}`,
      },
    });
    foreignVenueId = fVenue.id;

    const fMasterPerson = await prisma.person.create({
      data: { fullName: 'Foreign Master', email: `fmaster-${stamp}@example.com` },
    });
    foreignMasterId = (
      await prisma.master.create({
        data: { personId: fMasterPerson.id, provinceId: provinceBId },
      })
    ).id;
    const fInstPerson = await prisma.person.create({
      data: { fullName: 'Foreign Inst', email: `finst-${stamp}@example.com` },
    });
    foreignInstructorId = (
      await prisma.instructor.create({
        data: { personId: fInstPerson.id, clubId: foreignClubId },
      })
    ).id;

    const adminRole = await prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const passwordHash = await bcrypt.hash(password, 10);
    const adminPerson = await prisma.person.create({
      data: { fullName: 'Org Admin A', email: `org-admin-${stamp}@example.com` },
    });
    await prisma.user.create({
      data: {
        email: `org-admin-${stamp}@example.com`,
        passwordHash,
        role: 'ADMIN',
        roleId: adminRole.id,
        personId: adminPerson.id,
        provinceId: provinceAId,
        scopeLevel: 'PROVINCE',
        emailVerifiedAt: new Date(),
      },
    });

    const loginRes = await send('post', '/api/v1/auth/login', {
      identifier: `org-admin-${stamp}@example.com`,
      password,
    }).expect(200);
    adminAToken = loginRes.body.data.tokens.accessToken as string;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('provinces read-only lookup is scoped to caller province and venues support full CRUD', async () => {
    const provRes = await get('/api/v1/provinces', adminAToken).expect(200);
    expect(provRes.body.data.total).toBe(1);
    expect(provRes.body.data.items[0].id).toBe(provinceAId);

    const vRes = await send(
      'post',
      '/api/v1/venues',
      { name: `Nhà thi đấu ${stamp}`, address: '10 Lê Duẩn' },
      adminAToken,
    ).expect(201);
    const venueId = vRes.body.data.id as string;
    expect(vRes.body.data.locationKey).toBe(`NHA-THI-DAU-${stamp}`);

    // Duplicate locationKey within province -> 409.
    await send('post', '/api/v1/venues', { name: `Nhà thi đấu ${stamp}` }, adminAToken).expect(409);

    // Cross-province venue probe -> 404.
    await get(`/api/v1/venues/${foreignVenueId}`, adminAToken).expect(404);
    await send('patch', `/api/v1/venues/${foreignVenueId}`, { name: 'Hijack' }, adminAToken).expect(
      404,
    );

    await send('patch', `/api/v1/venues/${venueId}`, { address: '20 Lê Duẩn' }, adminAToken).expect(
      200,
    );
    await send('delete', `/api/v1/venues/${venueId}`, {}, adminAToken).expect(200);
  });

  it('wards and clubs CRUD enforce server codes, dependency 409, and cross-province 404', async () => {
    // Unknown field `code` is rejected by whitelist (server-generated read-only).
    await send(
      'post',
      '/api/v1/wards',
      { name: 'Invalid Code Ward', code: 'W-MANUAL' },
      adminAToken,
    ).expect(400);

    const w1Res = await send(
      'post',
      '/api/v1/wards',
      { name: `Phường A1 ${stamp}`, address: '1 Nguyễn Huệ' },
      adminAToken,
    ).expect(201);
    const ward1Id = w1Res.body.data.id as string;
    expect(w1Res.body.data.code).toMatch(/^W-/);

    const w2Res = await send(
      'post',
      '/api/v1/wards',
      { name: `Phường A2 ${stamp}` },
      adminAToken,
    ).expect(201);
    const ward2Id = w2Res.body.data.id as string;

    // Cross-province ward probe -> 404.
    await get(`/api/v1/wards/${foreignWardId}`, adminAToken).expect(404);

    const c1Res = await send(
      'post',
      '/api/v1/clubs',
      {
        wardId: ward1Id,
        name: `CLB A1 ${stamp}`,
        address: '12 Đường Võ Đạo',
        monthlyTuition: 300000,
        scheduleSlots: [{ weekday: 1, startTime: '18:00', endTime: '19:30' }],
      },
      adminAToken,
    ).expect(201);
    const club1Id = c1Res.body.data.id as string;
    expect(c1Res.body.data.code).toMatch(/^C-/);

    // Deleting a ward with clubs -> 409.
    await send('delete', `/api/v1/wards/${ward1Id}`, {}, adminAToken).expect(409);

    // Cleanly delete unused ward2.
    await send('delete', `/api/v1/wards/${ward2Id}`, {}, adminAToken).expect(200);

    // Cross-province club probe -> 404.
    await get(`/api/v1/clubs/${foreignClubId}`, adminAToken).expect(404);

    // Delete club1 then ward1.
    await send('delete', `/api/v1/clubs/${club1Id}`, {}, adminAToken).expect(200);
    await send('delete', `/api/v1/wards/${ward1Id}`, {}, adminAToken).expect(200);
  });

  it('masters 0-ward empty isolation, multi-ward assignment, lookups/navigation, and pause session revocation', async () => {
    const ward1 = (
      await send('post', '/api/v1/wards', { name: `Ward M1 ${stamp}` }, adminAToken).expect(201)
    ).body.data;
    const ward2 = (
      await send('post', '/api/v1/wards', { name: `Ward M2 ${stamp}` }, adminAToken).expect(201)
    ).body.data;
    const club1 = (
      await send(
        'post',
        '/api/v1/clubs',
        { wardId: ward1.id, name: `Club M1 ${stamp}`, address: '1 St' },
        adminAToken,
      ).expect(201)
    ).body.data;
    const club2 = (
      await send(
        'post',
        '/api/v1/clubs',
        { wardId: ward2.id, name: `Club M2 ${stamp}`, address: '2 St' },
        adminAToken,
      ).expect(201)
    ).body.data;

    // Create master with 0 assigned wards.
    const masterRes = await send(
      'post',
      '/api/v1/masters',
      {
        fullName: 'Võ sư An',
        email: `master-a-${stamp}@example.com`,
        phone: `+8491${String(stamp).slice(-7)}`,
        qualification: 'Chuẩn Hồng đai',
        wardIds: [],
      },
      adminAToken,
    ).expect(201);
    const masterId = masterRes.body.data.id as string;
    expect(masterRes.body.data.wardIds).toEqual([]);

    // Link a MASTER user account to this master profile.
    await send(
      'post',
      '/api/v1/users',
      {
        email: `master-a-${stamp}@example.com`,
        password,
        roleCode: 'MASTER',
        scopeLevel: 'WARD',
        provinceId: provinceAId,
        profileId: masterId,
      },
      adminAToken,
    ).expect(201);

    const masterLogin = await send('post', '/api/v1/auth/login', {
      identifier: `master-a-${stamp}@example.com`,
      password,
    }).expect(200);
    const masterToken = masterLogin.body.data.tokens.accessToken as string;

    // With 0 wards, MASTER sees empty wards, clubs, masters, navigation, and 404 on ward1/club1.
    expect((await get('/api/v1/wards', masterToken).expect(200)).body.data.items).toEqual([]);
    expect((await get('/api/v1/clubs', masterToken).expect(200)).body.data.items).toEqual([]);
    expect((await get('/api/v1/masters', masterToken).expect(200)).body.data.items).toEqual([]);
    expect(
      (await get('/api/v1/organization/navigation', masterToken).expect(200)).body.data,
    ).toEqual({
      provinces: [],
    });
    await get(`/api/v1/wards/${ward1.id}`, masterToken).expect(404);
    await get(`/api/v1/clubs/${club1.id}`, masterToken).expect(404);

    // Assign ward1 to master; MASTER now sees ward1 + club1, but NOT ward2 / club2 / foreignMaster.
    await send(
      'put',
      `/api/v1/masters/${masterId}/wards`,
      { wardIds: [ward1.id] },
      adminAToken,
    ).expect(200);
    const navRes = await get('/api/v1/organization/navigation', masterToken).expect(200);
    expect(navRes.body.data.provinces[0].wards.map((w: { id: string }) => w.id)).toEqual([
      ward1.id,
    ]);
    await get(`/api/v1/wards/${ward1.id}`, masterToken).expect(200);
    await get(`/api/v1/wards/${ward2.id}`, masterToken).expect(404);
    await get(`/api/v1/clubs/${club2.id}`, masterToken).expect(404);
    await get(`/api/v1/masters/${foreignMasterId}`, adminAToken).expect(404);

    // MASTER cannot create/update/delete wards (403).
    await send('post', '/api/v1/wards', { name: 'Forbidden Ward' }, masterToken).expect(403);

    // Lookups for MASTER excludes roles (no roles:V/users:V) and excludes ward2/club2.
    const lookupsRes = await get('/api/v1/lookups', masterToken).expect(200);
    expect(lookupsRes.body.data.roles).toEqual([]);
    expect(lookupsRes.body.data.wards.map((w: { id: string }) => w.id)).toEqual([ward1.id]);

    // Pausing master profile suspends linked user and revokes active JWT session immediately.
    await send('patch', `/api/v1/masters/${masterId}`, { status: 'PAUSED' }, adminAToken).expect(
      200,
    );
    await get('/api/v1/wards', masterToken).expect(401);
  });

  it('instructors CRUD, multi-club schedule conflict check, removal guard, and pause revocation', async () => {
    const ward = (
      await send('post', '/api/v1/wards', { name: `Ward I1 ${stamp}` }, adminAToken).expect(201)
    ).body.data;
    const clubA = (
      await send(
        'post',
        '/api/v1/clubs',
        {
          wardId: ward.id,
          name: `Club IA ${stamp}`,
          address: '10 St',
          scheduleSlots: [{ weekday: 1, startTime: '18:00', endTime: '19:30' }],
        },
        adminAToken,
      ).expect(201)
    ).body.data;
    const clubBOverlap = (
      await send(
        'post',
        '/api/v1/clubs',
        {
          wardId: ward.id,
          name: `Club IB Overlap ${stamp}`,
          address: '20 St',
          scheduleSlots: [{ weekday: 1, startTime: '19:00', endTime: '20:30' }],
        },
        adminAToken,
      ).expect(201)
    ).body.data;
    const clubCOk = (
      await send(
        'post',
        '/api/v1/clubs',
        {
          wardId: ward.id,
          name: `Club IC Ok ${stamp}`,
          address: '30 St',
          scheduleSlots: [{ weekday: 3, startTime: '18:00', endTime: '19:30' }],
        },
        adminAToken,
      ).expect(201)
    ).body.data;

    // Create instructor WITHOUT email first, then update email.
    const instRes = await send(
      'post',
      '/api/v1/instructors',
      {
        clubId: clubA.id,
        fullName: 'HLV Bảo',
        phone: '0905556677',
        qualification: 'HLV cấp II',
      },
      adminAToken,
    ).expect(201);
    const instructorId = instRes.body.data.id as string;
    expect(instRes.body.data.email).toBeNull();

    // Immutable personId / clubId rejected with 400.
    await send(
      'patch',
      `/api/v1/instructors/${instructorId}`,
      { clubId: clubCOk.id },
      adminAToken,
    ).expect(400);
    await send(
      'patch',
      `/api/v1/instructors/${instructorId}`,
      { personId: instRes.body.data.personId },
      adminAToken,
    ).expect(400);

    // Cross-province instructor probe -> 404.
    await get(`/api/v1/instructors/${foreignInstructorId}`, adminAToken).expect(404);

    // Schedule overlap with primary club -> 409; non-overlapping club -> 201.
    await send(
      'post',
      `/api/v1/clubs/${clubBOverlap.id}/instructors`,
      { instructorId },
      adminAToken,
    ).expect(409);
    await send(
      'post',
      `/api/v1/clubs/${clubCOk.id}/instructors`,
      { instructorId },
      adminAToken,
    ).expect(201);

    // Link user account to instructor, create an active class in clubCOk, and verify unassign is blocked (409).
    await send(
      'patch',
      `/api/v1/instructors/${instructorId}`,
      { email: `inst-a-${stamp}@example.com` },
      adminAToken,
    ).expect(200);
    const instUserRes = await send(
      'post',
      '/api/v1/users',
      {
        email: `inst-a-${stamp}@example.com`,
        password,
        roleCode: 'INSTRUCTOR',
        scopeLevel: 'ASSIGNED',
        provinceId: provinceAId,
        profileId: instructorId,
      },
      adminAToken,
    ).expect(201);
    const instUserId = instUserRes.body.data.id as string;

    const instClass = await prisma.class.create({
      data: {
        name: `Class C ${stamp}`,
        instructorId: instUserId,
        clubId: clubCOk.id,
        status: 'ACTIVE',
      },
    });
    await send(
      'delete',
      `/api/v1/clubs/${clubCOk.id}/instructors/${instructorId}`,
      {},
      adminAToken,
    ).expect(409);

    // Archive class -> unassign succeeds.
    await prisma.class.update({ where: { id: instClass.id }, data: { status: 'ARCHIVED' } });
    await send(
      'delete',
      `/api/v1/clubs/${clubCOk.id}/instructors/${instructorId}`,
      {},
      adminAToken,
    ).expect(200);

    // Login as instructor, then pause instructor profile -> JWT revoked immediately (401).
    const instLogin = await send('post', '/api/v1/auth/login', {
      identifier: `inst-a-${stamp}@example.com`,
      password,
    }).expect(200);
    const instToken = instLogin.body.data.tokens.accessToken as string;
    await get('/api/v1/lookups', instToken).expect(200);

    await send(
      'patch',
      `/api/v1/instructors/${instructorId}`,
      { status: 'PAUSED' },
      adminAToken,
    ).expect(200);
    await get('/api/v1/lookups', instToken).expect(401);
  });
});
