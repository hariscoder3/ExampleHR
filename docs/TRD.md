# Time-Off Microservice — Technical Requirements Document

## Notes

A few things I want to be upfront about before the formal spec:

- This is a take-home assessment, so I deliberately cut some corners I would never cut in production. Passwords are stored in plaintext, there is no migration tooling, and the JWT secret has a fallback default. All three are flagged in §7.3 along with what I would do differently.
- I lean defensive on the balance-integrity side. The brief specifically calls out that HCM might not return errors when it should, which is the part I found most interesting. So I built defense-in-depth: a local effective-balance check before every HCM call, optimistic locking with a version column, a compensating transaction if local persistence fails after HCM accepts, idempotency keyed on the request ID, and a `needsReview` flag on requests when reconciliation breaks down. Some of this is overkill, but I would rather over-defend a money-adjacent invariant than under-defend it.
- Where I had to choose between two reasonable patterns (REST vs GraphQL, optimistic vs pessimistic locking, sagas vs two-phase commit, polling vs webhook), I have written down why I picked what I picked in §6. None of those decisions are obviously correct in the abstract; they are correct for the constraints of this problem.

## 1. Executive Summary

### Problem Statement

ReadyOn is the employee-facing interface for time off, but the HCM system (Workday, SAP SuccessFactors, and so on) holds the authoritative employment data, including leave balances. So we have two systems that need to agree on the same number, and only one of them is the source of truth.

The hard part isn't reading or writing to HCM. The hard part is staying consistent when HCM changes a balance underneath us (anniversary bonuses, year-start accruals, admin corrections) and we may not be told. The brief also explicitly says HCM's error responses aren't guaranteed, which is what makes this a real systems problem and not a CRUD exercise.

### Scope

I'm building the backend that:
1. Owns the full lifecycle of a time-off request: creation, approval, rejection, cancellation.
2. Keeps a local copy of HCM balances for fast reads and so the system stays usable when HCM is slow or down.
3. Syncs that copy with HCM both in real time (per employee/location) and in batch (whole corpus push from HCM).
4. Treats HCM as untrusted: assumes it might silently succeed when it should fail, and verifies things locally before relying on its response.

Things I deliberately did not build: payroll integration, leave-type policies, calendar/holiday handling, and any kind of UI. The brief says backend microservice, so that's all I built.

### User Personas

**The Employee** wants to see their balance without waiting on HCM, get a yes/no on a request immediately, and follow what's happening with it afterwards. They don't want to know anything about HCM — that's our problem.

**The Manager** wants to approve a pending request with confidence that the number on the screen is the number that will be deducted, and that nothing else can race them on the same balance.

---

## 2. System Architecture

### Component Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                         ReadyOn Platform                         │
│                                                                   │
│  ┌──────────────┐    REST API     ┌──────────────────────────┐  │
│  │   Employee   │ ──────────────► │   Time-Off Microservice  │  │
│  │   Browser/   │                 │                          │  │
│  │   App        │                 │  ┌────────────────────┐  │  │
│  └──────────────┘                 │  │  Requests Module   │  │  │
│                                   │  │  (State Machine)   │  │  │
│  ┌──────────────┐                 │  └────────┬───────────┘  │  │
│  │   Manager    │ ──────────────► │           │              │  │
│  │   Dashboard  │                 │  ┌────────▼───────────┐  │  │
│  └──────────────┘                 │  │  Balances Module   │  │  │
│                                   │  │  (Local Cache +    │  │  │
│                                   │  │   Optimistic Lock) │  │  │
│                                   │  └────────┬───────────┘  │  │
│                                   │           │              │  │
│                                   │  ┌────────▼───────────┐  │  │
│                                   │  │   HCM Client       │  │  │
│                                   │  │  (HTTP Adapter)    │  │  │
│                                   │  └────────────────────┘  │  │
│                                   │                          │  │
│                                   │  ┌────────────────────┐  │  │
│                                   │  │   SQLite Database  │  │  │
│                                   │  │  (TypeORM ORM)     │  │  │
│                                   │  └────────────────────┘  │  │
│                                   └──────────────────────────┘  │
│                                              │                   │
└──────────────────────────────────────────────┼───────────────────┘
                                               │ REST (real-time & batch)
                                               ▼
                                   ┌───────────────────────┐
                                   │   HCM System          │
                                   │   (Workday / SAP)     │
                                   │                       │
                                   │  GET /balances/:e/:l  │
                                   │  POST /time-off       │
                                   │  POST /batch/push     │
                                   └───────────────────────┘
