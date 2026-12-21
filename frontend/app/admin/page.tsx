'use client';

import { useCallback, useEffect, useState } from 'react';
import type { GovernanceConfig, Proposal, QuorumClient } from '@quorum/sdk';
import { createQuorumClient, USE_FIXTURE } from '@/lib/config';
import { useWallet } from '@/components/WalletProvider';
import { getWalletAdapter } from '@/lib/wallets';
import { isValidStellarAddress } from '@/lib/validators';

export default function AdminPage() {
  const { address, activeWalletId, connect } = useWallet();
  const [client, setClient] = useState<QuorumClient | null>(null);
  const [config, setConfig] = useState<GovernanceConfig | null>(null);
  const [queued, setQueued] = useState<Proposal[]>([]);
  const [target, setTarget] = useState('');
  const [targets, setTargets] = useState<string[]>([]);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    if (USE_FIXTURE) { setError('Admin controls require a live deployment.'); setLoading(false); return; }
    try {
      const c = await createQuorumClient();
      const current = await c.getConfig({ bypassCache: true });
      const [ledger, proposals, events] = await Promise.all([c.getLatestLedger(), c.getAllProposals(), c.getTargetAllowlistEvents()]);
      const candidates = [...new Set(events.map(event => event.target))];
      const allowed = await Promise.all(candidates.map(async value => ({ value, allowed: await c.isTargetAllowed(value) })));
      setClient(c); setConfig(current);
      setQueued(proposals.filter(p => p.status === 'Queued' && ledger < p.queueLedger));
      setTargets(allowed.filter(item => item.allowed).map(item => item.value));
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh]);
  const admin = Boolean(address && config && address === config.admin);
  const guardian = Boolean(address && config && address === config.guardian);
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  async function submit(label: string, build: (c: QuorumClient, signer: string) => Promise<string>) {
    if (!address || !activeWalletId || !client || !(admin || guardian)) return;
    if (!window.confirm(`Confirm ${label}? Your wallet will ask you to sign.`)) return;
    const wallet = getWalletAdapter(activeWalletId);
    if (!wallet) { setError('Connected wallet is unavailable.'); return; }
    setBusy(true); setError('');
    try { await client.submitAndWait(await wallet.signTransaction(await build(client, address))); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  return <main className="max-w-4xl mx-auto px-6 py-12 text-slate-200">
    <h1 className="text-3xl font-bold text-white mb-4">Admin &amp; guardian console</h1>
    {!address && <button className="rounded bg-blue-700 px-4 py-2" onClick={() => void connect()}>Connect wallet</button>}
    {loading && <p>Loading governance state…</p>}
    {error && <p role="alert" className="my-4 text-red-300">{error}</p>}
    {config && <>
      <section className="rounded-xl border border-slate-700 p-5 my-5 break-all"><h2 className="font-semibold mb-3">Current state</h2><p>Admin: {config.admin}</p><p>Guardian: {config.guardian}</p><p>Contract: {config.paused ? 'Paused' : 'Active'}</p>{address && !admin && !guardian && <p className="text-slate-400">This wallet has read-only access.</p>}</section>
      {(admin || guardian) && <section className="rounded-xl border border-slate-700 p-5 my-5"><h2 className="font-semibold mb-3">Emergency pause</h2>{!config.paused && <button disabled={busy} className="rounded bg-amber-700 px-4 py-2 disabled:opacity-50" onClick={() => void submit('pause the contract', (c, signer) => c.buildPause(signer))}>Pause contract</button>}{config.paused && admin && <button disabled={busy} className="rounded bg-blue-700 px-4 py-2 disabled:opacity-50" onClick={() => void submit('unpause the contract', (c, signer) => c.buildUnpause(signer))}>Unpause contract</button>}</section>}
      {guardian && <section className="rounded-xl border border-slate-700 p-5 my-5"><h2 className="font-semibold mb-3">Veto queued proposals</h2>{queued.length === 0 && <p>No proposals are inside their veto window.</p>}{queued.map(proposal => { const key = String(proposal.id); const count = bytes(reason[key] ?? ''); return <div key={key} className="border-t border-slate-700 py-4"><p>#{key}: {proposal.title}</p><label htmlFor={`reason-${key}`} className="block mt-2">Reason</label><textarea id={`reason-${key}`} className="w-full rounded bg-slate-900 border border-slate-700 p-2" value={reason[key] ?? ''} onChange={event => setReason(previous => ({ ...previous, [key]: event.target.value }))} /><p className="text-sm mb-2">{count} / 1,000 bytes</p><button disabled={busy || count < 1 || count > 1000} className="rounded bg-rose-700 px-4 py-2 disabled:opacity-50" onClick={() => void submit(`veto proposal #${key}`, (c, signer) => c.buildVeto(signer, proposal.id, reason[key]))}>Review and sign veto</button></div>; })}</section>}
      {admin && <section className="rounded-xl border border-slate-700 p-5 my-5"><h2 className="font-semibold mb-2">Target allowlist</h2><p className="text-sm text-slate-400 mb-3">Showing allowed targets found in recent RPC events. Older entries may not appear.</p><ul>{targets.map(value => <li key={value} className="my-2 break-all">{value} <button disabled={busy} className="rounded bg-rose-800 px-3 py-1 disabled:opacity-50" onClick={() => void submit(`remove ${value} from the allowlist`, (c, signer) => c.buildDisallowTarget(signer, value))}>Remove</button></li>)}</ul><label htmlFor="allow-target" className="block mt-3">Target contract address</label><input id="allow-target" className="w-full rounded bg-slate-900 border border-slate-700 p-2 mb-2" value={target} onChange={event => setTarget(event.target.value.trim())} />{target && !isValidStellarAddress(target) && <p className="text-red-300">Enter a valid Stellar contract address.</p>}<button disabled={busy || !isValidStellarAddress(target)} className="rounded bg-blue-700 px-4 py-2 disabled:opacity-50" onClick={() => void submit(`allow target ${target}`, (c, signer) => c.buildAllowTarget(signer, target))}>Add target</button></section>}
    </>}
  </main>;
}
