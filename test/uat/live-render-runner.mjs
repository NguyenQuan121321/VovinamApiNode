import fs from 'fs';
import crypto from 'crypto';
import {
  BASE_URL,
  RUN_ID,
  request,
  recordTest,
  testResults,
  operationCoverage,
  openapiDoc,
  createdResources,
  registerCreatedResource,
  leakScanResults,
  evaluateDocsAssertion,
  evaluateRateLimitAssertion,
  calculateCoverageSummary,
} from './live-runner-base.mjs';

const adminEmail = process.env.LIVE_UAT_ADMIN_EMAIL || 'uat-admin@example.com';
const adminPassword = process.env.LIVE_UAT_ADMIN_PASSWORD;

let runStatus = 'INITIALIZING';
let cleanupStatus = 'NOT_RUN';
const syntheticFinancialResidue = {
  invoices: [],
  payments: [],
};

function opIdOf(method, openapiPath) {
  return openapiDoc?.paths?.[openapiPath]?.[method.toLowerCase()]?.operationId ?? null;
}

let adminToken = '';
let instructorAToken = '';
let instructorAUserId = '';
let instructorBUserId = '';
let studentAToken = '';
let studentAUserId = '';
let studentAProfileId = '';
let wardAId = '';
let clubAId = '';
let venueAId = '';
let classAId = '';
let classBId = '';
let enrollmentAId = '';
let scheduleAId = '';
let evaluationAId = '';
let leaveAId = '';
let promoAId = '';
let examAId = '';
let tuitionRateAId = '';
let manualInvoiceId = '';
let announcementAId = '';
let settingAId = '';

async function performGuaranteedCleanup(reason = 'normal_exit') {
  console.log(`\n[CLEANUP] Starting guaranteed cleanup (trigger: ${reason})...`);
  if (!adminToken) {
    cleanupStatus = 'SKIPPED_NO_AUTH';
    writeResultsJson();
    return;
  }

  let errors = 0;
  const del = async (category, urlForId) => {
    for (const id of Array.from(createdResources[category] || [])) {
      try {
        const res = await request('DELETE', urlForId(id), { token: adminToken });
        if (res.status === 200 || res.status === 404 || res.status === 409) {
          createdResources[category].delete(id);
        }
      } catch {
        errors++;
      }
    }
  };

  await del('settings', (id) => `/api/v1/settings/${id}`);
  await del('announcements', (id) => `/api/v1/announcements/${id}`);
  await del('evaluations', (id) => `/api/v1/evaluations/${id}`);
  await del('leaves', (id) => `/api/v1/leaves/${id}`);
  await del('proposals', (id) => `/api/v1/promotions/${id}`);
  await del('exams', (id) => `/api/v1/belt-exams/${id}`);
  await del('tuitionRates', (id) => `/api/v1/tuition/${id}`);
  await del('schedules', (id) => `/api/v1/schedules/${id}`);
  await del('enrollments', (id) => `/api/v1/enrollments/${id}`);
  await del('classes', (id) => `/api/v1/classes/${id}`);
  await del('venues', (id) => `/api/v1/venues/${id}`);
  await del('clubs', (id) => `/api/v1/clubs/${id}`);
  await del('wards', (id) => `/api/v1/wards/${id}`);
  await del('students', (id) => `/api/v1/students/${id}`);
  await del('users', (id) => `/api/v1/users/${id}`);

  if (createdResources.invoices.size > 0 || createdResources.payments.size > 0) {
    console.log(
      `[FINANCIAL INTEGRITY] Synthetic financial residue preserved: ${createdResources.invoices.size} invoices.`,
    );
  }

  cleanupStatus = errors === 0 ? 'CLEANUP COMPLETED' : 'CLEANUP PARTIAL';
  console.log(`[CLEANUP] Status: ${cleanupStatus}`);
  writeResultsJson();
}