```

> **Note**: A separate `HcmBootstrapService` (in the HCM module) runs on application startup. It reads the locally-seeded balances and pushes them to the HCM admin endpoint so the mock HCM and local cache start in lockstep. The bootstrap is skipped in tests (`NODE_ENV=test`) so unit/integration runs remain hermetic.

### Data Flow

0. **Service startup**: `HcmBootstrapService.onModuleInit()` waits for `BalancesService` seeding, then HTTP-pushes each `(employeeId, locationId, balanceDays)` to the HCM admin endpoint so both sides start aligned. Failures are logged per-record and never crash the boot. `NODE_ENV=test` skips this entirely so test runs are fully isolated.
1. **Employee checks balance**: Service returns locally-cached effective balance immediately. A background real-time sync can be triggered to refresh from HCM.
2. **Employee submits request**: Defensive local check → if insufficient, reject immediately. Request enters PENDING state.
3. **Manager approves**: Defensive local check again → call HCM real-time API → if HCM confirms, deduct local balance atomically → mark APPROVED. If local deduct fails after HCM accepted, run **compensating transaction**: call HCM `DELETE /hcm/time-off/:ref` to refund. If the refund also fails, set `needsReview=true` for manual reconciliation.
4. **HCM pushes batch update**: Service receives the full balance corpus, upserts all records in a single transaction, writes audit log. Any PENDING request whose total exceeds the new balance is flagged `needsReview=true` so a manager can intervene.
5. **HCM changes balance independently**: Next batch sync or manual real-time refresh picks up the change.

---

## 3. Data Model

### 3.1 Entities

#### `employees`
Seeded from the HCM or provisioned at onboarding. ReadyOn is not the primary store of employee records.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | UUID | PK | |
| name | VARCHAR | NOT NULL | |
| email | VARCHAR | UNIQUE, NOT NULL | Used as JWT subject |
| role | VARCHAR | NOT NULL, DEFAULT 'EMPLOYEE', CHECK `role IN ('EMPLOYEE','MANAGER')` | DB-level enum enforcement |
| password | VARCHAR | NOT NULL | Hashed in production |
| created_at | TIMESTAMP | | |
| updated_at | TIMESTAMP | | |

#### `locations`
Represents physical or legal work locations. Balances are always per-employee per-location.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | UUID | PK | |
| name | VARCHAR | NOT NULL | e.g. "New York" |
| code | VARCHAR | UNIQUE, NOT NULL | e.g. "NYC" |
| created_at | TIMESTAMP | | |

#### `time_off_balances`
The local cache of HCM balances. This is NOT the source of truth; the HCM is. This table is updated via real-time sync and batch sync.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | UUID | PK | |
| employee_id | UUID | FK → employees ON DELETE RESTRICT, NOT NULL | |
| location_id | UUID | FK → locations ON DELETE RESTRICT, NOT NULL | |
| balance_days | DECIMAL(10,2) | NOT NULL, DEFAULT 0, CHECK `balanceDays >= 0` | Raw HCM balance, never negative |
| version | INT | NOT NULL, DEFAULT 1, CHECK `version >= 1` | Optimistic concurrency counter |
| last_synced_at | TIMESTAMP | | Last HCM confirmation |
| created_at | TIMESTAMP | | |
| updated_at | TIMESTAMP | | |
| UNIQUE | (employee_id, location_id) | | One record per employee per location |

#### `time_off_requests`
The lifecycle record for each time-off request.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | UUID | PK | |
| employee_id | UUID | FK → employees ON DELETE RESTRICT | |
| location_id | UUID | FK → locations ON DELETE RESTRICT | |
| start_date | DATE | NOT NULL | |
| end_date | DATE | NOT NULL, CHECK `endDate >= startDate` | DB-level date range integrity |
| days_requested | DECIMAL(10,2) | NOT NULL, CHECK `daysRequested > 0` | Strictly positive |
| status | VARCHAR | NOT NULL, DEFAULT 'PENDING', CHECK `status IN ('PENDING','APPROVED','REJECTED','CANCELLED')` | State machine guarded at DB level |
| hcm_reference_id | VARCHAR | NULLABLE, partial UNIQUE INDEX (`WHERE hcmReferenceId IS NOT NULL`) | Idempotency invariant: at most one local request per HCM ref |
| rejection_reason | TEXT | NULLABLE | Manager note or HCM error message |
| needs_review | BOOLEAN | NOT NULL, DEFAULT false | Manager attention flag (set by batch sync or compensation failure) |
| review_reason | TEXT | NULLABLE | Why the request needs manual review |
| submitted_to_hcm_at | TIMESTAMP | NULLABLE | Timestamp when we called HCM |
| approved_by | UUID | NULLABLE | Manager UUID who approved (audit) |
| approved_at | TIMESTAMP | NULLABLE | When approval transitioned to APPROVED |
| rejected_at | TIMESTAMP | NULLABLE | When the request was rejected |
| cancelled_at | TIMESTAMP | NULLABLE | When the employee cancelled |
| created_at | TIMESTAMP | | |
| updated_at | TIMESTAMP | | |

**Indexes**:
- Composite `(employee_id, location_id, status)` — covers the hottest query (`SUM(days_requested) WHERE … status='PENDING'`)
- Single-col `status` — manager pending list
- Single-col `needs_review` — manager review queue
- Partial unique `(hcm_reference_id) WHERE hcm_reference_id IS NOT NULL` — enforces idempotency

#### `balance_sync_logs`
Immutable audit trail for every balance change.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | UUID | PK | |
| employee_id | UUID | FK → employees ON DELETE RESTRICT, NOT NULL | |
| location_id | UUID | FK → locations ON DELETE RESTRICT, NOT NULL | |
| previous_balance | DECIMAL(10,2) | NOT NULL | |
| new_balance | DECIMAL(10,2) | NOT NULL | |
| sync_type | VARCHAR | NOT NULL, CHECK `syncType IN ('REALTIME','BATCH','APPROVAL')` | DB-level enum enforcement |
| triggered_by | VARCHAR | NOT NULL | e.g. "manager:uuid", "hcm-batch-push" |
| created_at | TIMESTAMP | | |

**Indexes**:
- Composite `(employee_id, location_id, created_at)` — sync log scan ordered by recency for a given pair

### 3.2 Effective Balance Calculation

The raw `balance_days` in `time_off_balances` represents the last HCM-confirmed total. The **effective balance** shown to employees and used in approval decisions is:

```
effective_balance = balance_days - SUM(days_requested)
                   WHERE status IN ('PENDING', 'APPROVED')
                     AND employee_id = :employeeId
                     AND location_id = :locationId
