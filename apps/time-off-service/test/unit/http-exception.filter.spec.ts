import { ArgumentsHost, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from '../../src/common/filters/http-exception.filter';

// ---------------------------------------------------------------------------
// Helpers — fake an Express response + request via ArgumentsHost
// ---------------------------------------------------------------------------

function makeHost(method = 'GET', url = '/test'): { host: ArgumentsHost; response: any; request: any } {
  const response: any = {
    statusCode: 0,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  };
  const request: any = { method, url };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as ArgumentsHost;
  return { host, response, request };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('AllExceptionsFilter (unit)', () => {
  let filter: AllExceptionsFilter;

  beforeEach(() => {
    filter = new AllExceptionsFilter();
    // Silence Nest's Logger so 5xx tests don't print stack traces to stderr
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('formats an HttpException (BadRequest) with the standard error envelope', () => {
    const { host, response } = makeHost('POST', '/time-off/requests');
    const exception = new BadRequestException('Insufficient balance');

    filter.catch(exception, host);

    expect(response.statusCode).toBe(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      message: 'Insufficient balance',
      error: 'BadRequestException',
      path: '/time-off/requests',
    });
    expect(response.body.timestamp).toEqual(expect.any(String));
  });

  it('preserves the message array from class-validator (Nest wraps validation errors in an array)', () => {
    const { host, response } = makeHost('POST', '/time-off/requests');
    const validationException = new BadRequestException({
      statusCode: 400,
      message: ['daysRequested must be positive', 'startDate must be a valid date'],
      error: 'Bad Request',
    });

    filter.catch(validationException, host);

    expect(response.statusCode).toBe(400);
    expect(Array.isArray(response.body.message)).toBe(true);
    expect(response.body.message).toContain('daysRequested must be positive');
  });

  it('falls back to InternalServerError envelope for unknown thrown values', () => {
    const { host, response } = makeHost('GET', '/balances/me/abc');
    const unknownError = new Error('Database connection lost');

    filter.catch(unknownError, host);

    expect(response.statusCode).toBe(500);
    expect(response.body).toMatchObject({
      statusCode: 500,
      message: 'Database connection lost',
      error: 'InternalServerError',
      path: '/balances/me/abc',
    });
  });

  it('formats NotFoundException with its real status code', () => {
    const { host, response } = makeHost('GET', '/employees/missing');
    const exception = new NotFoundException('Employee missing not found');

    filter.catch(exception, host);

    expect(response.statusCode).toBe(404);
    expect(response.body.error).toBe('NotFoundException');
    expect(response.body.statusCode).toBe(404);
  });
});
