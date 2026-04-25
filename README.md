# Time-Off Microservice

A NestJS + SQLite microservice that manages the full lifecycle of employee time-off requests while maintaining balance synchronization with an external HCM (Human Capital Management) system.

> **Take-home assessment**

## Architecture

```
time-off-microservice/
├── apps/
│   ├── time-off-service/          # Main REST API (port 3000)
│   │   └── src/modules/
│   │       ├── auth/              # JWT login + role guards
│   │       ├── employees/         # Employee entity + seed
│   │       ├── locations/         # Location entity + seed
│   │       ├── balances/          # Balance cache + optimistic locking + sync
│   │       ├── requests/          # Time-off request state machine
│   │       └── hcm/               # HCM HTTP client + batch/realtime sync
│   └── mock-hcm-server/           # Stateful mock HCM system (port 3001)
├── docs/
│   └── TRD.md                     # Technical Requirements Document
└── README.md
```

## Quick Start

### Prerequisites
- Node.js 18+
- npm 9+

### 1. Start the Mock HCM Server
```bash
cd apps/mock-hcm-server
npm install
npm start
# Runs on http://localhost:3001
```

### 2. Start the Time-Off Service
```bash
cd apps/time-off-service
npm install
npm start
# Runs on http://localhost:3000
```

### 3. Try It Out

```bash
# Login as an employee
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@readyon.com","password":"password123"}'

# Use the token to check balance
TOKEN="<token from above>"
curl http://localhost:3000/balances/me/<locationId> \
  -H "Authorization: Bearer $TOKEN"

# Submit a time-off request
curl -X POST http://localhost:3000/time-off/requests \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"locationId":"<id>","startDate":"2026-06-01","endDate":"2026-06-03","daysRequested":2}'
```

**Seeded credentials:**
| Email | Password | Role |
|---|---|---|
| alice@readyon.com | password123 | EMPLOYEE |
| bob@readyon.com | password123 | EMPLOYEE |
| carol@readyon.com | password123 | MANAGER |

## API Reference

### Auth
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | /auth/login | Public | Get JWT token |

### Employee Endpoints
| Method | Path | Role | Description |
|---|---|---|---|
| GET | /balances/me/:locationId | EMPLOYEE | Effective balance (cached - pending) |
| POST | /time-off/requests | EMPLOYEE | Submit request |
| GET | /time-off/requests | EMPLOYEE | List own requests |
| GET | /time-off/requests/:id | EMPLOYEE | Get request |
| DELETE | /time-off/requests/:id | EMPLOYEE | Cancel PENDING request |

### Shared (any authenticated user)
| Method | Path | Role | Description |
|---|---|---|---|
| GET | /employees | Any | List all employees (used to look up IDs) |
| GET | /employees/:id | Any | Get a single employee |

### Manager Endpoints
| Method | Path | Role | Description |
|---|---|---|---|
| GET | /time-off/requests?status=PENDING | MANAGER | All requests (filter by status) |
| GET | /time-off/requests?needsReview=true | MANAGER | All requests flagged for manual review |
| PATCH | /time-off/requests/:id/approve | MANAGER | Approve → HCM submit |
| PATCH | /time-off/requests/:id/reject | MANAGER | Reject with reason |
| GET | /balances/employee/:id | MANAGER | All balances for an employee |
| GET | /balances/employee/:emp/location/:loc/logs | MANAGER | Sync log audit trail for an emp×loc pair |

### HCM Integration
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | /hcm/sync/batch | x-api-key header | Receive HCM batch push |
| POST | /hcm/sync/realtime/:emp/:loc | MANAGER | On-demand HCM refresh |

### Mock HCM Admin (for testing)
| Method | Path | Description |
|---|---|---|
| GET | /hcm/admin/balances | Inspect all balances |
| POST | /hcm/admin/balances/:emp/:loc | Set a balance |
| POST | /hcm/admin/simulate/anniversary/:emp | Add anniversary bonus |
| POST | /hcm/admin/batch-push | Push all to ReadyOn batch endpoint |
| POST | /hcm/admin/config | Set unreliable mode (omitErrors, simulateDelay) |
| POST | /hcm/admin/reset | Reset state |

