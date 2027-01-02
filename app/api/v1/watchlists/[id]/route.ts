import { jsonError, jsonOk } from '@/lib/intelligence/http';
import {
  assertWatchlistAccess,
  getWatchlistForTeam,
  requireWatchlistContext
} from '@/lib/billing/watchlists';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const ctx = await requireWatchlistContext();
    const watchlistId = assertWatchlistAccess(ctx, (await params).id);
    return jsonOk(await getWatchlistForTeam(watchlistId));
  } catch (err) {
    return jsonError(err);
  }
}
