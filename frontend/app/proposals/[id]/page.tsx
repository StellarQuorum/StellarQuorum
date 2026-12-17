import Link from "next/link";
import { ArrowLeft, Clock, User, ExternalLink } from "lucide-react";
import { getProposalById } from "@/lib/proposals";
import LiveVoteResults from "@/components/LiveVoteResults";
import StatusBadge from "@/components/StatusBadge";
import VoteButtons from "@/components/VoteButtons";
import VotingPowerPreview from "@/components/VotingPowerPreview";
import AddToCalendar from "@/components/AddToCalendar";
import PrintButton from "@/components/PrintButton";
import ShareButtons from "@/components/ShareButtons";
import CopyAddressButton from "@/components/CopyAddressButton";
import ProposalLifecycleActions from "@/components/ProposalLifecycleActions";
import MarkdownPreview from "@/components/MarkdownPreview";
import { getEnv } from "@/lib/env";
import { formatDate, t } from "@/lib/i18n";

function isAllowedMetadataUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "https:" || parsed.protocol === "ipfs:";
  } catch {
    return false;
  }
}

export default async function ProposalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const proposal = await getProposalById(id);

  if (!proposal) {
    return (
      <div className="max-w-3xl mx-auto px-6 py-24 text-center">
        <h1 className="text-2xl font-bold text-white mb-4">{t("proposals.notFound")}</h1>
        <Link href="/proposals" className="text-blue-400 hover:text-blue-300">← {t("proposals.back")}</Link>
      </div>
    );
  }

  const explorerNetwork = getEnv().networkPassphrase.startsWith("Public ") ? "public" : "testnet";
  const shortenAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
  const stringifyArgs = (args: unknown[]) => JSON.stringify(args, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value, 2);


  return (
    <div className="max-w-3xl mx-auto px-6 py-12">
      <div className="flex items-center justify-between mb-8">
        <Link href="/proposals" className="flex items-center gap-1 text-sm text-slate-500 hover:text-slate-300 transition-colors">
          <ArrowLeft size={14} /> {t("proposals.back")}
        </Link>
        <PrintButton />
      </div>

      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <StatusBadge status={proposal.status} />
          <span className="text-xs px-2 py-0.5 rounded-full bg-[#162032] text-slate-400 border border-[#1e2d40]">{proposal.category}</span>
          <span className="text-xs text-slate-500 font-mono ml-auto">{proposal.id}</span>
        </div>
        <h1 className="text-3xl font-bold text-white mb-4">{proposal.title}</h1>
        <div className="flex items-center gap-6 text-sm text-slate-500 flex-wrap">
          <span className="flex items-center gap-1.5"><User size={13} /> {proposal.proposer}</span>
          {proposal.cosponsors && proposal.cosponsors.length > 0 && (
            <div aria-label="Co-sponsors" className="flex items-center gap-2 flex-wrap text-sm text-slate-500">
              <span>Co-sponsors:</span>
              {proposal.cosponsors.map(address => (
                <span key={address} className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-300">
                  <span title={address}>{shortenAddress(address)}</span>
                  <CopyAddressButton address={address} />
                </span>
              ))}
            </div>
          )}
          <span className="flex items-center gap-1.5"><Clock size={13} /> {t("proposals.votingDates", { start: formatDate(proposal.startTime), end: formatDate(proposal.endTime) })}</span>
          <AddToCalendar proposal={proposal} />
        </div>
        <div className="mt-4">
          <ShareButtons
            id={proposal.id}
            title={proposal.title}
            url={`${getEnv().siteUrl}/proposals/${encodeURIComponent(proposal.id)}`}
          />
        </div>
      </div>

      {proposal.veto && (
        <section aria-label="Veto details" role="note" className="p-5 rounded-xl bg-rose-950/30 border border-rose-800/60 mb-6">
          <h2 className="font-semibold text-rose-200 mb-2">Proposal vetoed</h2>
          <p className="text-sm text-slate-300 whitespace-pre-line">{proposal.veto.reason}</p>
          <p className="mt-3 text-xs text-slate-400">
            Guardian: <span className="font-mono text-slate-300 break-all">{proposal.veto.guardian}</span>
          </p>
        </section>
      )}

      <ProposalLifecycleActions proposalId={proposal.id} />

      {/* Description */}
      <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] mb-6">
        <h2 className="font-semibold text-white mb-3">{t("common.description")}</h2>
        <MarkdownPreview content={proposal.description} />
      </div>

      {/* Metadata URI */}
      {proposal.metadataUri && (
        <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] mb-6">
          <h2 className="font-semibold text-white mb-3">{t("proposals.fullDocument")}</h2>
          {isAllowedMetadataUri(proposal.metadataUri) ? (
            <a
              href={proposal.metadataUri}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-sm text-blue-400 hover:text-blue-300 underline underline-offset-2"
            >
              {proposal.metadataUri}
              <ExternalLink size={14} />
            </a>
          ) : (
            <p className="text-sm text-slate-400">{proposal.metadataUri}</p>
          )}
        </div>
      )}

      {/* Actions */}
      {proposal.actions.length > 0 && (
        <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] mb-6">
          <h2 className="font-semibold text-white mb-3">{t("proposals.actions")}</h2>
          <div className="flex flex-col gap-3">
            {proposal.actions.map((action, i) => (
              <div key={i} className="p-3 rounded-lg bg-[#080c10] border border-[#1a2535] text-sm">
                <div className="text-slate-200 font-medium mb-1">{action.description}</div>
                <div className="flex flex-wrap items-center gap-x-2 font-mono text-xs text-slate-500">
                  <a href={`https://stellar.expert/explorer/${explorerNetwork}/contract/${encodeURIComponent(action.contractAddress)}`} target="_blank" rel="noreferrer" className="text-blue-300 hover:text-blue-200 underline underline-offset-2">
                    {action.contractAddress}
                  </a>
                  <span>→ {action.functionName}()</span>
                  {action.allowed === false && <span className="rounded bg-rose-950 px-2 py-0.5 text-rose-300">Target no longer allowlisted</span>}
                </div>
                {action.args && action.args.length > 0 && (
                  <pre className="mt-2 overflow-x-auto rounded bg-[#0d1520] p-2 text-xs text-slate-300">{stringifyArgs(action.args)}</pre>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <LiveVoteResults initial={proposal}>
        {proposal.conviction && <section className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] mb-6" aria-label="Decayed conviction">
          <h2 className="font-semibold text-white mb-3">Decayed conviction</h2>
          <div className="grid grid-cols-2 gap-4 text-center text-sm">
            <div><div className="text-emerald-400 font-bold">{proposal.conviction.forConviction.toString()}</div><div className="text-slate-500">For conviction</div></div>
            <div><div className="text-red-400 font-bold">{proposal.conviction.againstConviction.toString()}</div><div className="text-slate-500">Against conviction</div></div>
          </div>
          <p className="mt-3 text-xs text-slate-500">Updated at ledger #{proposal.conviction.updatedLedger}</p>
        </section>}
        {/* Vote CTA */}
        {proposal.status === "active" && (
          <div className="p-5 rounded-xl bg-[#0d1520] border border-blue-800/40 mb-6 print:hidden">
            <h2 className="font-semibold text-white mb-3">{t("proposals.castVote")}</h2>
            {/* Above the buttons on purpose: a vote is weighted by the balance at
                the proposal's snapshot ledger, which is not necessarily the
                balance the wallet shows now. */}
            <VotingPowerPreview snapshotLedger={proposal.snapshotLedger} />
            <VoteButtons proposalId={proposal.id} />
          </div>
        )}
      </LiveVoteResults>
    </div>
  );
}
