import type { Deposit } from "@/lib/types";

const STATUS_COLORS: Record<string, string> = {
  held: "text-blue-400",
  refunded: "text-emerald-400",
  forfeited: "text-red-400",
};

const STATUS_LABELS: Record<string, string> = {
  held: "held",
  refunded: "refunded",
  forfeited: "forfeited",
};

export default function DepositStatus({ deposit }: { deposit: Deposit }) {
  const color = STATUS_COLORS[deposit.status] || "text-slate-400";
  const label = STATUS_LABELS[deposit.status] || deposit.status;

  return (
    <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535]">
      <h2 className="font-semibold text-white mb-3">Deposit</h2>
      <p className="text-sm text-slate-300">
        <span className="font-mono">{(deposit.amount / 1000000).toFixed(2)}</span> QUORUM{" "}
        <span className={`font-medium ${color}`}>{label}</span>
      </p>
    </div>
  );
}
