/**
 * E2E test suite for the time-off service.
 *
 * Prerequisites:
 *  - The mock HCM server is running on http://localhost:3001 (start it with
 *    `ts-node src/main.ts` inside apps/mock-hcm-server).
 *  - No external Postgres / file-based SQLite is required — the test module
 *    uses an in-memory SQLite database.
 *
 * The app module's TypeORM config is overridden inside the test to use
 * ':memory:' so each test run starts clean.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import supertest = require('supertest');
import axios from 'axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { DataSource } from 'typeorm';

// Feature modules (we import individual modules instead of AppModule so we
// can swap out the TypeORM root config)
import { AuthModule } from '../../src/modules/auth/auth.module';
import { EmployeesModule } from '../../src/modules/employees/employees.module';
import { LocationsModule } from '../../src/modules/locations/locations.module';
import { BalancesModule } from '../../src/modules/balances/balances.module';
import { RequestsModule } from '../../src/modules/requests/requests.module';
import { HcmModule } from '../../src/modules/hcm/hcm.module';

// Entities for autoLoadEntities
import { Employee } from '../../src/modules/employees/employee.entity';
import { Location } from '../../src/modules/locations/location.entity';
import { TimeOffBalance } from '../../src/modules/balances/balance.entity';
import { BalanceSyncLog } from '../../src/modules/balances/balance-sync-log.entity';
import { TimeOffRequest } from '../../src/modules/requests/time-off-request.entity';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const HCM_BASE = 'http://localhost:3001';
const HCM_API_KEY = 'hcm-sync-api-key-2024';
const JWT_SECRET = 'readyon-jwt-secret-2024';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function resetHcm(
  seedData?: { employeeId: string; locationId: string; balanceDays: number }[],
) {
  await axios.post(`${HCM_BASE}/hcm/admin/reset`, { seedData: seedData ?? [] });
}

async function setHcmBalance(employeeId: string, locationId: string, balanceDays: number) {
  await axios.post(`${HCM_BASE}/hcm/admin/balances/${employeeId}/${locationId}`, { balanceDays });
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('Time-off Service (E2E)', () => {
  let app: INestApplication;
  let request: any;
  let dataSource: any;

  // Seeded entity IDs resolved after the app boots
  let employeeAliceId: string;
  let employeeBobId: string;
  let managerCarolId: string;
  let locationNycId: string;
  let locationLdnId: string;

  let aliceToken: string;
  let bobToken: string;
  let carolToken: string;

  // -------------------------------------------------------------------------
  // App setup (once per suite)
  // -------------------------------------------------------------------------

  beforeAll(async () => {
    // Set env vars before the modules load
    process.env.HCM_BASE_URL = HCM_BASE;
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.HCM_API_KEY = HCM_API_KEY;

    const moduleFixture = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        // Override TypeORM with in-memory SQLite
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          synchronize: true,
          autoLoadEntities: true,
          entities: [Employee, Location, TimeOffBalance, BalanceSyncLog, TimeOffRequest],
        }),
        AuthModule,
        EmployeesModule,
        LocationsModule,
        BalancesModule,
        RequestsModule,
        HcmModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    request = supertest.agent(app.getHttpServer());

    // Allow the onModuleInit seeders (employees, locations, balances) to run.
    // The BalancesService.onModuleInit uses setTimeout 500ms.
    await new Promise(r => setTimeout(r, 700));

    // Obtain JWT tokens first (auth endpoint is public)
    const aliceLogin = await request
      .post('/auth/login')
      .send({ email: 'alice@readyon.com', password: 'password123' })
      .expect(201);
    aliceToken = aliceLogin.body.access_token;

    const bobLogin = await request
      .post('/auth/login')
      .send({ email: 'bob@readyon.com', password: 'password123' })
      .expect(201);
    bobToken = bobLogin.body.access_token;

    const carolLogin = await request
      .post('/auth/login')
      .send({ email: 'carol@readyon.com', password: 'password123' })
      .expect(201);
    carolToken = carolLogin.body.access_token;

    // Fetch seeded employee IDs via the API (requires JWT)
    const empRes = await request
      .get('/employees')
      .set('Authorization', `Bearer ${carolToken}`)
      .expect(200);
    const employees: any[] = empRes.body;

    const alice = employees.find((e: any) => e.email === 'alice@readyon.com');
    const bob = employees.find((e: any) => e.email === 'bob@readyon.com');
    const carol = employees.find((e: any) => e.email === 'carol@readyon.com');

    employeeAliceId = alice?.id;
    employeeBobId = bob?.id;
    managerCarolId = carol?.id;

    // Fetch location IDs
    const locRes = await request
      .get('/balances/employee/' + employeeAliceId)
      .set('Authorization', `Bearer ${carolToken}`)
      .expect(200);
    const balances: any[] = locRes.body;

    // Use IDs from Alice's seeded balances
    locationNycId = balances.find((b: any) => b.locationId)?.locationId;
    // For a second location we can query directly from HCM admin or derive it differently
    // We'll fetch all balances and get a distinct second location
    const allLocs = balances.map((b: any) => b.locationId);
    locationLdnId = allLocs.find((id: string) => id !== locationNycId) ?? locationNycId;
  }, 30000);

  afterAll(async () => {
    await app.close();
  });

  // Reset both mock HCM state and local DB requests before each test
  beforeEach(async () => {
    // Clear local time_off_requests so balance calculations start fresh
    if (dataSource) {
      await dataSource.query('DELETE FROM time_off_requests');
      // Reset all local balances back to 10 days
      await dataSource.query(`UPDATE time_off_balances SET balanceDays = 10, version = version + 1, lastSyncedAt = datetime('now')`);
    }
    // Reset mock HCM
    await resetHcm();
    // Re-seed HCM with default balances matching the seeded DB records
    if (employeeAliceId && locationNycId) {
      await setHcmBalance(employeeAliceId, locationNycId, 10);
    }
    if (employeeAliceId && locationLdnId && locationLdnId !== locationNycId) {
      await setHcmBalance(employeeAliceId, locationLdnId, 10);
    }
    if (employeeBobId && locationNycId) {
      await setHcmBalance(employeeBobId, locationNycId, 10);
    }
  });

  // -------------------------------------------------------------------------
  // Auth tests
  // -------------------------------------------------------------------------

  describe('POST /auth/login', () => {
    it('returns a JWT token with valid credentials', async () => {
      const res = await request
        .post('/auth/login')
        .send({ email: 'alice@readyon.com', password: 'password123' })
        .expect(201);

      expect(res.body.access_token).toBeDefined();
      expect(typeof res.body.access_token).toBe('string');
      expect(res.body.employee).toMatchObject({ email: 'alice@readyon.com', role: 'EMPLOYEE' });
    });

    it('returns 401 with invalid credentials', async () => {
      await request
        .post('/auth/login')
        .send({ email: 'alice@readyon.com', password: 'wrongpassword' })
        .expect(401);
    });
  });

  // -------------------------------------------------------------------------
  // Balance tests
  // -------------------------------------------------------------------------

  describe('GET /balances/me/:locationId', () => {
    it('employee can view their effective balance', async () => {
      if (!locationNycId) return;
      const res = await request
        .get(`/balances/me/${locationNycId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      expect(res.body.balance).toBeDefined();
      expect(typeof res.body.effectiveDays).toBe('number');
      expect(res.body.effectiveDays).toBeGreaterThanOrEqual(0);
    });
  });

  // -------------------------------------------------------------------------
  // Request submission tests
  // -------------------------------------------------------------------------

  describe('POST /time-off/requests', () => {
    it('employee can submit a valid time-off request and status is PENDING', async () => {
      if (!locationNycId) return;
      const res = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2025-09-01',
          endDate: '2025-09-05',
          daysRequested: 5,
        })
        .expect(201);

      expect(res.body.id).toBeDefined();
      expect(res.body.status).toBe('PENDING');
      expect(res.body.employeeId).toBe(employeeAliceId);
    });

    it('employee cannot submit request exceeding effective balance (400)', async () => {
      if (!locationNycId) return;
      await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2025-09-01',
          endDate: '2025-09-30',
          daysRequested: 999, // far exceeds balance
        })
        .expect(400);
    });
  });

  // -------------------------------------------------------------------------
  // Approval tests
  // -------------------------------------------------------------------------

  describe('PATCH /time-off/requests/:id/approve', () => {
    it('manager approves a PENDING request, HCM confirms → status=APPROVED, balance deducted', async () => {
      if (!locationNycId) return;

      // 1. Submit request
      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2025-09-01',
          endDate: '2025-09-03',
          daysRequested: 3,
        })
        .expect(201);

      const reqId = createRes.body.id;

      // 2. Approve as manager
      const approveRes = await request
        .patch(`/time-off/requests/${reqId}/approve`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(200);

      expect(approveRes.body.status).toBe('APPROVED');
      expect(approveRes.body.hcmReferenceId).toBeDefined();

      // 3. Verify balance was deducted
      const balanceRes = await request
        .get(`/balances/me/${locationNycId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      // Effective balance = raw balance – pending/approved days
      // After approval, raw balance should be 7 (10 - 3)
      expect(parseFloat(balanceRes.body.balance.balanceDays)).toBe(7);
    });

    it('manager approves request, HCM returns 422 (insufficient) → request becomes REJECTED', async () => {
      if (!locationNycId) return;

      // Configure HCM to have 0 balance for Alice — HCM will reject
      await setHcmBalance(employeeAliceId, locationNycId, 0);

      // Submit request (local balance is still 10, so this passes locally)
      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2025-09-01',
          endDate: '2025-09-03',
          daysRequested: 3,
        })
        .expect(201);

      const reqId = createRes.body.id;

      // Approve — HCM will reject due to insufficient HCM balance
      const approveRes = await request
        .patch(`/time-off/requests/${reqId}/approve`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(200);

      expect(approveRes.body.status).toBe('REJECTED');
      expect(approveRes.body.rejectionReason).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // Cancellation tests
  // -------------------------------------------------------------------------

  describe('DELETE /time-off/requests/:id', () => {
    it('employee can cancel their own PENDING request → status=CANCELLED', async () => {
      if (!locationNycId) return;

      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2025-10-01',
          endDate: '2025-10-02',
          daysRequested: 2,
        })
        .expect(201);

      const reqId = createRes.body.id;

      const cancelRes = await request
        .delete(`/time-off/requests/${reqId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      expect(cancelRes.body.status).toBe('CANCELLED');
    });

    it('employee cannot cancel another employee request → 403', async () => {
      if (!locationNycId) return;

      // Alice creates a request
      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2025-10-01',
          endDate: '2025-10-02',
          daysRequested: 2,
        })
        .expect(201);

      const reqId = createRes.body.id;

      // Bob tries to cancel Alice's request
      await request
        .delete(`/time-off/requests/${reqId}`)
        .set('Authorization', `Bearer ${bobToken}`)
        .expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // HCM batch sync tests
  // -------------------------------------------------------------------------

  describe('POST /hcm/sync/batch', () => {
    it('HCM batch sync updates local balances when called with correct API key → 200', async () => {
      if (!locationNycId) return;

      const res = await request
        .post('/hcm/sync/batch')
        .set('x-api-key', HCM_API_KEY)
        .send({
          balances: [
            { employeeId: employeeAliceId, locationId: locationNycId, balanceDays: 20 },
          ],
        })
        .expect(201);

      expect(res.body.message).toContain('Synced');

      // Verify balance updated in the local DB
      const balanceRes = await request
        .get(`/balances/me/${locationNycId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      expect(parseFloat(balanceRes.body.balance.balanceDays)).toBe(20);
    });

    it('HCM batch sync without API key returns 401', async () => {
      await request
        .post('/hcm/sync/batch')
        .send({ balances: [] })
        .expect(401);
    });

    it('HCM batch sync with wrong API key returns 401', async () => {
      await request
        .post('/hcm/sync/batch')
        .set('x-api-key', 'wrong-key')
        .send({ balances: [] })
        .expect(401);
    });
  });

  // -------------------------------------------------------------------------
  // Work anniversary simulation test
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // HCM unreliability defensive checks
  // -------------------------------------------------------------------------

  describe('HCM unreliability defensive checks', () => {
    it('defensive local check rejects over-balance request even when HCM would silently succeed', async () => {
      if (!locationNycId) return;

      // Configure mock HCM to omit errors (i.e., silently succeed even on over-balance)
      await axios.post(`${HCM_BASE}/hcm/admin/config`, { omitErrors: true });

      // Snapshot HCM balance before
      const beforeBalances = (await axios.get(`${HCM_BASE}/hcm/admin/balances`)).data;
      const beforeAliceBalance = beforeBalances.find(
        (b: any) => b.employeeId === employeeAliceId && b.locationId === locationNycId,
      );
      const beforeDays = beforeAliceBalance?.balanceDays ?? 10;

      // Local balance is 10 — submit a request for 15 days. Local check should fail.
      await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-03-01',
          endDate: '2026-03-15',
          daysRequested: 15,
        })
        .expect(400);

      // HCM balance should be unchanged — defensive check prevented the HCM call.
      const afterBalances = (await axios.get(`${HCM_BASE}/hcm/admin/balances`)).data;
      const afterAliceBalance = afterBalances.find(
        (b: any) => b.employeeId === employeeAliceId && b.locationId === locationNycId,
      );
      expect(afterAliceBalance?.balanceDays ?? 10).toBe(beforeDays);

      // Reset HCM config
      await axios.post(`${HCM_BASE}/hcm/admin/config`, { omitErrors: false });
    });

    it('defensive local check catches insufficient balance before HCM approval', async () => {
      if (!locationNycId) return;

      // Configure mock HCM to omit errors
      await axios.post(`${HCM_BASE}/hcm/admin/config`, { omitErrors: true });

      // Submit a 3-day request and approve it → balance becomes 7 locally, 7 on HCM.
      const firstRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-04-01',
          endDate: '2026-04-03',
          daysRequested: 3,
        })
        .expect(201);

      await request
        .patch(`/time-off/requests/${firstRes.body.id}/approve`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(200);

      // Now submit another 8-day request. Effective balance is 7, so local check rejects.
      await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-04-10',
          endDate: '2026-04-18',
          daysRequested: 8,
        })
        .expect(400);

      // Reset HCM config
      await axios.post(`${HCM_BASE}/hcm/admin/config`, { omitErrors: false });
    });
  });

  // -------------------------------------------------------------------------
  // Concurrent approval race
  // -------------------------------------------------------------------------

  describe('Concurrent approval race', () => {
    it('true concurrent HTTP approvals — only one wins, second is gracefully handled', async () => {
      if (!locationNycId) return;

      // Create two 6-day requests for Alice (total 12, balance only 10)
      const req1Res = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-05-01',
          endDate: '2026-05-06',
          daysRequested: 6,
        })
        .expect(201);

      // Second request — at submission time, effective balance is 10 - 6 = 4, so a 6-day
      // request can't even be created. To force the race we insert the second request
      // directly via the data source so both are PENDING before approvals fire.
      const req1Id = req1Res.body.id;

      // Insert second request directly into the DB so it bypasses the defensive submit check.
      const req2Id = '11111111-1111-1111-1111-111111111111';
      await dataSource.query(
        `INSERT INTO time_off_requests (id, employeeId, locationId, startDate, endDate, daysRequested, status, needsReview, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, datetime('now'), datetime('now'))`,
        [req2Id, employeeAliceId, locationNycId, '2026-05-10', '2026-05-15', 6],
      );

      // Fire both approvals in parallel via Promise.allSettled
      const [res1, res2] = await Promise.allSettled([
        request
          .patch(`/time-off/requests/${req1Id}/approve`)
          .set('Authorization', `Bearer ${carolToken}`),
        request
          .patch(`/time-off/requests/${req2Id}/approve`)
          .set('Authorization', `Bearer ${carolToken}`),
      ]);

      // Collect outcomes
      const outcomes: string[] = [];
      for (const r of [res1, res2]) {
        if (r.status === 'fulfilled') {
          outcomes.push(r.value.body?.status || `HTTP_${r.value.status}`);
        } else {
          outcomes.push('REJECTED_PROMISE');
        }
      }

      // Exactly one should be APPROVED, the other should be REJECTED (or conflict-handled)
      const approvedCount = outcomes.filter(o => o === 'APPROVED').length;
      expect(approvedCount).toBe(1);

      // Final balance: should be 10 - 6 = 4 (NOT -2)
      const balanceRes = await request
        .get(`/balances/me/${locationNycId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);
      expect(parseFloat(balanceRes.body.balance.balanceDays)).toBe(4);
    });
  });

  // -------------------------------------------------------------------------
  // Batch sync edge cases
  // -------------------------------------------------------------------------

  describe('Batch sync edge cases', () => {
    it('batch sync with unknown employee+location combo creates new balance record', async () => {
      if (!locationNycId) return;

      const NEW_EMP_UUID = '00000000-0000-0000-0000-000000000999';

      // Seed an employee with the fixed UUID so the FK constraint on time_off_balances
      // is satisfied. This simulates an employee that exists but has no balance for this location yet.
      await dataSource.query(
        `INSERT INTO employees (id, name, email, role, password, createdAt, updatedAt)
         VALUES (?, 'New Hire', 'newhire@readyon.com', 'EMPLOYEE', 'password123', datetime('now'), datetime('now'))`,
        [NEW_EMP_UUID],
      );

      await request
        .post('/hcm/sync/batch')
        .set('x-api-key', HCM_API_KEY)
        .send({
          balances: [
            { employeeId: NEW_EMP_UUID, locationId: locationNycId, balanceDays: 15 },
          ],
        })
        .expect(201);

      // Query the data source directly to verify the new record was created.
      const rows = await dataSource.query(
        `SELECT balanceDays FROM time_off_balances WHERE employeeId = ? AND locationId = ?`,
        [NEW_EMP_UUID, locationNycId],
      );
      expect(rows.length).toBe(1);
      expect(parseFloat(rows[0].balanceDays)).toBe(15);

      // Cleanup: remove the seeded employee, its balance, and its sync logs so other tests are unaffected.
      await dataSource.query(`DELETE FROM balance_sync_logs WHERE employeeId = ?`, [NEW_EMP_UUID]);
      await dataSource.query(`DELETE FROM time_off_balances WHERE employeeId = ?`, [NEW_EMP_UUID]);
      await dataSource.query(`DELETE FROM employees WHERE id = ?`, [NEW_EMP_UUID]);
    });

    it('batch sync reducing balance below pending flags requests for review', async () => {
      if (!locationNycId) return;

      // Alice submits a PENDING 8-day request
      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-06-01',
          endDate: '2026-06-08',
          daysRequested: 8,
        })
        .expect(201);

      const reqId = createRes.body.id;

      // Batch sync sets Alice's balance to 5 (below 8)
      await request
        .post('/hcm/sync/batch')
        .set('x-api-key', HCM_API_KEY)
        .send({
          balances: [
            { employeeId: employeeAliceId, locationId: locationNycId, balanceDays: 5 },
          ],
        })
        .expect(201);

      // Query needsReview=true as manager
      const listRes = await request
        .get('/time-off/requests?needsReview=true')
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(200);

      const found = (listRes.body as any[]).find(r => r.id === reqId);
      expect(found).toBeDefined();
      expect(Boolean(found.needsReview)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Authorization enforcement
  // -------------------------------------------------------------------------

  describe('Authorization enforcement', () => {
    it('employee cannot approve a request (403)', async () => {
      if (!locationNycId) return;

      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-07-01',
          endDate: '2026-07-03',
          daysRequested: 3,
        })
        .expect(201);

      await request
        .patch(`/time-off/requests/${createRes.body.id}/approve`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(403);
    });

    it('malformed JWT returns 401', async () => {
      await request
        .get('/time-off/requests')
        .set('Authorization', 'Bearer totally-not-a-jwt')
        .expect(401);
    });
  });

  // -------------------------------------------------------------------------
  // Input validation
  // -------------------------------------------------------------------------

  describe('Input validation', () => {
    it('POST /time-off/requests rejects invalid UUID for locationId', async () => {
      await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: 'not-a-uuid',
          startDate: '2026-08-01',
          endDate: '2026-08-03',
          daysRequested: 3,
        })
        .expect(400);
    });

    it('POST /time-off/requests rejects endDate before startDate', async () => {
      if (!locationNycId) return;

      const res = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-06-10',
          endDate: '2026-06-01',
          daysRequested: 3,
        })
        .expect(400);

      const messages = Array.isArray(res.body.message) ? res.body.message.join(' ') : String(res.body.message || '');
      expect(messages.toLowerCase()).toContain('after');
    });
  });

  // -------------------------------------------------------------------------
  // HCM idempotency
  // -------------------------------------------------------------------------

  describe('HCM idempotency', () => {
    it('approving the same request flow yields consistent HCM state via idempotency key', async () => {
      if (!locationNycId) return;

      // Alice submits a 3-day request
      const createRes = await request
        .post('/time-off/requests')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          locationId: locationNycId,
          startDate: '2026-09-01',
          endDate: '2026-09-03',
          daysRequested: 3,
        })
        .expect(201);

      const reqId = createRes.body.id;

      // Manager approves → HCM deducts, both sides now at 7.
      const approveRes = await request
        .patch(`/time-off/requests/${reqId}/approve`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(200);

      expect(approveRes.body.status).toBe('APPROVED');
      const originalReferenceId = approveRes.body.hcmReferenceId;
      expect(originalReferenceId).toBeDefined();

      // Check HCM balance is 7 after deduction
      const balancesBefore = (await axios.get(`${HCM_BASE}/hcm/admin/balances`)).data;
      const beforeRecord = balancesBefore.find(
        (b: any) => b.employeeId === employeeAliceId && b.locationId === locationNycId,
      );
      expect(beforeRecord.balanceDays).toBe(7);

      // Call POST /hcm/time-off directly with the SAME requestId
      const idempotentRes = await axios.post(`${HCM_BASE}/hcm/time-off`, {
        employeeId: employeeAliceId,
        locationId: locationNycId,
        daysRequested: 3,
        requestId: reqId,
      });

      // Idempotency: same referenceId returned, no double-deduction
      expect(idempotentRes.data.referenceId).toBe(originalReferenceId);

      const balancesAfter = (await axios.get(`${HCM_BASE}/hcm/admin/balances`)).data;
      const afterRecord = balancesAfter.find(
        (b: any) => b.employeeId === employeeAliceId && b.locationId === locationNycId,
      );
      expect(afterRecord.balanceDays).toBe(7);
    });
  });

  // -------------------------------------------------------------------------
  // Work anniversary simulation
  // -------------------------------------------------------------------------

  describe('Work anniversary simulation', () => {
    it('mock HCM anniversary gives +5 days, real-time sync updates local balance', async () => {
      if (!locationNycId || !employeeAliceId) return;

      // Step 1: sync local with HCM first so beforeDays matches HCM (10)
      await request
        .post(`/hcm/sync/realtime/${employeeAliceId}/${locationNycId}`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(201);

      const beforeRes = await request
        .get(`/balances/me/${locationNycId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      const beforeDays = parseFloat(beforeRes.body.balance.balanceDays);

      // Step 2: trigger anniversary bonus on HCM (adds 5 to all Alice's HCM balances)
      await axios.post(`${HCM_BASE}/hcm/admin/simulate/anniversary/${employeeAliceId}`, {
        bonusDays: 5,
      });

      // Step 3: trigger real-time sync to pull updated HCM balance into local DB
      await request
        .post(`/hcm/sync/realtime/${employeeAliceId}/${locationNycId}`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(201);

      // Step 4: verify local balance increased by 5
      const afterRes = await request
        .get(`/balances/me/${locationNycId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      const afterDays = parseFloat(afterRes.body.balance.balanceDays);
      expect(afterDays).toBe(beforeDays + 5);
    });
  });
});
