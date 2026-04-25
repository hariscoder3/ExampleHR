# Test Report

Snapshot of every test case in the project, generated **2026-04-25**.

## Summary

| Metric | Value |
|---|---|
| **Total tests** | **78** (all passing) |
| **Test suites** | 8 |
| **Unit tests** | 39 |
| **Integration tests** | 16 |
| **E2E tests** | 23 |
| **Statement coverage** | 96.00% |
| **Line coverage** | 97.42% |
| **Branch coverage** | 79.43% |

## How to Run

```bash
# Terminal 1 — start mock HCM (required for E2E)
cd apps/mock-hcm-server && npm start

# Terminal 2 — pick the tier you want
cd apps/time-off-service
npm test                  # all 78 tests with verbose per-test output
npm run test:unit         # 39 unit tests
npm run test:integration  # 16 integration tests
npm run test:e2e          # 23 E2E tests (requires mock HCM)
npm run test:cov          # full suite + coverage report
```

All scripts use `jest --verbose` so every test name + describe block prints during the run.

---

## Unit Tests


### `test/unit/balances.service.spec.ts`


**BalancesService (unit)**


**findBalance**

- ✓ returns the balance when found
- ✓ throws NotFoundException when balance is not found

**getEffectiveBalance**

- ✓ correctly calculates effectiveDays by subtracting pending/approved days from balanceDays
- ✓ returns full balance when no pending requests exist

**updateBalanceWithOptimisticLock**

- ✓ updates balance successfully when version matches
- ✓ throws ConflictException when version mismatch (optimistic lock collision)

**applyBatchSync**

- ✓ upserts multiple balance records and writes sync logs in a transaction
- ✓ rolls back and rethrows when an error occurs during batch sync

**deductBalance**

- ✓ calls updateBalanceWithOptimisticLock with correct new balance (current - days)

**creditBalance**

- ✓ calls updateBalanceWithOptimisticLock with correct new balance (current + days)

### `test/unit/hcm-bootstrap.service.spec.ts`


**HcmBootstrapService (unit)**

- ✓ skips entirely when NODE_ENV=test
- ✓ pushes every local balance to HCM admin endpoint when running normally
- ✓ logs a warning and continues when HCM is unreachable for one record
- ✓ handles the empty-balance case gracefully (no HCM calls)

### `test/unit/hcm-client.service.spec.ts`


**HcmClientService (unit)**


**getBalance**

- ✓ returns balance data on a successful HCM response
- ✓ throws InternalServerErrorException when HCM is unreachable

**fileTimeOff**

- ✓ returns referenceId on HCM success
- ✓ throws BadRequestException preserving HCM message on 422 response
- ✓ throws BadRequestException preserving HCM message on 400 response
- ✓ throws InternalServerErrorException on network timeout

**cancelTimeOff**

- ✓ resolves successfully on HCM 200
- ✓ throws InternalServerErrorException on HCM failure

### `test/unit/http-exception.filter.spec.ts`


**AllExceptionsFilter (unit)**

- ✓ formats an HttpException (BadRequest) with the standard error envelope
- ✓ preserves the message array from class-validator (Nest wraps validation errors in an array)
- ✓ falls back to InternalServerError envelope for unknown thrown values
- ✓ formats NotFoundException with its real status code

### `test/unit/requests.service.spec.ts`


**RequestsService (unit)**


**create**

- ✓ creates a PENDING request when effective balance is sufficient
- ✓ throws BadRequestException when effective balance is insufficient

**cancel**

- ✓ changes status to CANCELLED for a PENDING request owned by the employee
- ✓ throws ForbiddenException when employee tries to cancel another employee request
- ✓ throws BadRequestException when request is not in PENDING status

**approve**

- ✓ marks request APPROVED and deducts balance when HCM accepts
- ✓ marks request REJECTED when HCM returns a 422 (insufficient balance)
- ✓ marks request REJECTED when HCM is unreachable
- ✓ throws BadRequestException when request is not in PENDING status
- ✓ HCM approves but local deduct fails → compensating HCM cancel succeeds → status REJECTED, no needsReview
- ✓ HCM approves, local deduct fails, compensating cancel ALSO fails → needsReview=true, manual reconciliation flag