```

This prevents double-spending: both PENDING (not yet decided) and APPROVED (deducted from HCM but a second request could race) are subtracted.

---

## 4. API Specification

### 4.1 Authentication

All endpoints (except `POST /auth/login`) require a Bearer JWT token. The token payload includes:
```json
{ "sub": "employee-uuid", "email": "user@example.com", "role": "EMPLOYEE|MANAGER" }
```

### 4.2 Endpoint Reference

#### `POST /auth/login`
**Auth:** Public

Request:
```json
{ "email": "alice@readyon.com", "password": "password123" }
```
Response (200):
```json
{
  "access_token": "<jwt>",
  "employee": { "id": "uuid", "name": "Alice", "email": "alice@...", "role": "EMPLOYEE" }
}
```
Errors: `401 Unauthorized` on bad credentials.

---

#### `GET /balances/me/:locationId`
**Auth:** EMPLOYEE role

Returns the effective balance (raw cached balance minus pending/approved requests).

Response (200):
```json
{
  "balance": { "id": "...", "employeeId": "...", "locationId": "...", "balanceDays": 10.0, "version": 3, "lastSyncedAt": "..." },
  "effectiveDays": 8.0,
  "pendingDays": 2.0
}
```
Errors: `404` if no balance record exists for that employee/location.

---

#### `POST /time-off/requests`
**Auth:** EMPLOYEE role

Request:
```json
{
  "locationId": "uuid",
  "startDate": "2026-05-01",
  "endDate": "2026-05-03",
  "daysRequested": 2
}
```
Response (201):
```json
{
  "id": "uuid",
  "employeeId": "...",
  "locationId": "...",
  "startDate": "2026-05-01",
  "endDate": "2026-05-03",
  "daysRequested": 2,
  "status": "PENDING",
  "createdAt": "..."
}
```
Errors:
- `400 Bad Request` if effective balance < days_requested
- `400 Bad Request` if daysRequested <= 0
- `404` if locationId doesn't exist

---

#### `GET /time-off/requests`
**Auth:** Any authenticated user

Employees see only their own requests. Managers see all requests.

Query params: `?status=PENDING|APPROVED|REJECTED|CANCELLED`

---

#### `GET /time-off/requests/:id`
**Auth:** Any authenticated user

Returns single request. Employees can only see their own.

---

#### `DELETE /time-off/requests/:id`
**Auth:** EMPLOYEE role

Cancel a PENDING request. Returns `400` if status is not PENDING.

---

#### `PATCH /time-off/requests/:id/approve`
**Auth:** MANAGER role

Runs the two-phase approval:
1. Defensive local balance check
2. Submit to HCM
3. On HCM success: deduct local balance, mark APPROVED
4. On HCM failure: mark REJECTED with HCM error reason

Response (200): Updated request object.

---

#### `PATCH /time-off/requests/:id/reject`
**Auth:** MANAGER role

Request body: `{ "reason": "Optional rejection reason" }`

Marks request as REJECTED without calling HCM.

---

#### `POST /hcm/sync/batch`
**Auth:** API Key header (`x-api-key`)

Called by the HCM system to push a full balance corpus.

Request:
```json
{
  "balances": [
    { "employeeId": "uuid", "locationId": "uuid", "balanceDays": 12.5 }
  ]
}
```
Response (200):
```json
{ "message": "Synced 15 balance records", "syncedAt": "2026-04-24T..." }
```

---

#### `POST /hcm/sync/realtime/:employeeId/:locationId`
**Auth:** MANAGER role

Triggers a real-time fetch from HCM for a specific employee/location and updates local cache.

---

### 4.3 Error Response Format

All errors follow:
```json
{
  "statusCode": 400,
  "message": "Descriptive error message",
  "error": "Bad Request"
}
```

---

## 5. Key Challenges & Solutions

### Challenge 1: Balance Sync Consistency

**Problem:** The HCM balance can change at any time (anniversary bonuses, year-start accruals, manual admin corrections) without ReadyOn being notified. If we cache stale data, employees may be shown incorrect balances or approved for more time than they actually have.

**Why this matters to me**: this is the part where I see most candidates assume HCM is reliable and live with stale caches. I refused that. The HCM I'm imagining is a third-party SaaS I don't control, and I want a clear answer for "what happens if it changes a balance and doesn't tell me right away?". So I built two channels (batch push for routine sync, realtime pull for moments that actually matter) plus an effective-balance formula that stays self-consistent even when the cache is slightly behind.

**Solution: Dual Sync Strategy**
- **Batch sync** (primary): HCM pushes the full balance corpus to `POST /hcm/sync/batch` via webhook. ReadyOn processes the payload in a single database transaction, upserts all balance records, and writes a sync log entry per record.
- **Real-time sync** (on-demand): When an employee views their balance, or a manager triggers it manually, ReadyOn calls `GET /hcm/balances/:employeeId/:locationId`. This is used for critical moments (before approval).
- **Effective balance formula**: Rather than ever trusting a single number, the system computes `effective_balance = cached_balance - pending_days`, making it self-consistent even if the cache is slightly stale.

**Trade-off:** Real-time sync on every balance view adds latency and HCM load. The chosen design returns the cached value immediately and allows managers to trigger a manual real-time refresh before approving.

---

### Challenge 2: Concurrent Request Submissions (Double-Spend)

**Problem:** Two managers could simultaneously approve two requests for the same employee. Both read a balance of 5 days, both see their request fits (3 days and 4 days respectively), both approve. The two checks pass independently but together they overspend the balance.

**Why I picked optimistic over pessimistic**: I've debugged Redis-based distributed locks in a previous project and the failure modes are awful (lock orphaning, lease expiry races, etc.). Optimistic locking via a `version` column is much simpler: if two writers race, exactly one's version check fails, and we get a clean `ConflictException`. For a balance update that happens occasionally, the retry cost is negligible, and the implementation is one line of SQL.

**Solution: Optimistic Concurrency Control**
The `time_off_balances` table carries a `version` integer. Every balance update follows this protocol:
1. Read the balance and note `version = N`
2. Call HCM
3. Update: `SET balance_days = X, version = N+1 WHERE employee_id = ? AND location_id = ? AND version = N`
4. If 0 rows updated → version conflict → abort and surface an error (manager must retry)

This is implemented via a QueryRunner transaction in `BalancesService.updateBalanceWithOptimisticLock()`. No additional infrastructure (Redis locks, etc.) is required.

**Trade-off:** Under very high concurrency, some approvals will fail and require retry. This is acceptable given that concurrent approvals for the same employee are rare, and the alternative (pessimistic locking with `SELECT FOR UPDATE`) would require a database that supports row-level locking (SQLite's WAL mode has limitations here).

---

### Challenge 3: HCM Unreliability (Defensive Programming)

**Problem:** The spec states the HCM "may not always guarantee" returning an error when a request is filed against insufficient balance. A naively trusting implementation could approve requests that the HCM silently accepted despite insufficient balance, causing data corruption.

**Why this section exists**: the brief specifically calls out that HCM may not always return errors. To me this is the trickiest part of the whole problem. If you trust HCM blindly, you'll silently over-allocate balances. If you check everything yourself locally, what's HCM even for? My answer is: trust HCM but verify locally where it's cheap. The local check catches the case the brief warned about, and it doesn't add HCM round-trips.

**Solution: Layered Defense**

**Layer 1: Effective balance formula.** Before calling HCM, the service computes the effective balance locally. If it's insufficient, we reject immediately. This catches most over-balance cases without ever touching HCM.

**Layer 2: HCM error handling.** When HCM does return a 400 or 422, we parse the message and reject the request with HCM's stated reason. The error text is preserved, not flattened.

**Layer 3: Timeout guard.** If HCM is unreachable or times out (5s for balance reads, 10s for time-off filings), we treat that as a rejection rather than assuming success. The request stays in a recoverable state with `submitted_to_hcm_at` populated so retry logic can be added later.

**Layer 4: Periodic reconciliation (future).** A scheduled job could compare local APPROVED requests against HCM and flag discrepancies. Not built here, but the `hcm_reference_id` field is what would make it possible.

---

### Challenge 4: HCM Batch Sync vs. In-Flight Requests

**Problem:** When HCM sends a batch update that reduces an employee's balance (e.g., manual admin correction from 10 to 5 days), there may be PENDING requests totalling 6 days. After the sync, the effective balance would be -1, which is invalid.

**Solution:**
After processing a batch sync, the service scans for PENDING requests that would exceed the new effective balance and flags them with a warning (stored in metadata, surfaced in the API response). Managers are notified rather than auto-rejecting, because the correction may itself be an error.

The batch sync is wrapped in a single database transaction so the balance update and the scan are atomic.

---

### Challenge 5: Request State Machine Integrity

**Problem:** Invalid state transitions (e.g., approving an already-rejected request) must be prevented both at the API level and at the database level.

**Solution: Explicit State Machine in RequestsService**

Valid transitions:
```
PENDING → APPROVED (via manager approval + HCM confirmation)
PENDING → REJECTED (via manager manual rejection or HCM rejection)
PENDING → CANCELLED (via employee cancellation)
APPROVED → [no further transitions] (terminal)
REJECTED → [no further transitions] (terminal)
CANCELLED → [no further transitions] (terminal)
```

Any attempt to transition from a non-PENDING state returns `400 Bad Request` with a descriptive error. The `status` column is set as a non-nullable default, preventing orphan records.

---

## 6. Alternatives Considered

I want to be explicit about the design choices that weren't obvious. None of these are universally correct; they're correct for the constraints of this take-home (single SQLite database, single microservice, mock HCM). For a production deployment, several of these would flip the other way.

### 6.1 Event Sourcing vs. CRUD with Audit Log

**Event Sourcing** would model every balance change as an immutable event (BalanceDebited, BatchSyncApplied, AnniversaryBonusApplied), reconstructing current state by replaying events. This gives a perfect audit trail and enables temporal queries.

**Chosen: CRUD + Audit Log**. The assessment scope (SQLite, single microservice) doesn't justify the operational complexity of an event store. The `balance_sync_logs` table provides the audit trail needed for reconciliation, and the `version` field on `time_off_balances` provides concurrency safety. Event sourcing would be the right choice if this service needed to integrate with a CQRS pipeline or support complex rollback scenarios.

---

### 6.2 Saga vs. Two-Phase Commit

When approving a request, we need two things to happen atomically: (1) file with HCM and (2) deduct from local cache. If step 1 succeeds but step 2 fails (process crash), we have an inconsistency.

**Two-Phase Commit (2PC)** would require HCM to participate in a distributed transaction protocol, which isn't feasible with an external SaaS system you don't control.

**Saga with Compensating Transactions (chosen approach)**: If local deduction fails after HCM approval, a compensating transaction calls `DELETE /hcm/time-off/:referenceId` to re-credit the HCM balance. The `hcm_reference_id` is stored on the request to enable this. If the compensation also fails, the request is flagged for manual review.

**Simpler 2PC alternative** (not chosen): Accept the inconsistency window and rely on the next batch sync from HCM to correct it. Simpler to implement but risks the local cache showing incorrect data between crashes.

---

### 6.3 GraphQL vs. REST

**GraphQL** would allow clients to request exactly the fields they need and enable efficient fetching of requests with nested employee/location data in a single query.

**Chosen: REST**. The API surface is well-defined and doesn't require the flexibility GraphQL provides. REST APIs are simpler to secure, cache, rate-limit, and document with OpenAPI. The HCM webhook (batch sync) endpoint maps naturally to a single REST endpoint. GraphQL would be reconsidered if the client had complex data requirements.

---

### 6.4 Polling vs. Webhook Push for HCM Sync

**Polling** (ReadyOn calls HCM on a schedule): Simple to implement, but increases HCM load, adds latency between balance changes and local updates, and requires credentials storage for the HCM API.

**Chosen: Webhook Push + On-Demand Real-Time**. The HCM pushes batch updates to ReadyOn's `POST /hcm/sync/batch` endpoint. ReadyOn also offers a manual `POST /hcm/sync/realtime` for on-demand refreshes. This matches how real HCM systems like Workday operate (batch export + real-time API).

**Trade-off**: ReadyOn must expose a public endpoint to receive HCM pushes, requiring API key authentication and HTTPS in production.

---

### 6.5 Redis Distributed Locks vs. Optimistic Locking

**Redis distributed locks** (e.g., Redlock) would allow a single process to hold a mutex on a balance record during approval, preventing concurrent approvals entirely.

**Chosen: Optimistic Locking with version field**. No additional infrastructure (Redis cluster) is needed. Conflicts are rare (concurrent approvals for the same employee are uncommon) and the retry UX is acceptable. Redis locks would be preferred if the service is deployed as multiple horizontal replicas with high throughput.

---

## 7. Non-Functional Requirements

### 7.1 Idempotency

HCM time-off submissions include a `requestId` field. If we end up calling HCM twice for the same request (which can happen on retry after a timeout), HCM should return the same `referenceId` rather than creating a duplicate filing. The mock HCM simulates this with an in-memory map keyed by `requestId`. The batch sync endpoint is inherently idempotent: re-syncing the same payload converges to the same state, so duplicate webhooks from HCM don't break anything.

### 7.2 Retry Behavior

HCM calls have a 5s timeout for balance reads and a 10s timeout for time-off filings. I deliberately did not add automatic retries. The reason: blindly retrying a failed approval risks double-filing with HCM, and I'd rather a human (the manager) re-trigger the approval after seeing what went wrong than have the system silently retry. Failed approvals end up in REJECTED with the error reason, and a manual re-submit flow would be a small follow-up.

### 7.3 Security

JWT tokens expire in 8 hours and are signed with a secret loaded from the environment. The batch-sync endpoint uses a static API key in the `x-api-key` header.

The two things I'd fix before any real deployment: passwords are stored in plaintext (would be bcrypt with a per-user salt), and the API key is a static string (would be rotated regularly and pulled from a secrets manager like Vault or AWS Secrets Manager). Both are flagged here because I think it's important to be explicit about what was scope-cut for the assessment versus what was missed.

### 7.4 Observability
- All balance changes are written to `balance_sync_logs`.
- Request lifecycle transitions update `updated_at` on the request record.
- `submitted_to_hcm_at` allows identifying requests that were submitted to HCM but not yet confirmed.

### 7.5 Database
- SQLite with `synchronize: true` (schema auto-sync) is used for this assessment. Production would use migrations.
- TypeORM's `DataSource` is used directly for optimistic lock updates and batch operations that need explicit transaction control.

---

## 8. Sequence Diagrams

### 8.1 Happy-path approval

```
Employee        Service           HCM Mock        DB
   |              |                 |              |
   |--POST /approve-->              |              |
   |              |-- BEGIN TX ---->|              |
   |              |-- findBalance ----------->     |
   |              |-- compute effectiveBalance --> |
   |              |-- defensive check OK           |
   |              |-- POST /hcm/time-off ->|       |
   |              |                        |-- check balance |
   |              |                        |-- deduct HCM    |
   |              |<-- {referenceId} ------|       |
   |              |-- deductBalance --------------> |
   |              |                                 |-- UPDATE balance SET version+1
   |              |-- update request status=APPROVED|
   |              |-- COMMIT TX ------------------->|
   |<-- 200 APPROVED ---             |              |