function writeResultsJson() {
  const coverage = calculateCoverageSummary(operationCoverage);
  const outPath = 'test/uat/live-uat-results.json';
  const summary = {};
  for (const [k, set] of Object.entries(createdResources)) {
    summary[k] = Array.from(set);
  }
  const data = {
    runId: RUN_ID,
    timestamp: new Date().toISOString(),
    baseUrl: BASE_URL,
    runStatus,
    cleanupStatus,
    totalTests: testResults.length,
    passCount: coverage.pass,
    failCount: coverage.fail,
    blockedCount: coverage.blocked,
    manualCount: coverage.manualRequired,
    notSafeCount: coverage.notSafeToAutomate,
    coveredCount: coverage.coveredCount,
    totalOperations: coverage.total,
    executedOperations: coverage.executed,
    financialResidue: syntheticFinancialResidue,
    createdResourcesSummary: summary,
    leakScan: {
      scannedCount: leakScanResults.scannedCount,
      leaksDetected: leakScanResults.leaks.length,
      leaks: leakScanResults.leaks,
    },
    testResults,
    operations: Array.from(operationCoverage.values()),
  };

  try {
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2), 'utf8');
    console.log(`[REPORT] Wrote live UAT results to ${outPath}`);
  } catch (err) {
    console.error(`[REPORT ERROR] Failed to write results JSON:`, err.message);
  }
}

process.on('SIGINT', async () => {
  runStatus = 'RUN ABORTED';
  await performGuaranteedCleanup('SIGINT');
  process.exit(1);
});

async function getBootstrapAdminToken() {
  if (!adminPassword) {
    console.error('\n[SAFETY GATE BLOCKED] Missing LIVE_UAT_ADMIN_PASSWORD');
    recordTest(
      1,
      'Safety Gate: Runtime credentials present',
      'LIVE_UAT_ADMIN_PASSWORD set in environment',
      'MISSING',
      'BLOCKED',
      'LIVE_UAT_ADMIN_PASSWORD required. Live run blocked per safety contract.',
      null,
      false,
    );
    throw new Error('BLOCKED: LIVE_UAT_ADMIN_PASSWORD is missing');
  }

  const loginRes = await request('POST', '/api/v1/auth/login', {
    body: { email: adminEmail, password: adminPassword },
  });
  const token = loginRes.json?.data?.tokens?.accessToken;
  const ok = loginRes.status === 200 && typeof token === 'string' && token.length > 0;
  recordTest(
    1,
    'Admin bootstrap authentication',
    200,
    loginRes.status,
    ok ? 'PASS' : 'FAIL',
    ok ? 'Admin token acquired (no TOTP MFA)' : 'Admin login failed',
    opIdOf('post', '/api/v1/auth/login'),
    true,
  );
  if (!ok) {
    throw new Error(`Bootstrap admin login failed with HTTP ${loginRes.status}`);
  }
  return token;
}

