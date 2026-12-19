import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { Address, nativeToScVal, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { QuorumClient, TESTNET } from '../src/client.js';
import { EVENT_TOPICS, decodeEvent } from '../src/events.js';

const GOV_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const TOKEN_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4';
const ALICE = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

function decodeInvoke(xdrStr: string) {
  const tx = TransactionBuilder.fromXDR(xdrStr, TESTNET.networkPassphrase);
  const op = tx.operations[0] as { func: xdr.HostFunction };
  const invoke = op.func.invokeContract();
  return {
    functionName: invoke.functionName().toString(),
    args: invoke.args(),
  };
}

describe('Event decoder parity and new fields (#601)', () => {
  it('covers every Symbol::new event topic emitted by governance and token contracts', () => {
    const sources = [
      readFileSync(join(process.cwd(), '../contracts/governance/src/lib.rs'), 'utf8'),
      readFileSync(join(process.cwd(), '../contracts/token/src/lib.rs'), 'utf8'),
    ];
    const topicRegex = /Symbol::new\([^,]+,\s*"([a-z0-9_]+)"\)/g;
    const found = new Set<string>();
    for (const src of sources) {
      for (const match of src.matchAll(topicRegex)) {
        found.add(match[1]);
      }
    }
    expect(found.size).toBeGreaterThan(0);
    for (const topic of found) {
      expect(EVENT_TOPICS).toContain(topic);
    }
  });

  it('decodes config_updated events', () => {
    const decoded = decodeEvent({
      topic: [nativeToScVal('config_updated', { type: 'symbol' })],
      value: nativeToScVal({
        old_quorum_bps: 1000,
        new_quorum_bps: 1500,
        old_voting_period: 100,
        new_voting_period: 200,
        old_timelock_period: 50,
        new_timelock_period: 75,
      }),
    });
    expect(decoded).toEqual({
      type: 'config_updated',
      oldQuorumBps: 1000,
      newQuorumBps: 1500,
      oldVotingPeriod: 100,
      newVotingPeriod: 200,
      oldTimelockPeriod: 50,
      newTimelockPeriod: 75,
    });
  });

  it('decodes previousSupport on vote_cast and metadataUri on proposal_created', () => {
    const voteChanged = decodeEvent({
      topic: [nativeToScVal('vote_cast', { type: 'symbol' })],
      value: nativeToScVal({
        proposal_id: 1n,
        voter: ALICE,
        support: 1,
        voting_power: 1200n,
        previous_support: 0,
      }),
    });
    expect(voteChanged).toMatchObject({
      type: 'vote_cast',
      previousSupport: 0,
    });

    const created = decodeEvent({
      topic: [nativeToScVal('proposal_created', { type: 'symbol' })],
      value: nativeToScVal({
        id: 7n,
        proposer: ALICE,
        title: 'Signal',
        start_ledger: 10,
        end_ledger: 110,
        quorum_required: 500n,
        metadata_uri: 'ipfs://QmExample',
      }),
    });
    expect(created).toMatchObject({
      type: 'proposal_created',
      metadataUri: 'ipfs://QmExample',
    });
  });
});

describe('QuorumClient builders and reads (#602, #603, #604)', () => {
  function makeClient() {
    const client = new QuorumClient({
      rpcUrl: TESTNET.rpcUrl,
      networkPassphrase: TESTNET.networkPassphrase,
      governanceContractId: GOV_ID,
      tokenContractId: TOKEN_ID,
      cache: { enabled: true, ttlMs: 60_000 },
    });
    vi.spyOn(
      (client as unknown as { server: { getAccount: () => Promise<unknown> } }).server,
      'getAccount',
    ).mockResolvedValue({
      accountId: () => ALICE,
      sequenceNumber: () => '1',
      incrementSequenceNumber: () => undefined,
    });
    return client;
  }

  it('builds create_signaling_proposal and set_proposal_action XDR (#602)', async () => {
    const client = makeClient();
    const sigXdr = await client.buildCreateSignalingProposal(
      ALICE,
      'Temp check',
      'Should we proceed?',
      'ipfs://QmMeta',
    );
    const sig = decodeInvoke(sigXdr);
    expect(sig.functionName).toBe('create_signaling_proposal');
    expect(sig.args).toHaveLength(4);

    const actXdr = await client.buildSetProposalAction(
      ALICE,
      5n,
      TOKEN_ID,
      'mint',
      [new Address(ALICE).toScVal(), nativeToScVal(100n, { type: 'i128' })],
    );
    const act = decodeInvoke(actXdr);
    expect(act.functionName).toBe('set_proposal_action');
    expect(act.args).toHaveLength(5);
  });

  it('reads getVoteWeight and getProposalSummaries with caching (#603)', async () => {
    const client = makeClient();
    const sim = vi
      .spyOn(client as unknown as { simulate: (...a: unknown[]) => Promise<unknown> }, 'simulate')
      .mockResolvedValueOnce(1200n)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([
        {
          id: 1n,
          proposer: ALICE,
          title: 'Summary 1',
          for_votes: 10n,
          against_votes: 2n,
          abstain_votes: 1n,
          snapshot_ledger: 100,
          start_ledger: 101,
          end_ledger: 201,
          queue_ledger: 0,
          status: ['Active'],
          kind: ['Signaling'],
        },
      ])
      .mockResolvedValueOnce([]);

    expect(await client.getVoteWeight(1n, ALICE)).toBe(1200n);
    // Second call hits cache
    expect(await client.getVoteWeight(1n, ALICE)).toBe(1200n);
    // Different proposal returns None -> null
    expect(await client.getVoteWeight(2n, ALICE)).toBeNull();

    const page = await client.getProposalSummaries({ offset: 0, limit: 10 });
    expect(page).toHaveLength(1);
    expect(page[0]).toMatchObject({ id: 1n, title: 'Summary 1', status: 'Active', kind: 'Signaling' });
    // Empty page
    expect(await client.getProposalSummaries({ offset: 10, limit: 10 })).toEqual([]);
    expect(sim).toHaveBeenCalledTimes(4);
  });

  it('builds increase_stake / extend_stake and caches totalVotingSupply (#604)', async () => {
    const client = makeClient();
    const inc = decodeInvoke(await client.buildIncreaseStake(ALICE, 500n));
    expect(inc.functionName).toBe('increase_stake');
    expect(inc.args).toHaveLength(2);

    const ext = decodeInvoke(await client.buildExtendStake(ALICE, 999_000));
    expect(ext.functionName).toBe('extend_stake');
    expect(ext.args).toHaveLength(2);

    const simToken = vi
      .spyOn(
        client as unknown as { simulateToken: (...a: unknown[]) => Promise<unknown> },
        'simulateToken',
      )
      .mockResolvedValueOnce(250_000n);

    expect(await client.totalVotingSupply()).toBe(250_000n);
    expect(await client.totalVotingSupply()).toBe(250_000n);
    expect(simToken).toHaveBeenCalledTimes(1);
  });
});
