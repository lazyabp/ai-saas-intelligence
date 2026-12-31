import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { getUser } from '@/lib/db/queries';
import { users } from '@/lib/db/schema';
import { isEnabledLocale } from '@/lib/i18n-registry';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { locale?: unknown }
    | null;
  const locale = body?.locale;
  if (typeof locale !== 'string' || !(await isEnabledLocale(locale))) {
    return Response.json({ error: 'INVALID_LOCALE' }, { status: 400 });
  }

  try {
    const user = await getUser();
    if (user) {
      await db
        .update(users)
        .set({ locale, updatedAt: new Date() })
        .where(eq(users.id, user.id));
    }
  } catch (error) {
    // 偏好持久化失败不应打断语言切换
    console.error('[locale] Failed to persist user locale:', error);
  }

  return Response.json({ ok: true, locale });
}
