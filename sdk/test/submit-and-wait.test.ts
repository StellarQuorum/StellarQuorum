import { Account, Keypair, Networks, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { jest } from '@jest/globals';
import { QuorumClient, TESTNET } from '../src/client';
import { RpcTimeoutError, TransactionFailedError, TransactionRetryLaterError } from '../src/errors';
import type { QuorumClientConfig } from '../src/types';

const GOVERNANCE = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const sendTransaction = jest.spyOn(rpc.Server.prototype, 'sendTransaction');
const getTransaction = jest.spyOn(rpc.Server.prototype, 'getTransaction');

const signer = Keypair.random();
const signedXdr = new TransactionBuilder(new Account(signer.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
  .setTimeout(30)
  .build()
  .toXDR();

const client = new QuorumClient({
  ...TESTNET,
  governanceContractId: GOVERNANCE,
  retryBaseDelayMs: 1,
  pollIntervalMs: 1,
  confirmationTimeoutMs: 200,
  submitRetryAttempts: 2,
} as QuorumClientConfig);

const sent = (status: string) => ({ status, hash: 'abc', latestLedger: 1, latestLedgerCloseTime: 0 }) as never;
const success = { status: rpc.Api.GetTransactionStatus.SUCCESS, txHash: 'abc' } as never;

afterEach(() => { sendTransaction.mockReset(); getTransaction.mockReset(); });

describe('submitAndWait sendTransaction statuses (#599)', () => {
  it('PENDING: polls until the transaction succeeds', async () => {
    sendTransaction.mockResolvedValue(sent('PENDING'));
    getTransaction.mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND } as never).mockResolvedValue(success);
    await expect(client.submitAndWait(signedXdr)).resolves.toBe(success);
    expect(sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('DUPLICATE: the transaction was already accepted, so it keeps polling', async () => {
    sendTransaction.mockResolvedValue(sent('DUPLICATE'));
    getTransaction.mockResolvedValue(success);
    await expect(client.submitAndWait(signedXdr)).resolves.toBe(success);
    expect(sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('TRY_AGAIN_LATER then PENDING: resubmits and confirms', async () => {
    sendTransaction.mockResolvedValueOnce(sent('TRY_AGAIN_LATER')).mockResolvedValue(sent('PENDING'));
    getTransaction.mockResolvedValue(success);
    await expect(client.submitAndWait(signedXdr)).resolves.toBe(success);
    expect(sendTransaction).toHaveBeenCalledTimes(2);
  });

  it('TRY_AGAIN_LATER every time: throws a typed error without waiting out the confirmation timeout', async () => {
    sendTransaction.mockResolvedValue(sent('TRY_AGAIN_LATER'));
    const started = Date.now();
    const error = await client.submitAndWait(signedXdr).catch(e => e);
    expect(error).toBeInstanceOf(TransactionRetryLaterError);
    expect(error).not.toBeInstanceOf(RpcTimeoutError);
    expect(error.attempts).toBe(3);
    expect(sendTransaction).toHaveBeenCalledTimes(3);
    expect(getTransaction).not.toHaveBeenCalled();
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('ERROR: throws TransactionFailedError straight away', async () => {
    sendTransaction.mockResolvedValue(sent('ERROR'));
    await expect(client.submitAndWait(signedXdr)).rejects.toBeInstanceOf(TransactionFailedError);
    expect(getTransaction).not.toHaveBeenCalled();
  });
});