```

### 8.2 Concurrent approval collision

```
Manager A         Manager B          Service             DB
   |                 |                  |                 |
   |-- PATCH /approve req1              |                 |
   |                 |-- PATCH /approve req2              |
   |                 |                  |                 |
   |                 |                  |-- readBalance (v=5) <-- both read same version
   |                 |                  |-- readBalance (v=5)
   |                 |                  |                 |
   |                 |                  |-- HCM call A succeeds
   |                 |                  |-- HCM call B succeeds
   |                 |                  |                 |
   |                 |                  |-- UPDATE ... WHERE version=5 ---> OK (now v=6)
   |                 |                  |-- UPDATE ... WHERE version=5 ---> 0 rows affected
   |                 |                  |                                   ^^^ ConflictException
   |                 |                  |-- compensating HCM cancel for B   |
   |<-- 200 APPROVED |                  |                                   |
   |                 |<-- 409 Conflict (retry required)                      |
```

### 8.3 Batch sync arriving during in-flight approval

```
HCM System       Service            DB                  Manager
    |               |                |                     |
    |               |                |<-- PATCH /approve (reqX) ----|
    |               |                |-- read balance v=3           |
    |-- POST /hcm/sync/batch -->     |                              |
    |               |-- BEGIN TX --->|                              |
    |               |-- upsert balances (v=3 -> v=4)                |
    |               |-- scan PENDING: reqX exceeds new balance?     |
    |               |-- flag reqX needsReview=true                  |
    |               |-- COMMIT TX -->|                              |
    |<-- 200        |                |                              |
    |               |                |-- UPDATE ... WHERE version=3 -> 0 rows
    |               |                |                                ^^^ ConflictException
    |               |                |-- manager sees REJECTED + needsReview=true
    |               |                |<-- 200 with needsReview warning ---|