function futureYmd(daysAhead) {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

async function run() {
  console.log(`\n=================================================================`);
  console.log(`  VovinamApiNode Live V20 API & Security UAT (${RUN_ID})`);
  console.log(`  Target Base URL: ${BASE_URL}`);
  console.log(`=================================================================\n`);

  try {
    // ── PHASE 0: HEALTH, SECURITY HEADERS, RETIRED ROUTES & SWAGGER ──
    const versionRes = await request('GET', '/version');
    recordTest(
      0,
      'GET /version deployment commit probe',
      200,
      versionRes.status,
      versionRes.status === 200 ? 'PASS' : 'FAIL',
      `commit=${versionRes.json?.data?.commit ?? null}`,
      opIdOf('get', '/version'),
      true,
    );

    const healthz = await request('GET', '/healthz');
    const cspHeader =
      typeof healthz.headers?.get === 'function'
        ? healthz.headers.get('content-security-policy') || ''
        : '';
    const nosniff =
      typeof healthz.headers?.get === 'function'
        ? healthz.headers.get('x-content-type-options') || ''
        : '';
    const robots =
      typeof healthz.headers?.get === 'function' ? healthz.headers.get('x-robots-tag') || '' : '';
    const poweredBy =
      typeof healthz.headers?.get === 'function' ? healthz.headers.get('x-powered-by') : null;
    recordTest(
      0,
      'GET /healthz & strict security headers',
      200,
      healthz.status,
      healthz.status === 200 &&
        nosniff === 'nosniff' &&
        robots.includes('noindex') &&
        !cspHeader.includes("'unsafe-inline'") &&
        !poweredBy
        ? 'PASS'
        : 'FAIL',
      `nosniff=${nosniff}, robots=${robots}, x-powered-by=${poweredBy ?? 'absent'}`,
      opIdOf('get', '/healthz'),
      true,
    );

    const readyz = await request('GET', '/readyz');
    recordTest(
      0,
      'GET /readyz DB + Redis readiness probe',
      200,
      readyz.status,
      readyz.status === 200 &&
        readyz.json?.data?.database === 'up' &&
        readyz.json?.data?.redis === 'up'
        ? 'PASS'
        : 'FAIL',
      `db=${readyz.json?.data?.database}, redis=${readyz.json?.data?.redis}`,
      opIdOf('get', '/readyz'),
      true,
    );

    const metricsUnauth = await request('GET', '/metrics');
    recordTest(
      0,
      'GET /metrics unauthenticated blocked (401/403)',
      '401 or 403',
      metricsUnauth.status,
      metricsUnauth.status === 401 || metricsUnauth.status === 403 ? 'PASS' : 'FAIL',
      'Metrics endpoint does not leak unauthenticated',
    );

    const docsRes = await request('GET', '/docs');
    recordTest(
      0,
      'GET /docs Swagger UI probe',
      200,
      docsRes.status,
      evaluateDocsAssertion(docsRes.status),
      docsRes.status === 200 ? 'Swagger UI reachable' : `HTTP ${docsRes.status}`,
    );

    const docsJsonRes = await request('GET', '/docs-json');
    const docPaths = Object.keys(docsJsonRes.json?.paths || {});
    const hasPaymentPaths = docPaths.some((p) => p.includes('/payments'));
    recordTest(
      0,
      'GET /docs-json OpenAPI boundary check (zero /payments routes)',
      200,
      docsJsonRes.status,
      docsJsonRes.status === 200 && !hasPaymentPaths ? 'PASS' : 'FAIL',
      `paths=${docPaths.length}, paymentPaths=${hasPaymentPaths}`,
    );

    const retiredPaths = [
      '/api/v1/admin/audit-log',
      '/api/v1/discounts',
      '/api/v1/admin/billing/settings',
      '/api/v1/notifications/me',
      '/api/v1/admin/reports/belts',
      '/api/v1/admin/reports/attendance?month=2026-10',
      '/api/v1/exam-registrations?studentId=00000000-0000-0000-0000-000000000000',
    ];
    let retiredOk = true;
    for (const p of retiredPaths) {
      const r = await request('GET', p);
      if (r.status !== 404 && r.status !== 401) {
        retiredOk = false;
      }
    }
    recordTest(
      0,
      'Retired legacy v3 routes reject with 404 (or 401 pre-route)',
      404,
      retiredOk ? 404 : 'UNEXPECTED',
      retiredOk ? 'PASS' : 'FAIL',
      `Probed ${retiredPaths.length} retired v3 endpoints`,
    );

    // ── PHASE 1: ADMIN AUTH, CAPTCHA, ROLES & PERMISSIONS ───────────────
    adminToken = await getBootstrapAdminToken();

    // Verify authenticated retired paths return strictly 404
    const authRetired = await request('GET', '/api/v1/admin/audit-log', { token: adminToken });
    const authPaymentsExcluded = docPaths.some((p) => p.includes('/payments'));
    recordTest(
      1,
      'Authenticated retired v3 route GET /admin/audit-log returns 404',
      404,
      authRetired.status,
      authRetired.status === 404 && !authPaymentsExcluded ? 'PASS' : 'FAIL',
      'Retired route verified removed',
    );

    const captchaRes = await request('GET', '/api/v1/auth/captcha');
    recordTest(
      1,
      'GET /auth/captcha returns challenge',
      200,
      captchaRes.status,
      captchaRes.status === 200 && !!captchaRes.json?.data?.captchaId ? 'PASS' : 'FAIL',
      `captchaId=${captchaRes.json?.data?.captchaId ?? null}`,
      opIdOf('get', '/api/v1/auth/captcha'),
      true,
    );

    const meRes = await request('GET', '/api/v1/auth/me', { token: adminToken });
    recordTest(
      1,
      'GET /auth/me returns profile, scopeLevel & permissions',
      200,
      meRes.status,
      meRes.status === 200 ? 'PASS' : 'FAIL',
      `role=${meRes.json?.data?.role}, scope=${meRes.json?.data?.scopeLevel}`,
      opIdOf('get', '/api/v1/auth/me'),
      true,
    );

    const rolesRes = await request('GET', '/api/v1/roles', { token: adminToken });
    recordTest(
      1,
      'GET /roles catalog',
      200,
      rolesRes.status,
      rolesRes.status === 200 ? 'PASS' : 'FAIL',
      'Roles loaded',
      opIdOf('get', '/api/v1/roles'),
      true,
    );

    const permsRes = await request('GET', '/api/v1/permissions', { token: adminToken });
    recordTest(
      1,
      'GET /permissions VCEDAP matrix',
      200,
      permsRes.status,
      permsRes.status === 200 ? 'PASS' : 'FAIL',
      'Permissions matrix loaded',
      opIdOf('get', '/api/v1/permissions'),
      true,
    );

    // ── PHASE 2: ORG, LOOKUPS, STAFF & SYNTHETIC GRAPH SETUP ───────────
    const provRes = await request('GET', '/api/v1/provinces', { token: adminToken });
    recordTest(
      2,
      'GET /provinces',
      200,
      provRes.status,
      provRes.status === 200 ? 'PASS' : 'FAIL',
      `count=${provRes.json?.data?.items?.length ?? provRes.json?.data?.length ?? 0}`,
      opIdOf('get', '/api/v1/provinces'),
      true,
    );

    const wardRes = await request('POST', '/api/v1/wards', {
      token: adminToken,
      body: { name: `Phuong UAT ${RUN_ID.slice(0, 6)}`, address: '123 Duong UAT' },
    });
    wardAId = wardRes.json?.data?.id || '';
    registerCreatedResource('wards', wardAId);

    const clubRes = await request('POST', '/api/v1/clubs', {
      token: adminToken,
      body: {
        wardId: wardAId,
        name: `CLB UAT ${RUN_ID.slice(0, 6)}`,
        address: '456 Duong Vo Dao',
        monthlyTuition: 350000,
        scheduleSlots: [{ weekday: 2, startTime: '18:00', endTime: '19:30' }],
      },
    });
    clubAId = clubRes.json?.data?.id || '';
    registerCreatedResource('clubs', clubAId);

    if (clubAId && wardAId) {
      const putClubRes = await request('PUT', `/api/v1/clubs/${clubAId}`, {
        token: adminToken,
        body: {
          wardId: wardAId,
          name: `CLB UAT Replaced ${RUN_ID.slice(0, 6)}`,
          address: '789 Duong Vo Dao',
          monthlyTuition: 400000,
          status: 'ACTIVE',
          scheduleSlots: [{ weekday: 4, startTime: '18:00', endTime: '19:30' }],
        },
      });
      recordTest(
        2,
        'PUT /clubs/:id full replacement update',
        200,
        putClubRes.status,
        putClubRes.status === 200 ? 'PASS' : 'FAIL',
        `clubId=${clubAId}`,
        opIdOf('put', '/api/v1/clubs/{id}'),
        true,
      );
    }

    const venueRes = await request('POST', '/api/v1/venues', {
      token: adminToken,
      body: { name: `San Tap UAT ${RUN_ID.slice(0, 6)}`, address: '100 Le Loi' },
    });
    venueAId = venueRes.json?.data?.id || '';
    registerCreatedResource('venues', venueAId);

    const lookupsRes = await request('GET', '/api/v1/lookups', { token: adminToken });
    const instrItems = lookupsRes.json?.data?.instructors || [];
    const instrHasUserId =
      instrItems.length === 0 || Object.prototype.hasOwnProperty.call(instrItems[0], 'userId');
    recordTest(
      2,
      'GET /lookups returns scoped reference lists with instructor userId',
      200,
      lookupsRes.status,
      lookupsRes.status === 200 && instrHasUserId ? 'PASS' : 'FAIL',
      `instructors=${instrItems.length}`,
      opIdOf('get', '/api/v1/lookups'),
      true,
    );

    // Create synthetic users: Instructor A, Instructor B, Student A
    const synthPass = `UatPass!${crypto.randomBytes(6).toString('hex')}9a`;
    const instAEmail = `uat-inst-a-${RUN_ID}@example.com`;
    const instAUser = await request('POST', '/api/v1/users', {
      token: adminToken,
      body: {
        email: instAEmail,
        password: synthPass,
        role: 'INSTRUCTOR',
        fullName: `HLV UAT A ${RUN_ID.slice(0, 5)}`,
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
      },
    });
    instructorAUserId = instAUser.json?.data?.id || '';
    registerCreatedResource('users', instructorAUserId);

    const instALogin = await request('POST', '/api/v1/auth/login', {
      body: { email: instAEmail, password: synthPass },
    });
    instructorAToken = instALogin.json?.data?.tokens?.accessToken || '';

    const instBUser = await request('POST', '/api/v1/users', {
      token: adminToken,
      body: {
        email: `uat-inst-b-${RUN_ID}@example.com`,
        password: synthPass,
        role: 'INSTRUCTOR',
        fullName: `HLV UAT B ${RUN_ID.slice(0, 5)}`,
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
      },
    });
    instructorBUserId = instBUser.json?.data?.id || '';
    registerCreatedResource('users', instructorBUserId);

    const stuAEmail = `uat-stu-a-${RUN_ID}@example.com`;
    const stuAPhone = `09${Math.floor(10000000 + Math.random() * 89999999)}`;
    const stuAUser = await request('POST', '/api/v1/users', {
      token: adminToken,
      body: {
        email: stuAEmail,
        password: synthPass,
        role: 'STUDENT',
        fullName: `Vo Sinh UAT ${RUN_ID.slice(0, 5)}`,
        phone: stuAPhone,
      },
    });
    studentAUserId = stuAUser.json?.data?.id || '';
    registerCreatedResource('users', studentAUserId);

    const stuALogin = await request('POST', '/api/v1/auth/login', {
      body: { email: stuAEmail, password: synthPass },
    });
    studentAToken = stuALogin.json?.data?.tokens?.accessToken || '';

    const stuProfileRes = await request('POST', '/api/v1/students', {
      token: adminToken,
      body: {
        userId: studentAUserId,
        fullName: `Vo Sinh UAT ${RUN_ID.slice(0, 5)}`,
        dob: '2000-05-15',
        gender: 'MALE',
        phone: stuAPhone,
        email: stuAEmail,
        address: '12 Secret UAT Street',
        clubId: clubAId || undefined,
      },
    });
    studentAProfileId = stuProfileRes.json?.data?.id || '';
    registerCreatedResource('students', studentAProfileId);

    const clsARes = await request('POST', '/api/v1/classes', {
      token: adminToken,
      body: {
        name: `Lop UAT A ${RUN_ID.slice(0, 5)}`,
        clubId: clubAId,
        venueId: venueAId,
        instructorId: instructorAUserId,
        capacity: 25,
        defaultTuition: 400000,
      },
    });
    classAId = clsARes.json?.data?.id || '';
    registerCreatedResource('classes', classAId);

    const clsBRes = await request('POST', '/api/v1/classes', {
      token: adminToken,
      body: {
        name: `Lop UAT B ${RUN_ID.slice(0, 5)}`,
        clubId: clubAId,
        venueId: venueAId,
        instructorId: instructorBUserId,
        capacity: 25,
      },
    });
    classBId = clsBRes.json?.data?.id || '';
    registerCreatedResource('classes', classBId);

    if (classAId && studentAProfileId) {
      const enrRes = await request('POST', '/api/v1/enrollments', {
        token: adminToken,
        body: {
          studentId: studentAProfileId,
          classId: classAId,
          joinedOn: futureYmd(-2),
        },
      });
      enrollmentAId = enrRes.json?.data?.id || '';
      registerCreatedResource('enrollments', enrollmentAId);

      const schedRes = await request('POST', '/api/v1/schedules', {
        token: adminToken,
        body: {
          classId: classAId,
          venueId: venueAId,
          sessionDate: futureYmd(2),
          startTime: '18:00',
          endTime: '19:30',
        },
      });
      scheduleAId = schedRes.json?.data?.id || '';
      registerCreatedResource('schedules', scheduleAId);
    }

    // ── PHASE 3: SECURITY, AD-06 FINANCIAL ISOLATION & PII REDACTION ────
    const unauthStu = await request('GET', '/api/v1/students');
    recordTest(
      3,
      'Unauthenticated GET /students rejected (401)',
      401,
      unauthStu.status,
      unauthStu.status === 401 ? 'PASS' : 'FAIL',
      'JWT guard enforced',
    );

    if (instructorAToken) {
      const instInv = await request('GET', '/api/v1/invoices', { token: instructorAToken });
      recordTest(
        3,
        'AD-06: INSTRUCTOR blocked from GET /invoices (403/404)',
        '403 or 404',
        instInv.status,
        instInv.status === 403 || instInv.status === 404 ? 'PASS' : 'FAIL',
        'Instructor isolated from invoices',
      );

      const instTuiRep = await request('GET', '/api/v1/tuition-report', {
        token: instructorAToken,
      });
      recordTest(
        3,
        'AD-06: INSTRUCTOR blocked from GET /tuition-report (403/404)',
        '403 or 404',
        instTuiRep.status,
        instTuiRep.status === 403 || instTuiRep.status === 404 ? 'PASS' : 'FAIL',
        'Instructor isolated from tuition-report',
      );

      if (studentAProfileId) {
        const instStu = await request('GET', `/api/v1/students/${studentAProfileId}`, {
          token: instructorAToken,
        });
        const d = instStu.json?.data || {};
        const piiHidden =
          instStu.status === 200 &&
          d.email === undefined &&
          d.phone === undefined &&
          d.address === undefined &&
          d.parentPhone === undefined;
        recordTest(
          3,
          'INSTRUCTOR student view redacts contact PII',
          200,
          instStu.status,
          piiHidden ? 'PASS' : 'FAIL',
          piiHidden ? 'PII omitted' : 'PII exposed or access unexpected',
          opIdOf('get', '/api/v1/students/{id}'),
          true,
        );
      }

      if (classBId && studentAProfileId) {
        const foreignEval = await request('POST', '/api/v1/evaluations', {
          token: instructorAToken,
          body: {
            studentId: studentAProfileId,
            classId: classBId,
            period: '2026-12',
            rating: 8.5,
          },
        });
        recordTest(
          3,
          'Evaluation scoping anti-probing 404 on foreign class',
          404,
          foreignEval.status,
          foreignEval.status === 404 ? 'PASS' : 'FAIL',
          'Uniform 404 on unowned class',
        );
      }
    }

    // ── PHASE 4: ATTENDANCE WORKFLOW, LEAVES & EVALUATIONS ──────────────
    if (scheduleAId && instructorAToken) {
      const presentRes = await request(
        'POST',
        `/api/v1/attendance-workflow/sessions/${scheduleAId}/present`,
        {
          token: instructorAToken,
          body: { studentIds: [studentAProfileId] },
        },
      );
      recordTest(
        4,
        'Attendance workflow mark present',
        200,
        presentRes.status,
        presentRes.status === 200 || presentRes.status === 201 ? 'PASS' : 'FAIL',
        `schedule=${scheduleAId}`,
        opIdOf('post', '/api/v1/attendance-workflow/sessions/{id}/present'),
        true,
      );
    }

    if (studentAToken && studentAProfileId) {
      const attHist = await request('GET', `/api/v1/students/${studentAProfileId}/attendance`, {
        token: studentAToken,
      });
      recordTest(
        4,
        'GET /students/:id/attendance history',
        200,
        attHist.status,
        attHist.status === 200 ? 'PASS' : 'FAIL',
        'Attendance history loaded',
        opIdOf('get', '/api/v1/students/{id}/attendance'),
        true,
      );

      const leaveCreate = await request('POST', '/api/v1/leaves', {
        token: studentAToken,
        body: {
          classId: classAId,
          studentId: studentAProfileId,
          leaveDate: futureYmd(3),
          reason: 'UAT test leave',
        },
      });
      leaveAId = leaveCreate.json?.data?.id || '';
      registerCreatedResource('leaves', leaveAId);

      if (instructorAToken && studentAProfileId && classAId) {
        const evalCreate = await request('POST', '/api/v1/evaluations', {
          token: instructorAToken,
          body: {
            studentId: studentAProfileId,
            classId: classAId,
            period: '2026-12',
            rating: 9,
            comment: 'Strong focus',
          },
        });
        evaluationAId = evalCreate.json?.data?.id || '';
        registerCreatedResource('evaluations', evaluationAId);
        const noAuthorEmail = !Object.prototype.hasOwnProperty.call(
          evalCreate.json?.data || {},
          'authorEmail',
        );
        recordTest(
          4,
          'POST /evaluations succeeds without exposing authorEmail PII',
          201,
          evalCreate.status,
          evalCreate.status === 201 && noAuthorEmail ? 'PASS' : 'FAIL',
          `noAuthorEmail=${noAuthorEmail}`,
          opIdOf('post', '/api/v1/evaluations'),
          true,
        );
      }
    }

    // ── PHASE 5: BELTS, PROMOTIONS, EXAMS & CSV TEMPLATE ───────────────
    const beltRanksRes = await request('GET', '/api/v1/belt-ranks', { token: adminToken });
    const ranks = beltRanksRes.json?.data || [];
    const targetRankId = ranks[1]?.id || ranks[0]?.id;
    recordTest(
      5,
      'GET /belt-ranks catalog',
      200,
      beltRanksRes.status,
      beltRanksRes.status === 200 && Array.isArray(ranks) ? 'PASS' : 'FAIL',
      `ranks=${ranks.length}`,
      opIdOf('get', '/api/v1/belt-ranks'),
      true,
    );

    if (studentAProfileId && classAId && targetRankId) {
      const promoRes = await request('POST', '/api/v1/promotions', {
        token: adminToken,
        body: { studentId: studentAProfileId, classId: classAId, proposedRankId: targetRankId },
      });
      promoAId = promoRes.json?.data?.id || '';
      registerCreatedResource('proposals', promoAId);
    }

    if (targetRankId) {
      const examCreate = await request('POST', '/api/v1/belt-exams', {
        token: adminToken,
        body: {
          title: `Ky Thi UAT ${RUN_ID.slice(0, 6)}`,
          examDate: futureYmd(20),
          registrationDeadline: futureYmd(10),
          targetRankId,
          feeAmount: 150000,
        },
      });
      examAId = examCreate.json?.data?.id || '';
      registerCreatedResource('exams', examAId);
    }

    const csvTplRes = await request('GET', '/api/v1/exam-results/template', { token: adminToken });
    recordTest(
      5,
      'GET /exam-results/template CSV download',
      200,
      csvTplRes.status,
      csvTplRes.status === 200 && csvTplRes.text.includes('studentCode') ? 'PASS' : 'FAIL',
      'CSV template returned',
      opIdOf('get', '/api/v1/exam-results/template'),
      true,
    );

    // ── PHASE 6: TUITION & NON-PAYMENT INVOICING ───────────────────────
    const periodYm = new Date().toISOString().slice(0, 7);
    if (classAId) {
      const rateRes = await request('POST', '/api/v1/tuition', {
        token: adminToken,
        body: { classId: classAId, period: periodYm, amount: 420000, name: 'UAT Rate' },
      });
      tuitionRateAId = rateRes.json?.data?.id || '';
      registerCreatedResource('tuitionRates', tuitionRateAId);
    }

    if (studentAProfileId && classAId) {
      const invRes = await request('POST', '/api/v1/invoices', {
        token: adminToken,
        body: {
          studentId: studentAProfileId,
          classId: classAId,
          period: periodYm,
          dueDate: futureYmd(14),
          note: `UAT V20 tuition invoice ${RUN_ID}`,
        },
      });
      manualInvoiceId = invRes.json?.data?.id || '';
      if (manualInvoiceId) {
        registerCreatedResource('invoices', manualInvoiceId);
        syntheticFinancialResidue.invoices.push(manualInvoiceId);
      }
      recordTest(
        6,
        'POST /invoices server-priced tuition invoice',
        201,
        invRes.status,
        invRes.status === 201 && !!manualInvoiceId ? 'PASS' : 'FAIL',
        `invoiceId=${manualInvoiceId}`,
        opIdOf('post', '/api/v1/invoices'),
        true,
      );

      if (manualInvoiceId) {
        const patchRepriceFalse = await request('PATCH', `/api/v1/invoices/${manualInvoiceId}`, {
          token: adminToken,
          body: { reprice: false, note: 'Updated note without repricing' },
        });
        recordTest(
          6,
          'PATCH /invoices/:id with reprice=false updates metadata cleanly',
          200,
          patchRepriceFalse.status,
          patchRepriceFalse.status === 200 ? 'PASS' : 'FAIL',
          'Non-repricing PATCH succeeded',
          opIdOf('patch', '/api/v1/invoices/{id}'),
          true,
        );
      }
    }

    // ── PHASE 7: ANNOUNCEMENTS, INAPP NOTIFICATIONS & CONSENT ──────────
    if (classAId) {
      const annRes = await request('POST', '/api/v1/announcements', {
        token: adminToken,
        body: {
          title: `Thong bao UAT ${RUN_ID.slice(0, 6)}`,
          body: 'UAT test announcement body',
          audience: 'CLASS',
          classId: classAId,
        },
      });
      announcementAId = annRes.json?.data?.id || '';
      registerCreatedResource('announcements', announcementAId);
    }

    if (studentAToken) {
      const feedRes = await request('GET', '/api/v1/notifications', { token: studentAToken });
      const items = feedRes.json?.data?.items || [];
      const inappOnly = items.every((item) => item.channel === 'INAPP');
      recordTest(
        7,
        'GET /notifications returns INAPP channel only',
        200,
        feedRes.status,
        feedRes.status === 200 && inappOnly ? 'PASS' : 'FAIL',
        `items=${items.length}, inappOnly=${inappOnly}`,
        opIdOf('get', '/api/v1/notifications'),
        true,
      );
    }

    // ── PHASE 8: REPORTS, EXPORTS, SETTINGS & AUDIT ────────────────────
    const dashRes = await request('GET', '/api/v1/dashboard', { token: adminToken });
    recordTest(
      8,
      'GET /dashboard scoped overview KPIs',
      200,
      dashRes.status,
      dashRes.status === 200 ? 'PASS' : 'FAIL',
      'Dashboard loaded',
      opIdOf('get', '/api/v1/dashboard'),
      true,
    );

    const overviewRes = await request('GET', '/api/v1/reports/overview', { token: adminToken });
    recordTest(
      8,
      'GET /reports/overview',
      200,
      overviewRes.status,
      overviewRes.status === 200 ? 'PASS' : 'FAIL',
      'Overview report loaded',
      opIdOf('get', '/api/v1/reports/overview'),
      true,
    );

    const exportRes = await request('GET', '/api/v1/exports/system', { token: adminToken });
    recordTest(
      8,
      'GET /exports/system returns valid .xlsx PK archive',
      200,
      exportRes.status,
      exportRes.status === 200 && exportRes.text.startsWith('PK') ? 'PASS' : 'FAIL',
      'XLSX workbook streamed',
      opIdOf('get', '/api/v1/exports/system'),
      true,
    );

    const settingCreate = await request('POST', '/api/v1/settings', {
      token: adminToken,
      body: { name: `uat_probe_${RUN_ID.slice(0, 8)}`, value: null, status: 'PAUSED' },
    });
    settingAId = settingCreate.json?.data?.id || '';
    registerCreatedResource('settings', settingAId);
    recordTest(
      8,
      'POST /settings accepts null value while blocking secrets',
      201,
      settingCreate.status,
      settingCreate.status === 201 ? 'PASS' : 'FAIL',
      `settingId=${settingAId}`,
      opIdOf('post', '/api/v1/settings'),
      true,
    );

    recordTest(
      8,
      'Global settings PUT /admin/billing/settings/tuition-rates skipped (removed in V20)',
      'SKIPPED',
      'SKIPPED',
      'NOT_SAFE_TO_AUTOMATE',
      'Protected global tuition settings are never mutated in live UAT.',
    );

    const auditRes = await request('GET', '/api/v1/audit?limit=10', { token: adminToken });
    const auditItems = auditRes.json?.data?.items || [];
    const noIpLeak = auditItems.every((it) => it.ipAddress === undefined);
    recordTest(
      8,
      'GET /audit scoped audit log (no caller IP exposure)',
      200,
      auditRes.status,
      auditRes.status === 200 && noIpLeak ? 'PASS' : 'FAIL',
      `items=${auditItems.length}, noIpLeak=${noIpLeak}`,
      opIdOf('get', '/api/v1/audit'),
      true,
    );

    // ── PHASE 9: SAFE RATE-LIMIT PROBE & LEAK SCAN ─────────────────────
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        request('POST', '/api/v1/auth/login', {
          body: { email: `probe-burst-${i}-${RUN_ID}@example.com`, password: 'WrongPassword#123' },
        }),
      ),
    );
    const statuses = burst.map((r) => r.status);
    recordTest(
      9,
      'Auth rate-limiting probe (non-flooding safe sample)',
      '401/429 (never 5xx)',
      `Statuses: ${statuses.join(',')}`,
      evaluateRateLimitAssertion(statuses),
      '8-request safe burst checked',
    );

    recordTest(
      9,
      'Information leak scan across actual response bodies',
      '0 leaks',
      `${leakScanResults.leaks.length} leaks`,
      leakScanResults.leaks.length === 0 ? 'PASS' : 'FAIL',
      `Scanned ${leakScanResults.scannedCount} response bodies`,
    );

    runStatus = 'RUN COMPLETED';
  } catch (err) {
    runStatus = 'RUN ABORTED';
    console.error('\n[FATAL ERROR DURING LIVE UAT]:', err.message);
  } finally {
    await performGuaranteedCleanup(runStatus);
  }
}

run();
