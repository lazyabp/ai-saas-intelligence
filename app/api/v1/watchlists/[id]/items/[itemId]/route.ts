import { jsonError, jsonOk, parseJsonBody } from '@/lib/intelligence/http';
import {
  assertWatchlistAccess,
  deleteWatchlistItem,
  requireWatchlistContext,
  updateWatchlistItem
} from '@/lib/billing/watchlists';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; itemId: string }> };

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const ctx = await requireWatchlistContext();
    const { id, itemId } = await params;
    assertWatchlistAccess(ctx, id);
    const body = await parseJsonBody(request);
    return jsonOk(await updateWatchlistItem(ctx.teamId, itemId, body));
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const ctx = await requireWatchlistContext();
    const { id, itemId } = await params;
    assertWatchlistAccess(ctx, id);
    return jsonOk(await deleteWatchlistItem(ctx.teamId, itemId));
  } catch (err) {
    return jsonError(err);
  }
}