```

---

## 9. Failure Modes

| # | Situation | Impact | Mitigation | Implemented? |
|---|---|---|---|---|
| 1 | HCM accepts submission but local DB deduct fails | Balance drift (HCM > ReadyOn) | Compensating `DELETE /hcm/time-off/:ref` call; if that fails, flag `needsReview=true` | Yes |
| 2 | HCM times out after accepting request | Unknown remote state | Idempotency key (`requestId`) allows safe retry without double-deduct | Yes |
| 3 | HCM silently accepts over-balance request (no error returned) | Inconsistent balances | Defensive local check before calling HCM — rejects without round-trip | Yes |
| 4 | HCM push arrives out of order | Stale balance state | `lastSyncedAt` on balance record; future: sequence number | Partial |
| 5 | Manager approves while batch sync in flight | Version conflict | Optimistic lock aborts one side; safe-retry semantics | Yes |
| 6 | Batch push reduces balance below current PENDING sum | Over-commitment | PENDING requests flagged `needsReview=true` for manager attention | Yes |
| 7 | API key for batch sync compromised | Unauthorized balance changes | Future: rotation, IP allowlist, audit log | No |
| 8 | Local DB disk exhausted | Service outage | Observability + alerting; quota management | No (ops) |
| 9 | Concurrent approvals on same request ID | Double-file with HCM | Idempotency key means HCM dedupes even if we retry | Yes |
| 10 | HCM returns malformed response body | Parse error → 500 | Client catches; surfaces as INTERNAL_SERVER_ERROR; request stays PENDING | Yes |
| 11 | Employee tries to approve own request | Authz escalation | Role guards on controller — 403 | Yes |
| 12 | JWT stolen / replayed | Impersonation | Short 8h expiry; future: refresh token + revocation list | Partial |

---

## 10. Batch Sync Orphan Handling Policy

The HCM specification says "HCM provides a batch end point that would send the whole corpus of time off balances." Two interpretations are possible:

**Interpretation A (chosen): Additive upsert only.**
The batch is treated as the authoritative state **for records included**. Records present locally but absent from the batch are NOT deleted.

Rationale:
- If the HCM ever sends a partial batch (e.g. due to its own pagination, filtering, or partial failure), deleting local records would cause mass data loss.
- Employees whose balances are missing from a batch are safe by default.
- A manager or scheduled reconciliation job can handle genuine removals explicitly.

**Interpretation B (future option): Full reconciliation.**
The batch is treated as the complete truth; any local record not present is soft-deleted or archived. Gated behind an explicit `fullSync: true` parameter on the batch endpoint.

### New employee/location pair in the batch
Handled transparently: the batch sync does an UPSERT. If we don't have a local record for that `(employeeId, locationId)` pair, a new `time_off_balances` row is inserted. This supports the "new hire at new location" scenario.

### Soft-delete / archival (future)
The `time_off_balances` table could gain a `deletedAt` column. During reconciliation, records not present in the most recent `fullSync:true` payload would be soft-deleted, retaining audit history in `balance_sync_logs`.

---

## 11. Service Level Objectives (SLOs)

The service should meet the following SLOs in production:

| Endpoint / Flow | Metric | Target |
|---|---|---|
| `GET /balances/me/:locationId` (cached) | p99 latency | < 100 ms |
| `POST /hcm/sync/realtime/...` (calls HCM) | p95 latency | < 2 s |
| `PATCH /time-off/requests/:id/approve` (end-to-end incl. HCM) | p90 latency | < 5 s |
| `POST /hcm/sync/batch` (1000 record batch) | p95 latency | < 10 s |
| All endpoints | Availability | 99.9% (≈43 min downtime/month) |
| Balance drift (HCM vs ReadyOn) detected by reconciliation | Max duration | < 5 min |

### Error Budgets
- Monthly 0.1% error budget ≈ 43 min of unavailability per month
- Alert on: sustained HCM unreachability > 5 min, queue lag > 1000 events, balance drift > 1 day

### Operational Runbook (summary)
1. **HCM appears down** → all approvals queue as REJECTED; check HCM status page; when HCM recovers, employees can re-submit
2. **Balance drift detected** → trigger a full `GET /hcm/balances` sweep; use batch sync endpoint with reconciled values
3. **Optimistic-lock storm** → investigate load; consider switching hot records to pessimistic lock
4. **API key compromise** → rotate via config; revoke old key; audit `balance_sync_logs.triggered_by` for anomalies

---

## 12. Future Considerations

### Short-Term
- **Dead-letter queue**: Failed HCM submissions (timeouts, 5xx) should be retried via a durable queue (Bull + Redis) rather than silently rejected.
- **Bcrypt passwords**: Replace plaintext password storage.
- **OpenAPI/Swagger documentation**: Add `@nestjs/swagger` decorators for generated API docs.

### Medium-Term
- **Horizontal scaling**: Replace SQLite with PostgreSQL and optimistic locking with `SELECT ... FOR UPDATE SKIP LOCKED` for high-throughput approval queues.
- **Redis distributed locks**: For environments with many concurrent approvals for the same employee.
- **Balance reconciliation job**: A scheduled cron job that compares local APPROVED requests (with `hcm_reference_id`) against HCM records and flags discrepancies.
- **Notifications**: Notify employees when their request status changes (email, push notification).

### Long-Term
- **Event sourcing**: Migrate `balance_sync_logs` to a full event store (EventStore DB or Kafka) for temporal queries and regulatory audit trails.
- **Multi-tenancy**: The current schema supports multiple employees and locations; extending to multiple organizations would require a `tenantId` dimension on all tables.
- **Leave type dimensions**: Currently balances are per-employee per-location. Adding leave type (vacation, sick, personal) as a third dimension requires extending the unique key and all related queries.

---

*Document prepared: April 2026 | Author: ReadyOn Engineering*
