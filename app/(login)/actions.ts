'use server';

import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  User,
  users,
  teams,
  teamMembers,
  activityLogs,
  type NewUser,
  type NewTeam,
  type NewTeamMember,
  type NewActivityLog,
  ActivityType,
  invitations
} from '@/lib/db/schema';
import { comparePasswords, hashPassword, setSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { createCheckoutSession } from '@/lib/payments/stripe';
import { getUser, getUserWithTeam } from '@/lib/db/queries';
import { getAppSettings } from '@/lib/settings';
import {
  validatedAction,
  validatedActionWithUser
} from '@/lib/auth/middleware';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import {
  appUrl,
  notifyUser,
  sendTemplateEmail
} from '@/lib/email/service';
import { getPlanContextForTeam } from '@/lib/billing/server';

async function logActivity(
  teamId: number | null | undefined,
  userId: number,
  type: ActivityType,
  ipAddress?: string
) {
  if (teamId === null || teamId === undefined) {
    return;
  }
  const newActivity: NewActivityLog = {
    teamId,
    userId,
    action: type,
    ipAddress: ipAddress || ''
  };
  await db.insert(activityLogs).values(newActivity);
}

const signInSchema = z.object({
  email: z.string().email().min(3).max(255),
  password: z.string().min(8).max(100)
});

export const signIn = validatedAction(signInSchema, async (data, formData) => {
  const t = await getServerT();
  const { email, password } = data;

  const userWithTeam = await db
    .select({
      user: users,
      team: teams
    })
    .from(users)
    .leftJoin(teamMembers, eq(users.id, teamMembers.userId))
    .leftJoin(teams, eq(teamMembers.teamId, teams.id))
    .where(eq(users.email, email))
    .limit(1);

  if (userWithTeam.length === 0) {
    return {
      error: t('auth.invalidCredentials'),
      email,
      password
    };
  }

  const { user: foundUser, team: foundTeam } = userWithTeam[0];

  // OAuth 注册的用户没有密码，提示用第三方登录
  if (!foundUser.passwordHash) {
    return {
      error: t('auth.oauthAccountUsesProvider'),
      email,
      password
    };
  }

  const isPasswordValid = await comparePasswords(
    password,
    foundUser.passwordHash
  );

  if (!isPasswordValid) {
    return {
      error: t('auth.invalidCredentials'),
      email,
      password
    };
  }

  await Promise.all([
    setSession(foundUser),
    logActivity(foundTeam?.id, foundUser.id, ActivityType.SIGN_IN)
  ]);

  const redirectTo = formData.get('redirect') as string | null;
  if (redirectTo === 'checkout') {
    const priceId = formData.get('priceId') as string;
    return createCheckoutSession({ team: foundTeam, priceId });
  }

  redirect(localizedPath('/dashboard', await getServerLocale()));
});

const signUpSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  inviteId: z.string().optional()
});

export const signUp = validatedAction(signUpSchema, async (data, formData) => {
  const t = await getServerT();
  const { email, password, inviteId } = data;

  const { signupEnabled } = await getAppSettings();
  if (!signupEnabled) {
    return { error: t('auth.signupDisabled'), email, password };
  }

  const existingUser = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existingUser.length > 0) {
    return {
      error: t('auth.createUserFailed'),
      email,
      password
    };
  }

  const passwordHash = await hashPassword(password);

  const newUser: NewUser = {
    email,
    passwordHash,
    role: 'owner', // Default role, will be overridden if there's an invitation
    locale: await getServerLocale()
  };

  const [createdUser] = await db.insert(users).values(newUser).returning();

  if (!createdUser) {
    return {
      error: t('auth.createUserFailed'),
      email,
      password
    };
  }

  let teamId: number;
  let userRole: string;
  let createdTeam: typeof teams.$inferSelect | null = null;

  if (inviteId) {
    // Check if there's a valid invitation
    const [invitation] = await db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.id, parseInt(inviteId)),
          eq(invitations.email, email),
          eq(invitations.status, 'pending')
        )
      )
      .limit(1);

    if (invitation) {
      teamId = invitation.teamId;
      userRole = invitation.role;

      const plan = await getPlanContextForTeam(teamId);
      const [memberCountRow] = await db
        .select({ value: sql<number>`count(*)::int` })
        .from(teamMembers)
        .where(eq(teamMembers.teamId, teamId));
      if ((memberCountRow?.value ?? 0) >= plan.entitlements.teamMembers) {
        return {
          error: t('team.memberLimitReached').replace('{limit}', String(plan.entitlements.teamMembers)),
          email,
          password
        };
      }

      await db
        .update(invitations)
        .set({ status: 'accepted' })
        .where(eq(invitations.id, invitation.id));

      await logActivity(teamId, createdUser.id, ActivityType.ACCEPT_INVITATION);

      [createdTeam] = await db
        .select()
        .from(teams)
        .where(eq(teams.id, teamId))
        .limit(1);
    } else {
      return { error: t('auth.invalidInvitation'), email, password };
    }
  } else {
    // Create a new team if there's no invitation
    const newTeam: NewTeam = {
      name: `${email}'s Team`
    };

    [createdTeam] = await db.insert(teams).values(newTeam).returning();

    if (!createdTeam) {
      return {
        error: t('auth.createTeamFailed'),
        email,
        password
      };
    }

    teamId = createdTeam.id;
    userRole = 'owner';

    await logActivity(teamId, createdUser.id, ActivityType.CREATE_TEAM);
  }

  const newTeamMember: NewTeamMember = {
    userId: createdUser.id,
    teamId: teamId,
    role: userRole
  };

  await Promise.all([
    db.insert(teamMembers).values(newTeamMember),
    logActivity(teamId, createdUser.id, ActivityType.SIGN_UP),
    setSession(createdUser),
    notifyUser(createdUser.id, 'welcome', {}, await getServerLocale())
  ]);

  const redirectTo = formData.get('redirect') as string | null;
  if (redirectTo === 'checkout') {
    const priceId = formData.get('priceId') as string;
    return createCheckoutSession({ team: createdTeam, priceId });
  }

  redirect(localizedPath('/dashboard', await getServerLocale()));
});

