'use client';

import { useState } from 'react';
import { X } from 'lucide-react';

export default function GovernancePausedBanner() {
  const [isDismissed, setIsDismissed] = useState(false);

  if (isDismissed) return null;

  return (
    <div className="bg-amber-950/40 border-t border-b border-amber-800/60 px-6 py-3 flex items-center justify-between">
      <div className="text-sm text-amber-200">
        <span className="font-semibold">Governance is currently paused.</span> Creating, voting on, and executing proposals are disabled.
      </div>
      <button
        onClick={() => setIsDismissed(true)}
        className="shrink-0 ml-4 p-1 text-amber-300 hover:text-amber-200 transition-colors"
        aria-label="Dismiss banner"
      >
        <X size={18} />
      </button>
    </div>
  );
}
