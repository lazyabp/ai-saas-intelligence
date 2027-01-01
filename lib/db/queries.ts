import { and, asc, count, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { db } from './drizzle';
import {
  activityLogs,
  invitations,
  plans,
  settings,
  teamMembers,
  teams,
  users,
} from './schema';
import { cookies } from 'next/headers';
import { verifyToken } from '@/lib/auth/session';
import type { PublicUser } from './schema';

async function getSessionUserId(): Promise<number | null> {
  const sessionCookie = (await cookies()).get('session');
  if (!sessionCookie || !sessionCookie.value) {
    return null;
  }

  const sessionData = await verifyToken(sessionCookie.value);
  if (
    !sessionData ||
    !sessionData.user ||
    typeof sessionData.user.id !== 'number'
  ) {
    return null;
  }

  if (new Date(sessionData.expires) < new Date()) {
    return null;
  }

  return sessionData.user.id;
}

// Server-side only: returns the full row (including passwordHash / oauthId).
// Never serialize this directly into an API response or RSC/SWR fallback.
export async function getUser() {
  const userId = await getSessionUserId();
  if (userId === null) {
    return null;
  }

  const user = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);

  if (user.length === 0) {
    return null;
  }

  return user[0];
}

// DB-level column allowlist for client-facing /api/user and RootLayout SWR fallback.
const publicUserColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: users.role,
  platformRole: users.platformRole,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt
};

export async function getPublicUser(): Promise<PublicUser | null> {
  const userId = await getSessionUserId();
  if (userId === null) {
    return null;
  }

  const [user] = await db
    .select(publicUserColumns)
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);

  return user ?? null;
}

export async function getTeamByStripeCustomerId(customerId: string) {
  const result = await db
    .select()
    .from(teams)
    .where(eq(teams.stripeCustomerId, customerId))
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

export async function updateTeamSubscription(
  teamId: number,
  subscriptionData: {
    stripeSubscriptionId: string | null;
    stripeProductId: string | null;
    planId?: number | null;
    planName: string | null;
    subscriptionStatus: string;
    stripeCustomerId?: string;
  }
) {
  await db
    .update(teams)
    .set({
      ...subscriptionData,
      updatedAt: new Date()
    })
    .where(eq(teams.id, teamId));
}

export async function getUserWithTeam(userId: number) {
  const result = await db
    .select({
      user: users,
      teamId: teamMembers.teamId,
      teamRole: teamMembers.role
    })
    .from(users)
    .leftJoin(teamMembers, eq(users.id, teamMembers.userId))
    .where(eq(users.id, userId))
    .limit(1);

  return result[0];
}

export async function getActivityLogs(options: { teamId?: number | null; teamWide?: boolean } = {}) {
  const user = await getUser();
  if (!user) {
    throw new Error('User not authenticated');
  }
  const where =
    options.teamWide && options.teamId
      ? eq(activityLogs.teamId, options.teamId)
      : eq(activityLogs.userId, user.id);

  return await db
    .select({
      id: activityLogs.id,
      action: activityLogs.action,
      timestamp: activityLogs.timestamp,
      ipAddress: activityLogs.ipAddress,
      userName: users.name,
      userEmail: users.email
    })
    .from(activityLogs)
    .leftJoin(users, eq(activityLogs.userId, users.id))
    .where(where)
    .orderBy(desc(activityLogs.timestamp))
    .limit(options.teamWide ? 50 : 10);
}

export async function getTeamForUser() {
  const user = await getUser();
  if (!user) {
    return null;
  }

  const result = await db.query.teamMembers.findFirst({
    where: eq(teamMembers.userId, user.id),
    with: {
      team: {
        with: {
          teamMembers: {
            with: {
              user: {
                columns: {
                  id: true,
                  name: true,
                  email: true
                }
              }
            }
          }
        }
      }
    }
  });

  return result?.team || null;
}

export async function getActivePlans() {
  return db
    .select()
    .from(plans)
    .where(eq(plans.active, true))
    .orderBy(asc(plans.sortOrder), asc(plans.id));
}

export async function listPlansForAdmin() {
  return db.select().from(plans).orderBy(asc(plans.sortOrder), asc(plans.id));
}

export async function getSetting<T>(key: string, fallback: T) {
  const row = await db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1);

  return row.length > 0 ? (row[0].value as T) : fallback;
}

const ADMIN_PAGE_SIZE = 25;

export async function listUsersForAdmin(search: string, page: number) {
  const offset = (page - 1) * ADMIN_PAGE_SIZE;
  const filter = search
    ? or(
        like(users.email, `%${search}%`),
        like(users.name, `%${search}%`)
      )
    : undefined;

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      platformRole: users.platformRole,
      createdAt: users.createdAt,
      deletedAt: users.deletedAt,
      teamName: teams.name
    })
    .from(users)
    .leftJoin(teamMembers, eq(teamMembers.userId, users.id))
    .leftJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(filter)
    .orderBy(desc(users.id))
    .limit(ADMIN_PAGE_SIZE)
    .offset(offset);

  const [total] = await db
    .select({ count: count() })
    .from(users)
    .where(filter);

  return { rows, total: total.count, pageSize: ADMIN_PAGE_SIZE };
}

