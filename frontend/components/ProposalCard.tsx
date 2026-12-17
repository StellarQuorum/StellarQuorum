import Link from "next/link";
import type { Proposal } from "@/lib/types";
import QuorumProgress from "./QuorumProgress";
import StatusBadge from "./StatusBadge";
import ProposalKindBadge from "./ProposalKindBadge";
import VoteBar from "./VoteBar";
import { describeDeadline, formatAbsolute } from "@/lib/time";

export default function ProposalCard({ proposal }: { proposal: Proposal }) {
  const deadline = describeDeadline(proposal);
  const total = proposal.forVotes + proposal.againstVotes + proposal.abstainVotes;

  return (
    <Link href={`/proposals/${proposal.id}`}>
      <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] hover:border-blue-700/70 focus-visible:border-blue-700/70 hover:shadow-lg focus-visible:shadow-lg hover:shadow-blue-900/20 focus-visible:shadow-blue-900/20 transition-all group cursor-pointer">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-2 flex-wrap">
            <StatusBadge status={proposal.status} />
            <ProposalKindBadge kind={proposal.kind} />
            <span className="text-xs px-2 py-0.5 rounded-full bg-[#162032] text-slate-400 border border-[#1e2d40]">
              {proposal.category}
            </span>
          </div>
          <span className="text-xs text-slate-500 shrink-0">{proposal.id}</span>
        </div>

        <h3 className="font-semibold text-slate-100 group-hover:text-blue-300 group-focus-visible:text-blue-300 transition-colors mb-2 leading-snug">
          {proposal.title}
        </h3>

        <p className="text-xs text-slate-500 mb-4">
          Proposed by <span title={proposal.proposer}>{proposal.proposer}</span> &middot;{" "}
          <time dateTime={deadline.iso} title={formatAbsolute(deadline.iso)} suppressHydrationWarning>
            {deadline.label}
          </time>
        </p>

        <VoteBar
          forVotes={proposal.forVotes}
          againstVotes={proposal.againstVotes}
          abstainVotes={proposal.abstainVotes}
          compact
        />

        {total > 0 && (
          <div className="flex gap-4 mt-2 text-xs text-slate-500">
            <span className="text-emerald-400">{(proposal.forVotes / 1000).toFixed(0)}K For</span>
            <span className="text-red-400">{(proposal.againstVotes / 1000).toFixed(0)}K Against</span>
          </div>
        )}

        {/* Whether this proposal can still fail for want of turnout, before a
            reader has opened it. Also on the detail page, at full size. */}
        <QuorumProgress
          forVotes={proposal.forVotes}
          againstVotes={proposal.againstVotes}
          abstainVotes={proposal.abstainVotes}
          quorumRequired={proposal.quorumRequired}
          compact
        />
      </div>
    </Link>
  );
}