## Running Tests

```bash
cd apps/time-off-service

# Unit tests (no DB, no network)
npm run test:unit

# Integration tests (in-memory SQLite, mocked HCM)
npm run test:integration

# E2E tests (requires mock HCM server running on port 3001)
npm run test:e2e

# All tests with coverage report
npm run test:cov
```

### Coverage Results
```
All files  | 96.00% Stmts | 79.43% Branch | 88.46% Funcs | 97.42% Lines
```

**78 tests total: 39 unit + 16 integration + 23 E2E**

- [`docs/TEST-REPORT.md`](docs/TEST-REPORT.md) — every test case by name, grouped by tier
- [`docs/COVERAGE.md`](docs/COVERAGE.md) — per-file coverage report + uncovered-code explanations

All test scripts use `jest --verbose` so each test name is printed during local runs.

#### What the tests cover
- ✅ Full request lifecycle (PENDING → APPROVED/REJECTED/CANCELLED)
- ✅ Optimistic locking prevents double-spend under contention
- ✅ True concurrent HTTP approval race (`Promise.all` on two approvals)
- ✅ HCM silent-success scenario — defensive local check rejects over-balance
- ✅ HCM 422 insufficient balance error handling
- ✅ HCM unreachable / timeout handling
- ✅ HCM idempotency — duplicate submission returns same referenceId (no double-deduct)
- ✅ Compensating transaction — local failure after HCM approval re-credits HCM
- ✅ Batch sync creates new balance records for unknown employee/location pairs
- ✅ Batch sync flags PENDING requests as `needsReview` when new balance < pending total
- ✅ Work anniversary simulation + real-time sync
- ✅ Role-based authz — employee cannot approve, malformed JWT returns 401
- ✅ Input validation — invalid UUIDs, endDate before startDate, missing fields

## Key Design Decisions

### Optimistic Concurrency Control
The `time_off_balances` table has a `version` column. Every balance update does:
```sql
UPDATE ... SET version = version + 1 WHERE version = :expectedVersion
```
If two approvals race, the second fails with `ConflictException`.

### Defensive Local Check
Before calling HCM, the service computes:
```
effective_balance = balance_days - SUM(daysRequested WHERE status = 'PENDING')
```
If insufficient locally, HCM is never called. This handles cases where HCM may not reliably return errors.

### Two-Phase Approval
1. Local balance check → reject immediately if insufficient
2. POST to HCM → if HCM rejects or is unreachable, mark REJECTED
3. On HCM success → deduct balance atomically + mark APPROVED

See [`docs/TRD.md`](docs/TRD.md) for the full Technical Requirements Document.

## Manual Smoke Test (End-to-End Walkthrough)

This walks through the full flow: employee submits → manager approves → HCM confirms → balance deducted → work-anniversary bonus → batch sync. Requires `jq` (`sudo apt install jq`).

```bash
# Terminal 1 — mock HCM server
cd apps/mock-hcm-server && npm start      # http://localhost:3001

# Terminal 2 — time-off service
cd apps/time-off-service && npm start      # http://localhost:3000
```

Then in terminal 3:

