import { Account, Transaction, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { jest } from '@jest/globals';
import { QuorumClient, TESTNET } from '../src/client';
import type { QuorumClientConfig } from '../src/types';

const GOVERNANCE = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const VOTER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const PAYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const getAccount = jest.spyOn(rpc.Server.prototype, 'getAccount');
const prepareTransaction = jest.spyOn(rpc.Server.prototype, 'prepareTransaction');

function client(extra: Partial<QuorumClientConfig> = {}): QuorumClient {
  return new QuorumClient({ ...TESTNET, governanceContractId: GOVERNANCE, tokenContractId: GOVERNANCE, ...extra } as QuorumClientConfig);
}

function decode(xdr: string) {
  const tx = TransactionBuilder.fromXDR(xdr, TESTNET.networkPassphrase!) as Transaction;
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  return { fee: tx.fee, source: tx.source, validFor: maxTime - Math.floor(Date.now() / 1000) };
}

describe('build* inclusion fee and validity window (#600)', () => {
  beforeEach(() => {
    getAccount.mockImplementation(async (id: string) => new Account(id, '1'));
    prepareTransaction.mockImplementation(async transaction => transaction as never);
  });
  afterEach(() => { getAccount.mockReset(); prepareTransaction.mockReset(); });

  it('keeps the defaults: 100 stroops and 30 seconds', async () => {
    const tx = decode(await client().buildVote(VOTER, 1n, 1));
    expect(tx.fee).toBe('100');
    expect(tx.validFor).toBeGreaterThan(25);
    expect(tx.validFor).toBeLessThanOrEqual(30);
  });

  it('uses the client config for every builder', async () => {
    const c = client({ inclusionFee: 5000, timeoutSeconds: 300 });
    for (const xdr of [await c.buildVote(VOTER, 1n, 1), await c.buildTransfer(VOTER, PAYER, 1n), await c.buildFinalize(VOTER, 1n)]) {
      const tx = decode(xdr);
      expect(tx.fee).toBe('5000');
      expect(tx.validFor).toBeGreaterThan(295);
      expect(tx.validFor).toBeLessThanOrEqual(300);
    }
  });

  it('lets one call override the config, with or without a fee payer', async () => {
    const c = client({ inclusionFee: 5000, timeoutSeconds: 300 });
    const withPayer = decode(await c.buildVote(VOTER, 1n, 1, { source: PAYER, inclusionFee: '20000', timeoutSeconds: 600 }));
    expect(withPayer).toMatchObject({ fee: '20000', source: PAYER });
    expect(withPayer.validFor).toBeGreaterThan(595);

    const defaultPayer = decode(await c.buildStake(VOTER, 10n, 100, { inclusionFee: 700 }));
    expect(defaultPayer).toMatchObject({ fee: '700', source: VOTER });
    expect(defaultPayer.validFor).toBeGreaterThan(295);

    const required = decode(await c.buildExecute(VOTER, 1n, { timeoutSeconds: 120 }));
    expect(required).toMatchObject({ fee: '5000', source: VOTER });
    expect(required.validFor).toBeLessThanOrEqual(120);
  });

  it('a plain string source still works', async () => {
    expect(decode(await client().buildVote(VOTER, 1n, 1, PAYER)).source).toBe(PAYER);
  });

  it('rejects a fee or timeout that is not a positive whole number', async () => {
    await expect(client({ inclusionFee: 0 }).buildVote(VOTER, 1n, 1)).rejects.toThrow(/inclusionFee/);
    await expect(client().buildVote(VOTER, 1n, 1, { inclusionFee: '1.5' })).rejects.toThrow(/inclusionFee/);
    await expect(client().buildVote(VOTER, 1n, 1, { timeoutSeconds: -1 })).rejects.toThrow(/timeoutSeconds/);
  });
});
