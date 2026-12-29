import { getAppSettings } from '@/lib/settings';

export async function GET() {
  const settings = await getAppSettings();
  return Response.json(settings);
}