```bash
# 1. Login as employee (Alice) and manager (Carol)
ALICE=$(curl -s -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@readyon.com","password":"password123"}' | jq -r .access_token)

CAROL=$(curl -s -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"carol@readyon.com","password":"password123"}' | jq -r .access_token)

# 2. Get Alice's employee ID and a location ID
ALICE_ID=$(curl -s http://localhost:3000/employees -H "Authorization: Bearer $CAROL" \
  | jq -r '.[] | select(.email=="alice@readyon.com") | .id')

LOCATION=$(curl -s http://localhost:3000/balances/employee/$ALICE_ID \
  -H "Authorization: Bearer $CAROL" | jq -r '.[0].locationId')

echo "Alice: $ALICE_ID | Location: $LOCATION"

# 3. Alice checks her balance (should be 10 days)
curl -s http://localhost:3000/balances/me/$LOCATION \
  -H "Authorization: Bearer $ALICE" | jq

# 4. Alice submits a 2-day request
REQ=$(curl -s -X POST http://localhost:3000/time-off/requests \
  -H "Authorization: Bearer $ALICE" -H "Content-Type: application/json" \
  -d "{\"locationId\":\"$LOCATION\",\"startDate\":\"2026-06-01\",\"endDate\":\"2026-06-02\",\"daysRequested\":2}" \
  | jq -r .id)
echo "Request: $REQ"

# 5. Manager approves → local check → HCM submit → deduct balance
curl -s -X PATCH http://localhost:3000/time-off/requests/$REQ/approve \
  -H "Authorization: Bearer $CAROL" | jq

# 6. Verify balance deducted locally (8 remaining)
curl -s http://localhost:3000/balances/me/$LOCATION \
  -H "Authorization: Bearer $ALICE" | jq '.balance.balanceDays'

# 7. Verify HCM deducted (also 8)
curl -s http://localhost:3001/hcm/admin/balances | jq

# 8. Simulate work anniversary bonus (+5 days on HCM)
curl -s -X POST http://localhost:3001/hcm/admin/simulate/anniversary/$ALICE_ID \
  -H "Content-Type: application/json" -d '{"bonusDays":5}' | jq

# 9. Manager triggers real-time sync → local cache pulls HCM's 13
curl -s -X POST http://localhost:3000/hcm/sync/realtime/$ALICE_ID/$LOCATION \
  -H "Authorization: Bearer $CAROL" | jq

# 10. Alice's balance now reflects the anniversary bonus
curl -s http://localhost:3000/balances/me/$LOCATION \
  -H "Authorization: Bearer $ALICE" | jq '.balance.balanceDays'

# 11. Simulate HCM pushing batch update (reduces Alice to 5 days on purpose)
curl -s -X POST http://localhost:3000/hcm/sync/batch \
  -H "x-api-key: hcm-sync-api-key-2024" -H "Content-Type: application/json" \
  -d "{\"balances\":[{\"employeeId\":\"$ALICE_ID\",\"locationId\":\"$LOCATION\",\"balanceDays\":5}]}" | jq

# 12. Check balance reduced
curl -s http://localhost:3000/balances/me/$LOCATION \
  -H "Authorization: Bearer $ALICE" | jq '.balance.balanceDays'

# 13. List requests flagged needsReview (if any pending would have been starved)
curl -s "http://localhost:3000/time-off/requests?needsReview=true" \
  -H "Authorization: Bearer $CAROL" | jq

# 14. Test HCM unreliability — put HCM in silent-success mode
curl -s -X POST http://localhost:3001/hcm/admin/config \
  -H "Content-Type: application/json" -d '{"omitErrors":true}' | jq

# 15. Alice tries a huge over-balance request — REJECTED at local defensive check
#     (HCM would have silently succeeded, but local check saves us)
curl -s -X POST http://localhost:3000/time-off/requests \
  -H "Authorization: Bearer $ALICE" -H "Content-Type: application/json" \
  -d "{\"locationId\":\"$LOCATION\",\"startDate\":\"2026-07-01\",\"endDate\":\"2026-07-30\",\"daysRequested\":99}" | jq
# Expect 400 with "Insufficient balance" — HCM was never called.
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `JWT_SECRET` | readyon-jwt-secret-2024 | JWT signing secret |
| `HCM_BASE_URL` | http://localhost:3001 | Mock HCM server URL |
| `HCM_API_KEY` | hcm-sync-api-key-2024 | API key for batch sync |