export async function signOut() {
  const user = (await getUser()) as User;
  const userWithTeam = await getUserWithTeam(user.id);
  await logActivity(userWithTeam?.teamId, user.id, ActivityType.SIGN_OUT);
  (await cookies()).delete('session');
}

const updatePasswordSchema = z.object({
  currentPassword: z.string().min(8).max(100),
  newPassword: z.string().min(8).max(100),
  confirmPassword: z.string().min(8).max(100)
});

export const updatePassword = validatedActionWithUser(
  updatePasswordSchema,
  async (data, _, user) => {
    const t = await getServerT();
    const { currentPassword, newPassword, confirmPassword } = data;

    // OAuth 用户首次设密码 → 跳过 currentPassword 校验
    if (user.passwordHash) {
      const isPasswordValid = await comparePasswords(
        currentPassword,
        user.passwordHash
      );
      if (!isPasswordValid) {
        return {
          currentPassword,
          newPassword,
          confirmPassword,
          error: t('security.currentPasswordIncorrect')
        };
      }

      if (currentPassword === newPassword) {
        return {
          currentPassword,
          newPassword,
          confirmPassword,
          error: t('security.passwordSameAsOld')
        };
      }
    }

    if (confirmPassword !== newPassword) {
      return {
        currentPassword,
        newPassword,
        confirmPassword,
        error: t('auth.passwordsDontMatch')
      };
    }

    const newPasswordHash = await hashPassword(newPassword);
    const userWithTeam = await getUserWithTeam(user.id);

    await Promise.all([
      db
        .update(users)
        .set({ passwordHash: newPasswordHash })
        .where(eq(users.id, user.id)),
      logActivity(userWithTeam?.teamId, user.id, ActivityType.UPDATE_PASSWORD),
      notifyUser(user.id, 'password_changed', {}, await getServerLocale())
    ]);

    return {
      success: t('security.passwordChanged')
    };
  }
);

const deleteAccountSchema = z.object({
  password: z.string().max(100).optional()
});

export const deleteAccount = validatedActionWithUser(
  deleteAccountSchema,
  async (data, _, user) => {
    const t = await getServerT();
    // OAuth 用户没有密码，跳过验证
    if (user.passwordHash && data.password) {
      const isPasswordValid = await comparePasswords(data.password, user.passwordHash);
      if (!isPasswordValid) {
        return {
          password: data.password,
          error: t('security.incorrectPasswordDelete')
        };
      }
    } else if (user.passwordHash && !data.password) {
      return {
        error: t('security.passwordRequiredToDelete')
      };
    }

    const userWithTeam = await getUserWithTeam(user.id);

    await logActivity(
      userWithTeam?.teamId,
      user.id,
      ActivityType.DELETE_ACCOUNT
    );

    // Send before soft-deleting the user, since notifyUser skips deleted rows.
    await sendTemplateEmail({
      code: 'account_deleted',
      to: user.email,
      locale: await getServerLocale(),
      variables: { userName: user.name || user.email.split('@')[0] },
      allowDuplicate: true
    });

    // Soft delete
    await db
      .update(users)
      .set({
        deletedAt: sql`CURRENT_TIMESTAMP`,
        email: sql`CONCAT(email, '-', id, '-deleted')` // Ensure email uniqueness
      })
      .where(eq(users.id, user.id));

    if (userWithTeam?.teamId) {
      await db
        .delete(teamMembers)
        .where(
          and(
            eq(teamMembers.userId, user.id),
            eq(teamMembers.teamId, userWithTeam.teamId)
          )
        );
    }

    (await cookies()).delete('session');
    redirect(localizedPath('/sign-in', await getServerLocale()));
  }
);

const updateAccountSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  email: z.string().email('Invalid email address')
});

export const updateAccount = validatedActionWithUser(
  updateAccountSchema,
  async (data, _, user) => {
    const t = await getServerT();
    const { name, email } = data;
    const userWithTeam = await getUserWithTeam(user.id);

    await Promise.all([
      db.update(users).set({ name, email }).where(eq(users.id, user.id)),
      logActivity(userWithTeam?.teamId, user.id, ActivityType.UPDATE_ACCOUNT),
      notifyUser(user.id, 'account_updated', { userEmail: email, userName: name }, await getServerLocale())
    ]);

    return { name, success: t('general.accountUpdated') };
  }
);

const removeTeamMemberSchema = z.object({
  memberId: z.number()
});

export const removeTeamMember = validatedActionWithUser(
  removeTeamMemberSchema,
  async (data, _, user) => {
    const t = await getServerT();
    const { memberId } = data;
    const userWithTeam = await getUserWithTeam(user.id);

    if (!userWithTeam?.teamId) {
      return { error: t('team.notMember') };
    }

    if (userWithTeam.teamRole !== 'owner') {
      return { error: t('team.onlyOwnerCanRemove') };
    }

    const [removed] = await db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.id, memberId),
          eq(teamMembers.teamId, userWithTeam.teamId)
        )
      )
      .limit(1);

    await db
      .delete(teamMembers)
      .where(
        and(
          eq(teamMembers.id, memberId),
          eq(teamMembers.teamId, userWithTeam.teamId)
        )
      );

    await logActivity(
      userWithTeam.teamId,
      user.id,
      ActivityType.REMOVE_TEAM_MEMBER
    );

    if (removed) {
      const [team] = await db
        .select({ name: teams.name })
        .from(teams)
        .where(eq(teams.id, userWithTeam.teamId))
        .limit(1);
      await notifyUser(
        removed.userId,
        'team_member_removed',
        { teamName: team?.name ?? '' },
        await getServerLocale()
      );
    }

    return { success: t('team.memberRemoved') };
  }
);

const inviteTeamMemberSchema = z.object({
  email: z.string().email('Invalid email address'),
  role: z.enum(['member', 'owner'])
});

export const inviteTeamMember = validatedActionWithUser(
  inviteTeamMemberSchema,
  async (data, _, user) => {
    const t = await getServerT();
    const { email, role } = data;
    const userWithTeam = await getUserWithTeam(user.id);

    if (!userWithTeam?.teamId) {
      return { error: t('team.notMember') };
    }

    if (userWithTeam.teamRole !== 'owner') {
      return { error: t('team.onlyOwnerCanInvite') };
    }

    const existingMember = await db
      .select()
      .from(users)
      .leftJoin(teamMembers, eq(users.id, teamMembers.userId))
      .where(
        and(eq(users.email, email), eq(teamMembers.teamId, userWithTeam.teamId))
      )
      .limit(1);

    if (existingMember.length > 0) {
      return { error: t('team.alreadyMember') };
    }

    // Check if there's an existing invitation
    const existingInvitation = await db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.email, email),
          eq(invitations.teamId, userWithTeam.teamId),
          eq(invitations.status, 'pending')
        )
      )
      .limit(1);

    if (existingInvitation.length > 0) {
      return { error: t('team.inviteAlreadySent') };
    }

    const plan = await getPlanContextForTeam(userWithTeam.teamId);
    const [memberCountRow] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, userWithTeam.teamId));
    const [pendingRow] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(invitations)
      .where(
        and(
          eq(invitations.teamId, userWithTeam.teamId),
          eq(invitations.status, 'pending')
        )
      );
    if (
      (memberCountRow?.value ?? 0) + (pendingRow?.value ?? 0) >=
      plan.entitlements.teamMembers
    ) {
      return {
        error: t('team.memberLimitReached').replace('{limit}', String(plan.entitlements.teamMembers))
      };
    }

    // Create a new invitation
    const [invitation] = await db
      .insert(invitations)
      .values({
        teamId: userWithTeam.teamId,
        email,
        role,
        invitedBy: user.id,
        status: 'pending'
      })
      .returning();

    await logActivity(
      userWithTeam.teamId,
      user.id,
      ActivityType.INVITE_TEAM_MEMBER
    );

    if (invitation) {
      const [team] = await db
        .select({ name: teams.name })
        .from(teams)
        .where(eq(teams.id, userWithTeam.teamId))
        .limit(1);
      await sendTemplateEmail({
        code: 'team_invitation',
        to: email,
        locale: await getServerLocale(),
        variables: {
          inviterName: user.name || user.email,
          teamName: team?.name ?? '',
          role,
          inviteUrl: appUrl(`/sign-up?inviteId=${invitation.id}`)
        }
      });
    }

    return { success: t('team.inviteSent') };
  }
);
