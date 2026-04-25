# Test Coverage Report

**Snapshot of `jest --coverage` output. Covers `apps/time-off-service/src/**/*.ts` across all three test tiers.**

## Summary

| Metric | Coverage |
|---|---|
| **Statements** | **96.00%** |
| **Branches** | **79.43%** |
| **Functions** | **88.46%** |
| **Lines** | **97.42%** |

## Tests

| Tier | Count | Location |
|---|---:|---|
| Unit | 39 | `test/unit/` |
| Integration | 16 | `test/integration/` |
| E2E | 23 | `test/e2e/` |
| **Total** | **78** | |

All 78 tests pass.

## Per-File Coverage

```
File                         | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s
-----------------------------|---------|----------|---------|---------|-------------------
All files                    |   96.00 |    79.43 |   88.46 |   97.42 |
 common/filters              |     100 |    83.33 |     100 |     100 |
  http-exception.filter.ts   |     100 |    83.33 |     100 |     100 | 20-21
 modules/auth                |   97.56 |       75 |     100 |     100 |
  auth.controller.ts         |     100 |      100 |     100 |     100 |
  auth.service.ts            |     100 |      100 |     100 |     100 |
  jwt.strategy.ts            |   93.33 |       50 |     100 |     100 | 17-23
 modules/auth/decorators     |     100 |      100 |     100 |     100 |
  current-user.decorator.ts  |     100 |      100 |     100 |     100 |
  roles.decorator.ts         |     100 |      100 |     100 |     100 |
 modules/auth/guards         |     100 |      100 |     100 |     100 |
  jwt-auth.guard.ts          |     100 |      100 |     100 |     100 |
  roles.guard.ts             |     100 |      100 |     100 |     100 |
 modules/balances            |   96.55 |     90.9 |   86.36 |   97.74 |
  balance-sync-log.entity.ts |     100 |      100 |     100 |     100 |
  balance.entity.ts          |     100 |      100 |     100 |     100 |
  balances.controller.ts     |   94.11 |      100 |      75 |   93.33 | 29
  balances.service.ts        |   95.45 |       90 |   84.61 |   97.56 | 221-225
 modules/employees           |    87.8 |       50 |      75 |   88.23 |
  employee.entity.ts         |     100 |      100 |     100 |     100 |
  employees.controller.ts    |    90.9 |      100 |   66.66 |   88.88 | 17
  employees.service.ts       |      75 |       25 |      75 |   76.92 | 29-31
 modules/hcm                 |      96 |    83.33 |   84.61 |   96.96 |
  hcm-bootstrap.service.ts   |   91.66 |    66.66 |      75 |      95 | 16
  hcm-client.service.ts      |   95.83 |      100 |      80 |   95.45 | 68
  hcm-sync.controller.ts     |     100 |       75 |     100 |     100 | 36
 modules/locations           |     100 |       50 |     100 |     100 |
  location.entity.ts         |     100 |      100 |     100 |     100 |
  locations.service.ts       |     100 |       50 |     100 |     100 | 15
 modules/requests            |   95.86 |    74.19 |   88.23 |   97.76 |
  requests.controller.ts     |   89.65 |       50 |   71.42 |   88.88 | 33,38,56
  requests.service.ts        |   96.38 |       76 |     100 |     100 | 50-58,112,155
  time-off-request.entity.ts |     100 |      100 |     100 |     100 |
 modules/requests/dto        |   94.44 |       75 |     100 |     100 |
  create-request.dto.ts      |   93.33 |       75 |     100 |     100 | 15
  reject-request.dto.ts      |     100 |      100 |     100 |     100 |
-----------------------------|---------|----------|---------|---------|-------------------
```

## Uncovered Code — Why

| Area | Why uncovered | Severity |
|---|---|---|
| `http-exception.filter.ts` lines 20-21 | The 5xx logging branch — only exercised when an unexpected non-HttpException is thrown. Filter overall now at **100% lines** | Very low |
| `hcm-bootstrap.service.ts` line 16 | The `setTimeout` wrapper inside `onModuleInit()` — bypassed in unit tests by calling `pushLocalSeedToHcm` directly | Very low |
| `requests.service.ts` line 50-58 | `findAll()` filter method — combinations of optional params not exhaustively tested | Low |
| `employees.service.ts` line 29-31 | `findOne` NotFoundException path — no test requests a missing employee | Low |
| `create-request.dto.ts` line 15 | `@IsEndAfterStart` internal branch when one date is missing | Low — DTO validator edge case |
| `jwt.strategy.ts` line 17-23 | `validate()` throws when employee not found by JWT sub — requires a stale JWT pointing to deleted user | Low |

## How to Regenerate

```bash
# Terminal 1 — start mock HCM server (required for E2E tests)
cd apps/mock-hcm-server && npm start

# Terminal 2 — run coverage
cd apps/time-off-service && npm run test:cov

# The HTML report is generated at:
apps/time-off-service/coverage/lcov-report/index.html
```

Open `coverage/lcov-report/index.html` in a browser for file-by-file drill-down with highlighted covered/uncovered lines.

## Test Strategy

Three-tier pyramid — each tier has a specific purpose:

- **Unit (31 tests)** — pure service logic with mocked repositories and HTTP client. No DB, no network. Tests each service method's business rules in isolation. Fast (<1s per file).
- **Integration (16 tests)** — real TypeORM + in-memory SQLite. Tests service + DB interactions including transactions, optimistic locking, and `needsReview` flagging across `applyBatchSync()`.
- **E2E (23 tests)** — full NestJS app via `supertest`, real HTTP requests against a live mock HCM server on port 3001. Tests the entire request lifecycle including auth, guards, controllers, services, and HCM integration.

### Coverage of Task-Level Challenges

Every challenge called out in the task brief has at least one dedicated test:

| Task challenge | Test location |
|---|---|
| "HCM may NOT reliably return errors" — defensive check | E2E: `HCM unreliability defensive checks` (2 tests) |
| "Concurrent double-spend" | E2E: `Concurrent approval race` (1 test) + integration: optimistic lock tests (2 tests) |
| "HCM sends whole corpus in batch" | E2E: `Batch sync edge cases` (2 tests) + integration: `needsReview flagging` (2 tests) |
| "External systems update HCM (anniversary)" | E2E: `Work anniversary simulation` (1 test) |
| "HCM realtime API" | Unit: `HcmClientService` (8 tests) |
| Compensating transaction on local failure | Unit: two new tests for HCM cancel success/failure paths |
| Idempotent HCM retry | E2E: `HCM idempotency` (1 test) |
| Role-based authorization | E2E: `Authorization enforcement` (2 tests) |
| Input validation | E2E: `Input validation` (2 tests) |

## Last Updated

2026-04-25 — after adding `AllExceptionsFilter` and `HcmBootstrapService` unit tests (coverage rose from 92.48% → 97.42% lines, 70 → 78 tests).
