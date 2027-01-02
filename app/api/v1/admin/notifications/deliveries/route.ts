import { jsonError, jsonOk, parseQuery, requireAdminApi } from '@/lib/intelligence/http';
import { getNotificationDeliveryStats, listNotificationDeliveries } from '@/lib/billing/alerts';

export const dynamic = 'force-dynamic';

function parseOptionalPositiveInt(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export async function GET(request: Request) {
  try {
    await requireAdminApi();
    const query = parseQuery(request.url);
    const status =
      query.status && ['queued', 'sent', 'failed', 'skipped'].includes(query.status)
        ? query.status
        : undefined;
    const channel =
      query.channel && ['email', 'in_app'].includes(query.channel) ? query.channel : undefined;
    const limit = Math.min(Math.max(parseOptionalPositiveInt(query.limit) ?? 50, 1), 200);
    const eventId = parseOptionalPositiveInt(query.eventId);
    const [stats, deliveries] = await Promise.all([
      getNotificationDeliveryStats(),
      listNotificationDeliveries({ status, channel, eventId, limit })
    ]);
    return jsonOk({ stats, deliveries });
  } catch (err) {
    return jsonError(err);
  }
}
