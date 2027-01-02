import { jsonError, jsonOk, parseJsonBody } from '@/lib/intelligence/http';
import {
  assertWatchlistAccess,
  createWatchlistItem,
  requireWatchlistContext
} from '@/lib/billing/watchlists';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const ctx = await requireWatchlistContext();
    const watchlistId = assertWatchlistAccess(ctx, (await params).id);
    const body = await parseJsonBody(request);
    const item = await createWatchlistItem(watchlistId, ctx.userId, body);
    return jsonOk(item, 201);
  } catch (err) {
    return jsonError(err);
  }
}
