import type { ProposalKind } from "@/lib/types";
import GlossaryTooltip from "./GlossaryTooltip";

const KIND_DEFINITIONS: Record<ProposalKind, string> = {
  Signaling: "A proposal to gauge community sentiment. No on-chain actions will be executed.",
  Executable: "A proposal that includes on-chain actions to be executed if passed.",
};

export default function ProposalKindBadge({ kind }: { kind: ProposalKind }) {
  const badgeColor = kind === "Executable" ? "bg-blue-900 text-blue-200" : "bg-slate-700 text-slate-200";

  return (
    <span className={`text-xs px-2 py-0.5 rounded-full border ${badgeColor} border-opacity-50`}>
      <GlossaryTooltip term={kind} definition={KIND_DEFINITIONS[kind]} />
    </span>
  );
}
