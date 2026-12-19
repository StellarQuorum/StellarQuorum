import { Address, rpc, xdr } from '@stellar/stellar-sdk';
import { jest } from '@jest/globals';
import { QuorumClient, TESTNET } from '../src/client';
import { structVal } from './xdr';
import type { QuorumClientConfig } from '../src/types';

const CONTRACT = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const USER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const OTHER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const latest = jest.spyOn(rpc.Server.prototype, 'getLatestLedger');
const getEvents = jest.spyOn(rpc.Server.prototype, 'getEvents');
const client = new QuorumClient({ ...TESTNET, governanceContractId: CONTRACT } as QuorumClientConfig);

afterEach(() => { latest.mockReset(); getEvents.mockReset(); });

it('reads and filters delegation changes for the connected delegator', async () => {
  latest.mockResolvedValue({ sequence: 200_000 } as never);
  getEvents.mockResolvedValue({ events: [
    {
      id: '200000-1-1', ledger: 200_000,
      topic: [xdr.ScVal.scvSymbol('delegated')],
      value: structVal({ delegator: new Address(USER).toScVal(), delegatee: new Address(OTHER).toScVal() }),
    },
    {
      id: '199999-1-1', ledger: 199_999,
      topic: [xdr.ScVal.scvSymbol('delegated')],
      value: structVal({ delegator: new Address(OTHER).toScVal(), delegatee: new Address(USER).toScVal() }),
    },
  ] } as never);
  await expect(client.getDelegationEvents(USER)).resolves.toEqual([
    { type: 'delegated', delegator: USER, delegatee: OTHER, ledger: 200_000 },
  ]);
  expect(getEvents.mock.calls[0][0]).toMatchObject({ startLedger: 79_040, endLedger: 200_000, limit: 1000 });
});

const TOKEN = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const tokenClient = new QuorumClient({ ...TESTNET, governanceContractId: CONTRACT, tokenContractId: TOKEN } as QuorumClientConfig);
const delegated = (id: string, ledger: number, txHash: string, delegatee = OTHER) => ({
  id, ledger, txHash,
  topic: [xdr.ScVal.scvSymbol('delegated')],
  value: structVal({ delegator: new Address(USER).toScVal(), delegatee: new Address(delegatee).toScVal() }),
});

it('includes direct token.delegate() calls and counts a facade call once (#596)', async () => {
  latest.mockResolvedValue({ sequence: 200_000 } as never);
  getEvents.mockResolvedValue({ cursor: 'c1', events: [
    delegated('199000-1-1', 199_000, 'facade'),
    delegated('199000-1-2', 199_000, 'facade'),
    delegated('199500-1-1', 199_500, 'direct', USER),
  ] } as never);
  const history = await tokenClient.getDelegationHistory(USER);
  expect(getEvents.mock.calls[0][0]).toMatchObject({ filters: [{ contractIds: [CONTRACT, TOKEN] }] });
  expect(history.events).toEqual([
    { type: 'delegated', delegator: USER, delegatee: USER, ledger: 199_500 },
    { type: 'delegated', delegator: USER, delegatee: OTHER, ledger: 199_000 },
  ]);
  expect(history).toMatchObject({ startLedger: 79_040, endLedger: 200_000 });
});

it('pages with the RPC cursor past 1,000 events (#596)', async () => {
  latest.mockResolvedValue({ sequence: 200_000 } as never);
  const page = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => delegated(`${from + i}-1-1`, 100_000 + from + i, `tx${from + i}`));
  getEvents
    .mockResolvedValueOnce({ cursor: 'c1', events: page(0, 1000) } as never)
    .mockResolvedValueOnce({ cursor: 'c2', events: page(1000, 1000) } as never)
    .mockResolvedValueOnce({ cursor: 'c3', events: page(2000, 5) } as never);
  const events = await tokenClient.getDelegationEvents(USER);
  expect(events).toHaveLength(2005);
  expect(getEvents).toHaveBeenCalledTimes(3);
  expect(getEvents.mock.calls[1][0]).toMatchObject({ cursor: 'c1', limit: 1000 });
  expect(getEvents.mock.calls[1][0]).not.toHaveProperty('startLedger');
  expect(getEvents.mock.calls[2][0]).toMatchObject({ cursor: 'c2' });
});
