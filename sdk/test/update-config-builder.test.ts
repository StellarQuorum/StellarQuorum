import { Account, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { jest } from '@jest/globals';
import { QuorumClient, TESTNET } from '../src/client';
import type { QuorumClientConfig } from '../src/types';

const CONTRACT = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const ADMIN = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const getAccount = jest.spyOn(rpc.Server.prototype, 'getAccount');
const prepareTransaction = jest.spyOn(rpc.Server.prototype, 'prepareTransaction');

describe('buildUpdateConfig (#605)', () => {
  const client = new QuorumClient({ ...TESTNET, governanceContractId: CONTRACT } as QuorumClientConfig);

  beforeEach(() => {
    getAccount.mockResolvedValue(new Account(ADMIN, '123'));
    prepareTransaction.mockImplementation(async (transaction) => transaction as never);
  });

  afterEach(() => {
    getAccount.mockReset();
    prepareTransaction.mockReset();
  });

  it('rejects when no config value is provided', async () => {
    await expect(client.buildUpdateConfig(ADMIN, {})).rejects.toThrow(
      'buildUpdateConfig requires at least one of quorumBps, votingPeriod, or timelockPeriod',
    );
    expect(getAccount).not.toHaveBeenCalled();
  });

  it('builds signable XDR and uses caller as default source', async () => {
    const xdrOut = await client.buildUpdateConfig(ADMIN, { quorumBps: 500 });
    expect(xdrOut).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(getAccount).toHaveBeenCalledWith(ADMIN);
    expect(prepareTransaction).toHaveBeenCalledTimes(1);
  });

  it('uses the provided source account when supplied', async () => {
    await client.buildUpdateConfig(ADMIN, { quorumBps: 500 }, SOURCE);
    expect(getAccount).toHaveBeenCalledWith(SOURCE);
  });

  type ConfigInput = { quorumBps?: number; votingPeriod?: number; timelockPeriod?: number };
  const cases: Array<{
    name: string;
    input: ConfigInput;
    expected: [number | 'void', number | 'void', number | 'void'];
  }> = [
    { name: 'quorumBps only', input: { quorumBps: 500 }, expected: [500, 'void', 'void'] },
    { name: 'votingPeriod only', input: { votingPeriod: 17280 }, expected: ['void', 17280, 'void'] },
    { name: 'timelockPeriod only', input: { timelockPeriod: 8640 }, expected: ['void', 'void', 8640] },
    { name: 'quorumBps and votingPeriod', input: { quorumBps: 250, votingPeriod: 200 }, expected: [250, 200, 'void'] },
    { name: 'quorumBps and timelockPeriod', input: { quorumBps: 250, timelockPeriod: 10 }, expected: [250, 'void', 10] },
    { name: 'votingPeriod and timelockPeriod', input: { votingPeriod: 300, timelockPeriod: 20 }, expected: ['void', 300, 20] },
    { name: 'all values', input: { quorumBps: 1000, votingPeriod: 500, timelockPeriod: 50 }, expected: [1000, 500, 50] },
  ];

  it.each(cases)('encodes omitted values as scvVoid for $name', async ({ input, expected }) => {
    const buildSpy = jest
      .spyOn(client as unknown as { buildGovernanceTransaction: (...args: unknown[]) => Promise<string> }, 'buildGovernanceTransaction')
      .mockResolvedValue('AAAA-XDR');

    await client.buildUpdateConfig(ADMIN, input);

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const [source, method, callerArg, quorumArg, votingArg, timelockArg] = buildSpy.mock.calls[0] as [string, string, unknown, unknown, unknown, unknown];
    expect(source).toBe(ADMIN);
    expect(method).toBe('update_config');
    expect(String(scValToNative(callerArg as never))).toBe(ADMIN);
    buildSpy.mockRestore();

    const actual = [quorumArg, votingArg, timelockArg].map((arg, i) => {
      const native = scValToNative(arg as never);
      if (expected[i] === 'void') {
        expect(native).toBeNull();
        expect((arg as { toXDR: (format: string) => string }).toXDR('base64')).toBe(xdr.ScVal.scvVoid().toXDR('base64'));
        return 'void';
      }
      expect(typeof native).toBe('number');
      return Number(native);
    });
    expect(actual).toEqual(expected);
  });
});