export async function listTeamsForAdmin(keyword: string, page: number) {
  const offset = (page - 1) * ADMIN_PAGE_SIZE;
  const filter = keyword ? like(teams.name, `%${keyword}%`) : undefined;

  const rows = await db
    .select({
      id: teams.id,
      name: teams.name,
      planName: teams.planName,
      subscriptionStatus: teams.subscriptionStatus,
      stripeCustomerId: teams.stripeCustomerId,
      stripeSubscriptionId: teams.stripeSubscriptionId,
      createdAt: teams.createdAt,
      memberCount: count(teamMembers.id)
    })
    .from(teams)
    .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
    .where(filter)
    .groupBy(teams.id)
    .orderBy(desc(teams.id))
    .limit(ADMIN_PAGE_SIZE)
    .offset(offset);

  const [total] = await db
    .select({ count: count() })
    .from(teams)
    .where(filter);

  return { rows, total: total.count, pageSize: ADMIN_PAGE_SIZE };
}

export async function getTeamDetailForAdmin(teamId: number) {
  const [team] = await db
    .select({
      id: teams.id,
      name: teams.name,
      planName: teams.planName,
      subscriptionStatus: teams.subscriptionStatus,
      stripeCustomerId: teams.stripeCustomerId,
      stripeSubscriptionId: teams.stripeSubscriptionId,
      createdAt: teams.createdAt,
      memberCount: count(teamMembers.id)
    })
    .from(teams)
    .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
    .where(eq(teams.id, teamId))
    .groupBy(teams.id)
    .limit(1);

  if (!team) return null;

  const members = await db
    .select({
      memberId: teamMembers.id,
      userId: teamMembers.userId,
      role: teamMembers.role,
      joinedAt: teamMembers.joinedAt,
      userName: users.name,
      userEmail: users.email,
      userDeletedAt: users.deletedAt
    })
    .from(teamMembers)
    .leftJoin(users, eq(users.id, teamMembers.userId))
    .where(eq(teamMembers.teamId, teamId))
    .orderBy(desc(teamMembers.joinedAt));

  const invitationsList = await db
    .select({
      id: invitations.id,
      email: invitations.email,
      role: invitations.role,
      status: invitations.status,
      invitedAt: invitations.invitedAt,
      invitedByName: users.name
    })
    .from(invitations)
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(eq(invitations.teamId, teamId))
    .orderBy(desc(invitations.invitedAt));

  return { team, members, invitationsList };
}

export async function getAdminStats() {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayStartStr = todayStart.toISOString();

  const [userCount, teamCount, subscriptionRows, planCount, todayUsers, mrrRows] =
    await Promise.all([
      db
        .select({ count: count() })
        .from(users)
        .where(isNull(users.deletedAt)),
      db.select({ count: count() }).from(teams),
      db
        .select({ status: teams.subscriptionStatus, count: count() })
        .from(teams)
        .groupBy(teams.subscriptionStatus),
      db.select({ count: count() }).from(plans),
      db
        .select({ count: count() })
        .from(users)
        .where(
          and(
            isNull(users.deletedAt),
            sql`${users.createdAt} >= ${todayStartStr}`
          )
        ),
      db
        .select({
          amountCents: plans.amountCents,
          interval: plans.interval,
          activeCount: count(teams.id)
        })
        .from(teams)
        .leftJoin(plans, eq(plans.id, teams.planId))
        .where(
          or(
            eq(teams.subscriptionStatus, 'active'),
            eq(teams.subscriptionStatus, 'trialing')
          )
        )
        .groupBy(plans.amountCents, plans.interval)
    ]);

  const byStatus = Object.fromEntries(
    subscriptionRows.map((row) => [row.status ?? 'none', row.count])
  );

  // 计算月度经常性收入 MRR
  let mrrCents = 0;
  for (const row of mrrRows) {
    if (row.amountCents == null || row.interval == null) continue;
    if (row.interval === 'month') {
      mrrCents += row.amountCents * row.activeCount;
    } else if (row.interval === 'year') {
      mrrCents += (row.amountCents * row.activeCount) / 12;
    } else if (row.interval === 'week') {
      mrrCents += (row.amountCents * row.activeCount * 52) / 12;
    } else if (row.interval === 'day') {
      mrrCents += (row.amountCents * row.activeCount * 365) / 12;
    }
  }
  mrrCents = Math.round(mrrCents);

  return {
    users: userCount[0].count,
    teams: teamCount[0].count,
    plans: planCount[0].count,
    todayNewUsers: todayUsers[0].count,
    activeSubscriptions:
      (byStatus['active'] ?? 0) + (byStatus['trialing'] ?? 0),
    subscriptionByStatus: byStatus,
    mrrCents
  };
}

export async function getTeamIdsByStripeCustomers(customerIds: string[]) {
  if (customerIds.length === 0) return [];

  return db
    .select({ id: teams.id, stripeCustomerId: teams.stripeCustomerId })
    .from(teams)
    .where(inArray(teams.stripeCustomerId, customerIds));
}
