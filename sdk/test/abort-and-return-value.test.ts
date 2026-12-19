import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rpc, xdr, nativeToScVal, Account, Keypair, Operation, TransactionBuilder, BASE_FEE } from '@stellar/stellar-sdk';
import { jest } from '@jest/globals';
import { QuorumClient, TESTNET, decodeReturnValue } from '../src/client';
import { decodeReturnValue as decodeFromIndex } from '../src/index';
import type { QuorumClientConfig, ProposalStatus } from '../src/types';
import { enumVariant, structVal } from './xdr';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const CONTRACT = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

const client = new QuorumClient({
  ...TESTNET,
  governanceContractId: CONTRACT,
  pollIntervalMs: 1,
} as QuorumClientConfig);

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'create-proposal-success.json'), 'utf8'),
) as { status: string; txHash: string; ledger: number; returnValueXdr: string };

/** The fixture as `getTransaction` returns it once parsed by the RPC client. */
function successResponse(returnValue: xdr.ScVal | undefined = xdr.ScVal.fromXDR(fixture.returnValueXdr, 'base64')) {
  return {
    status: rpc.Api.GetTransactionStatus.SUCCESS,
    txHash: fixture.txHash,
    ledger: fixture.ledger,
    returnValue,
  } as unknown as rpc.Api.GetSuccessfulTransactionResponse;
}

const notFound = () =>
  ({ status: rpc.Api.GetTransactionStatus.NOT_FOUND, txHash: fixture.txHash }) as unknown as rpc.Api.GetTransactionResponse;

/** Any well-formed transaction XDR: submitAndWait only parses it and hands it to the RPC. */
function signedXdr(): string {
  const source = Keypair.random();
  const tx = new TransactionBuilder(new Account(source.publicKey(), '1'), {
    fee: BASE_FEE,
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
    .setTimeout(30)
    .build();
  tx.sign(source);
  return tx.toXDR();
}

const sendTransaction = jest.spyOn(rpc.Server.prototype, 'sendTransaction');
const getTransaction = jest.spyOn(rpc.Server.prototype, 'getTransaction');
const simulate = jest.spyOn(rpc.Server.prototype, 'simulateTransaction');

beforeEach(() => {
  sendTransaction.mockResolvedValue({ status: 'PENDING', hash: fixture.txHash } as unknown as rpc.Api.SendTransactionResponse);
});

afterEach(() => {
  sendTransaction.mockReset();
  getTransaction.mockReset();
  simulate.mockReset();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('decodeReturnValue (issue #612)', () => {
  it('decodes the proposal id from a successful-transaction fixture', () => {
    expect(decodeReturnValue<bigint>(successResponse())).toBe(42n);
  });

  it('is exported from the package entry point', () => {
    expect(decodeFromIndex).toBe(decodeReturnValue);
  });

  it('decodes other return types the way simulation reads do', () => {
    expect(decodeReturnValue<boolean>(successResponse(nativeToScVal(true)))).toBe(true);
  });

  it('throws a clear error when the response has no return value', () => {
    expect(() => decodeReturnValue(successResponse(null as unknown as undefined) as never)).toThrow(/no return value/);
    expect(() => decodeReturnValue({} as never)).toThrow(/no return value/);
  });
});

describe('createProposalAndWait (issue #612)', () => {
  it('submits, waits for confirmation and returns the new id with the tx hash', async () => {
    getTransaction.mockResolvedValueOnce(notFound()).mockResolvedValueOnce(successResponse());

    await expect(client.createProposalAndWait(signedXdr())).resolves.toEqual({ id: 42n, txHash: fixture.txHash });
    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(getTransaction).toHaveBeenCalledTimes(2);
  });

  it('rejects when the confirmed transaction did not return a u64 id', async () => {
    getTransaction.mockResolvedValueOnce(successResponse(nativeToScVal('not an id')));

    await expect(client.createProposalAndWait(signedXdr())).rejects.toThrow(/u64 proposal id/);
  });
});

describe('AbortSignal support (issue #611)', () => {
  describe('submitAndWait', () => {
    it('aborting mid-wait rejects promptly with an AbortError and stops polling', async () => {
      getTransaction.mockResolvedValue(notFound());
      const controller = new AbortController();

      const started = Date.now();
      const attempt = client.submitAndWait(signedXdr(), { pollIntervalMs: 10_000, timeoutMs: 60_000, signal: controller.signal });
      await sleep(20);
      const callsAtAbort = getTransaction.mock.calls.length;
      controller.abort();

      await expect(attempt).rejects.toMatchObject({ name: 'AbortError' });
      expect(Date.now() - started).toBeLessThan(2_000);
      await sleep(30);
      expect(getTransaction).toHaveBeenCalledTimes(callsAtAbort);
    });

    it('rejects with the caller-supplied reason', async () => {
      getTransaction.mockResolvedValue(notFound());
      const controller = new AbortController();
      const reason = new Error('user navigated away');

      const attempt = client.submitAndWait(signedXdr(), { pollIntervalMs: 10_000, signal: controller.signal });
      await sleep(10);
      controller.abort(reason);

      await expect(attempt).rejects.toBe(reason);
    });

    it('an already-aborted signal rejects before anything is sent', async () => {
      await expect(client.submitAndWait(signedXdr(), { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
      expect(sendTransaction).not.toHaveBeenCalled();
      expect(getTransaction).not.toHaveBeenCalled();
    });

    it('a signal that never aborts does not change the result', async () => {
      getTransaction.mockResolvedValueOnce(notFound()).mockResolvedValueOnce(successResponse());

      await expect(
        client.submitAndWait(signedXdr(), { signal: new AbortController().signal }),
      ).resolves.toMatchObject({ txHash: fixture.txHash });
    });
  });

  describe('waitForProposalStatus', () => {
    const proposalAt = (status: ProposalStatus) =>
      ({
        result: { retval: structVal({ id: nativeToScVal(7n, { type: 'u64' }), status: enumVariant(status) }) },
      }) as unknown as rpc.Api.SimulateTransactionResponse;

    it('aborting mid-wait rejects promptly and makes no further RPC calls', async () => {
      simulate.mockImplementation(async () => proposalAt('Active'));
      const controller = new AbortController();

      const started = Date.now();
      const attempt = client.waitForProposalStatus(7n, 'Queued', { pollIntervalMs: 10_000, timeoutMs: 60_000, signal: controller.signal });
      await sleep(20);
      const callsAtAbort = simulate.mock.calls.length;
      expect(callsAtAbort).toBe(1);
      controller.abort();

      await expect(attempt).rejects.toMatchObject({ name: 'AbortError' });
      expect(Date.now() - started).toBeLessThan(2_000);
      await sleep(30);
      expect(simulate).toHaveBeenCalledTimes(callsAtAbort);
    });

    it('an abort that lands while a poll is in flight discards that poll', async () => {
      const controller = new AbortController();
      simulate.mockImplementation(async () => {
        controller.abort();
        return proposalAt('Queued');
      });

      await expect(
        client.waitForProposalStatus(7n, 'Queued', { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(simulate).toHaveBeenCalledTimes(1);
    });

    it('an already-aborted signal makes no RPC call at all', async () => {
      await expect(
        client.waitForProposalStatus(7n, 'Queued', { signal: AbortSignal.abort() }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(simulate).not.toHaveBeenCalled();
    });
  });
});
