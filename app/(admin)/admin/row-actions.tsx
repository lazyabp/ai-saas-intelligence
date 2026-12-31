'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  deletePlan,
  deleteTeam,
  deleteUser,
  setUserPlatformRole,
  syncOrders,
  togglePlan
} from './actions';
import { t } from '@/components/locale-provider';

type ActionState = { error?: string; success?: string };

export function SyncButton() {
  const [state, action, isPending] = useActionState<ActionState, FormData>(
    syncOrders,
    {}
  );

  return (
    <div className="flex items-center gap-3">
      <form action={action}>
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending ? t('shared.syncing') : t('adminOrders.syncStripe')}
        </Button>
      </form>
      {state.error && <p className="text-xs text-red-500">{state.error}</p>}
      {state.success && (
        <p className="text-xs text-green-600">{state.success}</p>
      )}
    </div>
  );
}

export function PlanRowActions({
  planId,
  active
}: {
  planId: number;
  active: boolean;
}) {
  const [toggleState, toggleAction, isToggling] = useActionState<
    ActionState,
    FormData
  >(togglePlan, {});
  const [deleteState, deleteAction, isDeleting] = useActionState<
    ActionState,
    FormData
  >(deletePlan, {});

  const message = toggleState.error ?? deleteState.error;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <form action={toggleAction}>
          <input type="hidden" name="id" value={planId} />
          <Button type="submit" variant="outline" size="sm" disabled={isToggling}>
            {active ? t('adminPlans.disable') : t('adminPlans.enable')}
          </Button>
        </form>
        <form action={deleteAction}>
          <input type="hidden" name="id" value={planId} />
          <Button type="submit" variant="outline" size="sm" disabled={isDeleting}>
            {t('shared.delete')}
          </Button>
        </form>
      </div>
      {message && <p className="text-xs text-red-500">{message}</p>}
    </div>
  );
}

export function UserRowActions({
  userId,
  platformRole,
  isSelf
}: {
  userId: number;
  platformRole: string;
  isSelf: boolean;
}) {
  const [roleState, roleAction, isRolePending] = useActionState<
    ActionState,
    FormData
  >(setUserPlatformRole, {});
  const [deleteState, deleteAction, isDeletePending] = useActionState<
    ActionState,
    FormData
  >(deleteUser, {});

  const message = roleState.error ?? deleteState.error;

  if (isSelf) {
    return <span className="text-xs text-gray-400">{t('adminUsers.youLabel')}</span>;
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <form action={roleAction}>
          <input type="hidden" name="userId" value={userId} />
          <input
            type="hidden"
            name="platformRole"
            value={platformRole === 'admin' ? 'user' : 'admin'}
          />
          <Button type="submit" variant="outline" size="sm" disabled={isRolePending}>
            {platformRole === 'admin' ? t('adminUsers.revokeAdmin') : t('adminUsers.makeAdmin')}
          </Button>
        </form>
        <form action={deleteAction}>
          <input type="hidden" name="userId" value={userId} />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={isDeletePending}
          >
            {t('adminUsers.deactivate')}
          </Button>
        </form>
      </div>
      {message && <p className="text-xs text-red-500">{message}</p>}
    </div>
  );
}

export function TeamRowActions({ teamId }: { teamId: number }) {
  const [deleteState, deleteAction, isDeleting] = useActionState<
    ActionState,
    FormData
  >(deleteTeam, {});

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <Link href={`/admin/teams/${teamId}`}>
          <Button variant="outline" size="sm">
            {t('adminTeams.viewDetail')}
          </Button>
        </Link>
        <form action={deleteAction}>
          <input type="hidden" name="teamId" value={teamId} />
          <Button variant="outline" size="sm" disabled={isDeleting}>
            {t('shared.delete')}
          </Button>
        </form>
      </div>
      {deleteState.error && (
        <p className="text-xs text-red-500">{deleteState.error}</p>
      )}
    </div>
  );
}
