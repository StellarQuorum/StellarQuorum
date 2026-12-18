import { NextResponse } from "next/server";
import { getCachedProposals } from "@/lib/proposals-cache";

/**
 * JSON list of proposals for client-side readers, such as the notification
 * center (issue #278). The data layer runs on the server only, so this route is
 * how a browser component reads the same list the pages render.
 *
 * Uses a TTL cache to deduplicate RPC reads across concurrent requests while
 * still showing fresh governance data within seconds (see PROPOSALS_TTL_MS).
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    return NextResponse.json(await getCachedProposals());
  } catch {
    return NextResponse.json({ error: "Proposals are unavailable" }, { status: 500 });
  }
}
