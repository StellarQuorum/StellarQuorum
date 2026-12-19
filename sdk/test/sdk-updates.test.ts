import { jest } from '@jest/globals';
import {
  Account,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  QuorumClient,
  RestoreRequiredError,
  TokenContractError,
  TokenError,
} from '../src';
import type { QuorumClientConfig } from '../src';

const GOVERNANCE_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const TOKEN_ID = StrKey.encodeContract(Buffer.alloc(32, 8));
const CALLER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 9));
const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';

function makeClient(): QuorumClient {
  const config: QuorumClientConfig = {
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: NETWORK_PASSPHRASE,
    governanceContractId: GOVERNANCE_ID,
    tokenContractId: TOKEN_ID,
  };
  return new QuorumClient(config);
}

function makeRestorePreamble(): rpc.Api.SimulateTransactionRestoreResponse['restorePreamble'] {
  return {
    minResourceFee: '500',
    transactionData: new SorobanDataBuilder().setResourceFee(500),
  };
}

describe('SDK #605, #606, #607', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('#605 buildUpdateConfig()', () => {
    const combinations: Array<{
      name: string;
      updates: { quorumBps?: number; votingPeriod?: number; timelockPeriod?: number };
    }> = [
      { name: 'quorumBps only', updates: { quorumBps: 2500 } },
      { name: 'votingPeriod only', updates: { votingPeriod: 17280 } },
      { name: 'timelockPeriod only', updates: { timelockPeriod: 86400 } },
      { name: 'quorumBps + votingPeriod', updates: { quorumBps: 3000, votingPeriod: 20000 } },
      { name: 'quorumBps + timelockPeriod', updates: { quorumBps: 3000, timelockPeriod: 10000 } },
      { name: 'votingPeriod + timelockPeriod', updates: { votingPeriod: 20000, timelockPeriod: 10000 } },
      { name: 'all three fields', updates: { quorumBps: 4000, votingPeriod: 25000, timelockPeriod: 12000 } },
    ];

    test('rejects locally when no fields are provided', async () => {
      const client = makeClient();
      const getAccount = jest.spyOn(rpc.Server.prototype, 'getAccount');
      await expect(client.buildUpdateConfig(CALLER, {})).rejects.toThrow(
        /at least one of quorumBps, votingPeriod, or timelockPeriod/,
      );
      expect(getAccount).not.toHaveBeenCalled();
    });

    for (const { name, updates } of combinations) {
      test(`encodes ${name} with scvU32 / scvVoid`, async () => {
        const client = makeClient();
        jest
          .spyOn(rpc.Server.prototype, 'getAccount')
          .mockResolvedValue(new Account(CALLER, '1'));
        jest
          .spyOn(rpc.Server.prototype, 'prepareTransaction')
          .mockImplementation(async (tx) => tx as never);

        const txXdr = await client.buildUpdateConfig(CALLER, updates);
        const parsed = TransactionBuilder.fromXDR(txXdr, NETWORK_PASSPHRASE);
        const op = parsed.operations[0] as {
          type: string;
          func: {
            value: {
              functionName: string | Buffer;
              args: Array<{ switch: unknown; value?: unknown }>;
            };
          };
        };
        expect(op.type).toBe('invokeHostFunction');
        const invoke = op.func.value;
        expect(invoke.functionName.toString()).toBe('update_config');
        const args = invoke.args;
        expect(args).toHaveLength(4);

        const assertOptU32 = (
          scVal: xdr.ScVal,
          expected: number | undefined,
        ): void => {
          if (expected === undefined) {
            expect(scValToNative(scVal)).toBeNull();
          } else {
            expect(scValToNative(scVal)).toBe(expected);
          }
        };

        assertOptU32(args[1] as unknown as xdr.ScVal, updates.quorumBps);
        assertOptU32(args[2] as unknown as xdr.ScVal, updates.votingPeriod);
        assertOptU32(args[3] as unknown as xdr.ScVal, updates.timelockPeriod);
      });
    }
  });

  describe('#606 TokenContractError mapping', () => {
    test('maps simulated LockNotExpired from buildUnstake to TokenContractError', async () => {
      const client = makeClient();
      jest
        .spyOn(rpc.Server.prototype, 'getAccount')
        .mockResolvedValue(new Account(CALLER, '1'));
      jest.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
        id: '1',
        latestLedger: 100,
        error: 'HostError: Error(Contract, #13)',
      } as rpc.Api.SimulateTransactionErrorResponse);

      let caught: unknown;
      try {
        await client.buildUnstake(CALLER);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TokenContractError);
      expect((caught as TokenContractError).code).toBe(TokenError.LockNotExpired);
    });

    test('maps simulated token read error to TokenContractError', async () => {
      const client = makeClient();
      jest.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
        id: '1',
        latestLedger: 100,
        error: 'HostError: Error(Contract, #14)',
      } as rpc.Api.SimulateTransactionErrorResponse);

      let caught: unknown;
      try {
        await client.getBalance(CALLER);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TokenContractError);
      expect((caught as TokenContractError).code).toBe(TokenError.NotInitialized);
    });
  });

  describe('#607 archived-entry detection and buildRestore()', () => {
    test('throws RestoreRequiredError on a read that needs restoration', async () => {
      const client = makeClient();
      const preamble = makeRestorePreamble();
      jest.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
        id: '1',
        latestLedger: 100,
        events: [],
        minResourceFee: '100',
        transactionData: new SorobanDataBuilder(),
        restorePreamble: preamble,
      } as unknown as rpc.Api.SimulateTransactionRestoreResponse);

      let caught: unknown;
      try {
        await client.getVote(1n, CALLER);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RestoreRequiredError);
      expect((caught as RestoreRequiredError).restorePreamble).toBe(preamble);
    });

    test('throws RestoreRequiredError on a write that needs restoration and builds RestoreFootprint XDR', async () => {
      const client = makeClient();
      const preamble = makeRestorePreamble();
      jest
        .spyOn(rpc.Server.prototype, 'getAccount')
        .mockResolvedValue(new Account(CALLER, '5'));
      jest.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
        id: '1',
        latestLedger: 100,
        events: [],
        minResourceFee: '100',
        transactionData: new SorobanDataBuilder(),
        restorePreamble: preamble,
      } as unknown as rpc.Api.SimulateTransactionRestoreResponse);

      let caught: unknown;
      try {
        await client.buildUnstake(CALLER);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RestoreRequiredError);
      const err = caught as RestoreRequiredError;
      expect(err.restorePreamble).toBe(preamble);

      const restoreXdr = await client.buildRestore(CALLER, err.restorePreamble);
      const parsed = TransactionBuilder.fromXDR(restoreXdr, NETWORK_PASSPHRASE);
      expect(parsed.operations).toHaveLength(1);
      expect(parsed.operations[0].type).toBe('restoreFootprint');
    });
  });

  describe('#608 ReadOptions caching for read methods', () => {
    function makeCachedClient(): QuorumClient {
      return new QuorumClient({
        rpcUrl: 'https://soroban-testnet.stellar.org',
        networkPassphrase: NETWORK_PASSPHRASE,
        governanceContractId: GOVERNANCE_ID,
        tokenContractId: TOKEN_ID,
        cache: { enabled: true, ttlMs: 10_000 },
      });
    }

    function simOk(retval: xdr.ScVal): rpc.Api.SimulateTransactionSuccessResponse {
      return {
        id: '1',
        latestLedger: 100,
        events: [],
        minResourceFee: '100',
        transactionData: new SorobanDataBuilder(),
        result: { auth: [], retval },
      } as unknown as rpc.Api.SimulateTransactionSuccessResponse;
    }

    const cases: Array<{
      name: string;
      retval: () => xdr.ScVal;
      invoke: (client: QuorumClient, bypass?: boolean) => Promise<unknown>;
    }> = [
      {
        name: 'getDelegate',
        retval: () => xdr.ScVal.scvString(CALLER),
        invoke: (c, bypass) => c.getDelegate(CALLER, bypass ? { bypassCache: true } : undefined),
      },
      {
        name: 'getPastVotes',
        retval: () => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 42n })),
        invoke: (c, bypass) => c.getPastVotes(CALLER, 100, bypass ? { bypassCache: true } : undefined),
      },
      {
        name: 'previewStakeBoost',
        retval: () => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 150n })),
        invoke: (c, bypass) => c.previewStakeBoost(100n, 1000, bypass ? { bypassCache: true } : undefined),
      },
      {
        name: 'getProposalPhase',
        retval: () => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Active')]),
        invoke: (c, bypass) => c.getProposalPhase(1n, bypass ? { bypassCache: true } : undefined),
      },
      {
        name: 'getQuorumProgress',
        retval: () => xdr.ScVal.scvU32(5000),
        invoke: (c, bypass) => c.getQuorumProgress(1n, bypass ? { bypassCache: true } : undefined),
      },
      {
        name: 'hasReachedQuorum',
        retval: () => xdr.ScVal.scvBool(true),
        invoke: (c, bypass) => c.hasReachedQuorum(1n, bypass ? { bypassCache: true } : undefined),
      },
      {
        name: 'getGovernanceStats',
        retval: () =>
          xdr.ScVal.scvMap([
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('total_proposals'), val: xdr.ScVal.scvU32(3) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('active_proposals'), val: xdr.ScVal.scvU32(1) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('queued_proposals'), val: xdr.ScVal.scvU32(0) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('executed_proposals'), val: xdr.ScVal.scvU32(2) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('failed_proposals'), val: xdr.ScVal.scvU32(0) }),
          ]),
        invoke: (c, bypass) => c.getGovernanceStats(bypass ? { bypassCache: true } : undefined),
      },
    ];

    for (const { name, retval, invoke } of cases) {
      test(`${name} caches within TTL and bypassCache forces a fresh RPC call`, async () => {
        const client = makeCachedClient();
        const sim = jest
          .spyOn(rpc.Server.prototype, 'simulateTransaction')
          .mockResolvedValue(simOk(retval()));

        const first = await invoke(client, false);
        const second = await invoke(client, false);
        expect(second).toEqual(first);
        expect(sim).toHaveBeenCalledTimes(1);

        await invoke(client, true);
        expect(sim).toHaveBeenCalledTimes(2);
      });
    }
  });
});
