'use client';

import { Calendar } from "lucide-react";
import type { Proposal } from "@/lib/types";
import { t } from "@/lib/i18n";
import { getEnv } from "@/lib/env";

/**
 * "Add to calendar" button for proposal deadlines.
 *
 * Issue #289: generates an iCalendar (.ics) file with the voting end time
 * and, for passed/queued proposals, the timelock expiry. The .ics file is
 * downloaded client-side via a Blob URL — no server route needed, as the
 * proposal data is already available in the browser.
 *
 * The button is only rendered when a voting end time is present.
 */
export default function AddToCalendar({ proposal }: { proposal: Proposal }) {
  if (!proposal.endTime) {
    return null;
  }

  const handleDownload = () => {
    const icsContent = generateIcs(proposal);
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `proposal-${proposal.id}.ics`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  };

  return (
    <button
      onClick={handleDownload}
      aria-label={t("proposals.addToCalendar")}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#162032] hover:bg-[#1a2a40] text-slate-300 text-sm border border-[#1a2535] transition-colors"
    >
      <Calendar size={14} />
      <span className="hidden sm:inline">{t("proposals.addToCalendarShort")}</span>
    </button>
  );
}

/**
 * Generates an RFC 5545 iCalendar file for a proposal's deadlines.
 *
 * Issue #289: the voting end time and timelock expiry (if queued) are already
 * ISO 8601 strings in the Proposal data model, produced by the ledger-to-date
 * conversion in `toUiProposal()`. No additional conversion is needed here —
 * we only need to format them as iCalendar DTSTART/DTEND values.
 *
 * @param proposal The proposal to generate calendar events for.
 * @returns RFC 5545 compliant iCalendar content.
 */
function generateIcs(proposal: Proposal): string {
  const now = new Date();
  const votingEnd = new Date(proposal.endTime);
  const { siteUrl } = getEnv();

  // DTSTAMP and DTSTART/DTEND in UTC format: yyyyMMddTHHmmssZ
  const formatIcalDate = (date: Date): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  };

  const dtstamp = formatIcalDate(now);
  const votingEndFormatted = formatIcalDate(votingEnd);

  // DTEND is 1 hour after DTSTART for the voting deadline event
  const votingEndPlusOne = new Date(votingEnd.getTime() + 60 * 60 * 1000);
  const votingEndPlusOneFormatted = formatIcalDate(votingEndPlusOne);

  // Truncate description to 200 chars for calendar apps
  const description = escapeIcal(proposal.description.slice(0, 200) + (proposal.description.length > 200 ? '...' : ''));
  const summary = escapeIcal(`Vote on: ${proposal.title}`);
  const url = `${siteUrl}/proposals/${proposal.id}`;
  
  const foldLine = (line: string): string => {
    if (line.length <= 75) return line;
    const lines: string[] = [];
    let current = line.substring(0, 75);
    let remaining = line.substring(75);
    lines.push(current);
    while (remaining.length > 0) {
      current = remaining.substring(0, 74);
      remaining = remaining.substring(74);
      lines.push(' ' + current);
    }
    return lines.join('\r\n');
  };

  let icsContent = 'BEGIN:VCALENDAR\r\n';
  icsContent += 'VERSION:2.0\r\n';
  icsContent += 'PRODID:-//StellarQuorum//StellarQuorum//EN\r\n';
  icsContent += 'BEGIN:VEVENT\r\n';
  icsContent += `UID:${proposal.id}@stellarquorum\r\n`;
  icsContent += `DTSTAMP:${dtstamp}\r\n`;
  icsContent += `DTSTART:${votingEndFormatted}\r\n`;
  icsContent += `DTEND:${votingEndPlusOneFormatted}\r\n`;
  icsContent += foldLine(`SUMMARY:${summary}`) + '\r\n';
  icsContent += foldLine(`DESCRIPTION:${description}`) + '\r\n';
  icsContent += foldLine(`URL:${url}`) + '\r\n';
  icsContent += 'END:VEVENT\r\n';

  if (proposal.timelockExpiry) {
    const timelockEnd = new Date(proposal.timelockExpiry);
    const timelockEndFormatted = formatIcalDate(timelockEnd);
    const timelockEndPlusOne = new Date(timelockEnd.getTime() + 60 * 60 * 1000);
    const timelockEndPlusOneFormatted = formatIcalDate(timelockEndPlusOne);

    icsContent += 'BEGIN:VEVENT\r\n';
    icsContent += `UID:${proposal.id}-timelock@stellarquorum\r\n`;
    icsContent += `DTSTAMP:${dtstamp}\r\n`;
    icsContent += `DTSTART:${timelockEndFormatted}\r\n`;
    icsContent += `DTEND:${timelockEndPlusOneFormatted}\r\n`;
    icsContent += foldLine(`SUMMARY:${escapeIcal(`Timelock expires: ${proposal.title}`)}`) + '\r\n';
    icsContent += foldLine(`DESCRIPTION:${escapeIcal('Timelock expiry for queued proposal. Execution window opens.')}`) + '\r\n';
    icsContent += foldLine(`URL:${url}`) + '\r\n';
    icsContent += 'END:VEVENT\r\n';
  }

  icsContent += 'END:VCALENDAR\r\n';

  return icsContent;
}

/**
 * Escapes special characters in iCalendar text fields per RFC 5545.
 *
 * Commas, semicolons, and newlines must be escaped. Proposal titles and
 * descriptions are user-generated content and may contain these characters.
 */
function escapeIcal(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}