**reject**

- ✓ marks request REJECTED with the provided reason
- ✓ throws BadRequestException when request is not in PENDING status

*39 tests in this tier*


## Integration Tests


### `test/integration/balances.integration.spec.ts`


**BalancesService (integration)**

- ✓ should seed balances for employees and locations
- ✓ should return correct effective balance with no pending requests
- ✓ should reduce effective balance when pending requests exist (raw balance unchanged)
- ✓ should update balance with version increment on successful optimistic lock
- ✓ should throw ConflictException on version mismatch
- ✓ should process batch sync: upsert multiple records and write sync logs
- ✓ should write a sync log entry for each batch sync update

### `test/integration/requests.integration.spec.ts`


**RequestsService (integration)**

- ✓ full happy path: create → approve (HCM success) → status=APPROVED, balance deducted
- ✓ submit with insufficient balance → BadRequestException, no request created
- ✓ cancel a PENDING request → status becomes CANCELLED
- ✓ cannot cancel a non-PENDING request → BadRequestException
- ✓ manager rejects a request → status becomes REJECTED with reason
- ✓ optimistic lock: concurrent approval on same request — second call gets ConflictException or REJECTED
- ✓ concurrent deductBalance calls trigger ConflictException on stale version

**batch sync needsReview flagging**

- ✓ batch sync flags PENDING requests as needsReview when balance reduced below pending total
- ✓ batch sync does NOT flag needsReview when new balance covers pending

*16 tests in this tier*


## E2E Tests


### `test/e2e/time-off.e2e-spec.ts`


**Time-off Service (E2E)**


**POST /auth/login**

- ✓ returns a JWT token with valid credentials
- ✓ returns 401 with invalid credentials

**GET /balances/me/:locationId**

- ✓ employee can view their effective balance

**POST /time-off/requests**

- ✓ employee can submit a valid time-off request and status is PENDING
- ✓ employee cannot submit request exceeding effective balance (400)

**PATCH /time-off/requests/:id/approve**

- ✓ manager approves a PENDING request, HCM confirms → status=APPROVED, balance deducted
- ✓ manager approves request, HCM returns 422 (insufficient) → request becomes REJECTED

**DELETE /time-off/requests/:id**

- ✓ employee can cancel their own PENDING request → status=CANCELLED
- ✓ employee cannot cancel another employee request → 403

**POST /hcm/sync/batch**

- ✓ HCM batch sync updates local balances when called with correct API key → 200
- ✓ HCM batch sync without API key returns 401
- ✓ HCM batch sync with wrong API key returns 401

**HCM unreliability defensive checks**

- ✓ defensive local check rejects over-balance request even when HCM would silently succeed
- ✓ defensive local check catches insufficient balance before HCM approval

**Concurrent approval race**

- ✓ true concurrent HTTP approvals — only one wins, second is gracefully handled

**Batch sync edge cases**

- ✓ batch sync with unknown employee+location combo creates new balance record
- ✓ batch sync reducing balance below pending flags requests for review

**Authorization enforcement**

- ✓ employee cannot approve a request (403)
- ✓ malformed JWT returns 401

**Input validation**

- ✓ POST /time-off/requests rejects invalid UUID for locationId
- ✓ POST /time-off/requests rejects endDate before startDate

**HCM idempotency**

- ✓ approving the same request flow yields consistent HCM state via idempotency key

**Work anniversary simulation**

- ✓ mock HCM anniversary gives +5 days, real-time sync updates local balance

*23 tests in this tier*

---

## Coverage Mapping

Every test in this report maps to:
- **A specific module/file** in `apps/time-off-service/src/`
- **A failure mode** documented in [TRD.md §9 Failure Modes](TRD.md)
- **A task-brief challenge** (HCM unreliability, concurrent double-spend, batch sync, etc.)

For per-file coverage percentages, see [COVERAGE.md](COVERAGE.md).
