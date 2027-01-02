import { jsonError, jsonOk } from '@/lib/intelligence/http';
import {
  getWatchlistForTeam,
  parseEmptyWatchlistBody,
  requireWatchlistContext
} from '@/lib/billing/watchlists';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const ctx = await requireWatchlistContext();
    await parseEmptyWatchlistBody(request);
    const watchlist = await getWatchlistForTeam(ctx.teamId);
    return jsonOk(watchlist, 201);
  } catch (err) {
    return jsonError(err);
  }
}
