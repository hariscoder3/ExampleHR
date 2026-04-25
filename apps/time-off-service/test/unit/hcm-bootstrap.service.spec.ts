import { Logger } from '@nestjs/common';
import { HcmBootstrapService } from '../../src/modules/hcm/hcm-bootstrap.service';
import { BalancesService } from '../../src/modules/balances/balances.service';
import { HcmClientService } from '../../src/modules/hcm/hcm-client.service';

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('HcmBootstrapService (unit)', () => {
  let balancesService: jest.Mocked<Partial<BalancesService>>;
  let hcmClientService: jest.Mocked<Partial<HcmClientService>>;
  let service: HcmBootstrapService;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    balancesService = { findAll: jest.fn() };
    hcmClientService = { seedInitialBalance: jest.fn() };
    service = new HcmBootstrapService(
      balancesService as unknown as BalancesService,
      hcmClientService as unknown as HcmClientService,
    );
    // Silence Nest's Logger output during these tests
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    jest.restoreAllMocks();
  });

  it('skips entirely when NODE_ENV=test', () => {
    process.env.NODE_ENV = 'test';
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    service.onModuleInit();

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(balancesService.findAll).not.toHaveBeenCalled();
  });

  it('pushes every local balance to HCM admin endpoint when running normally', async () => {
    process.env.NODE_ENV = 'production';
    const balances = [
      { employeeId: 'e1', locationId: 'l1', balanceDays: 10 },
      { employeeId: 'e2', locationId: 'l1', balanceDays: 8 },
    ] as any;
    (balancesService.findAll as jest.Mock).mockResolvedValue(balances);
    (hcmClientService.seedInitialBalance as jest.Mock).mockResolvedValue(undefined);

    await (service as any).pushLocalSeedToHcm();

    expect(hcmClientService.seedInitialBalance).toHaveBeenCalledTimes(2);
    expect(hcmClientService.seedInitialBalance).toHaveBeenCalledWith('e1', 'l1', 10);
    expect(hcmClientService.seedInitialBalance).toHaveBeenCalledWith('e2', 'l1', 8);
  });

  it('logs a warning and continues when HCM is unreachable for one record', async () => {
    process.env.NODE_ENV = 'production';
    const balances = [
      { employeeId: 'e1', locationId: 'l1', balanceDays: 10 },
      { employeeId: 'e2', locationId: 'l1', balanceDays: 8 },
    ] as any;
    (balancesService.findAll as jest.Mock).mockResolvedValue(balances);
    // First call fails, second succeeds — service must not throw
    (hcmClientService.seedInitialBalance as jest.Mock)
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(undefined);

    await expect((service as any).pushLocalSeedToHcm()).resolves.toBeUndefined();
    expect(hcmClientService.seedInitialBalance).toHaveBeenCalledTimes(2);
  });

  it('handles the empty-balance case gracefully (no HCM calls)', async () => {
    process.env.NODE_ENV = 'production';
    (balancesService.findAll as jest.Mock).mockResolvedValue([]);

    await (service as any).pushLocalSeedToHcm();

    expect(hcmClientService.seedInitialBalance).not.toHaveBeenCalled();
  });
});
