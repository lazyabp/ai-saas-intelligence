import { getActivePlans } from '@/lib/db/queries';

export async function GET() {
  const plans = await getActivePlans();
  return Response.json({ plans });
}
