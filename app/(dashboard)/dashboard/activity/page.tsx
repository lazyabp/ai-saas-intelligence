import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Settings,
  LogOut,
  UserPlus,
  Lock,
  UserCog,
  AlertCircle,
  UserMinus,
  Mail,
  CheckCircle,
  Calculator,
  Bell,
  Wallet,
  Download,
  KeyRound,
  MessageSquare,
  type LucideIcon,
} from 'lucide-react';
import { ActivityType } from '@/lib/db/schema';
import { getActivityLogs } from '@/lib/db/queries';
import { getCurrentPlanContext } from '@/lib/billing/server';
import { getServerT } from '@/lib/i18n-server';

const iconMap: Record<ActivityType, LucideIcon> = {
  [ActivityType.SIGN_UP]: UserPlus,
  [ActivityType.SIGN_IN]: UserCog,
  [ActivityType.SIGN_OUT]: LogOut,
  [ActivityType.UPDATE_PASSWORD]: Lock,
  [ActivityType.DELETE_ACCOUNT]: UserMinus,
  [ActivityType.UPDATE_ACCOUNT]: Settings,
  [ActivityType.CREATE_TEAM]: UserPlus,
  [ActivityType.REMOVE_TEAM_MEMBER]: UserMinus,
  [ActivityType.INVITE_TEAM_MEMBER]: Mail,
  [ActivityType.ACCEPT_INVITATION]: CheckCircle,
  [ActivityType.SAVE_CALCULATION]: Calculator,
  [ActivityType.CREATE_MONITOR]: Bell,
  [ActivityType.CREATE_BUDGET]: Wallet,
  [ActivityType.EXPORT_CSV]: Download,
  [ActivityType.CREATE_API_KEY]: KeyRound,
  [ActivityType.REVOKE_API_KEY]: KeyRound,
  [ActivityType.SUBMIT_FEEDBACK]: MessageSquare,
};

type Translator = (key: string, fallback?: string) => string;

function getRelativeTime(date: Date, t: Translator) {
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return t('activity.justNow');
  if (diffInSeconds < 3600)
    return t('activity.minutesAgo').replace('{n}', String(Math.floor(diffInSeconds / 60)));
  if (diffInSeconds < 86400)
    return t('activity.hoursAgo').replace('{n}', String(Math.floor(diffInSeconds / 3600)));
  if (diffInSeconds < 604800)
    return t('activity.daysAgo').replace('{n}', String(Math.floor(diffInSeconds / 86400)));
  return date.toLocaleDateString();
}

function formatAction(action: ActivityType, t: Translator): string {
  switch (action) {
    case ActivityType.SIGN_UP:
      return t('activity.userSignUp');
    case ActivityType.SIGN_IN:
      return t('activity.userSignIn');
    case ActivityType.SIGN_OUT:
      return t('activity.userSignOut');
    case ActivityType.UPDATE_PASSWORD:
      return t('activity.passwordChanged');
    case ActivityType.DELETE_ACCOUNT:
      return t('activity.accountDeleted');
    case ActivityType.UPDATE_ACCOUNT:
      return t('activity.updatedAccount');
    case ActivityType.CREATE_TEAM:
      return t('activity.createdTeam');
    case ActivityType.REMOVE_TEAM_MEMBER:
      return t('team.memberRemoved');
    case ActivityType.INVITE_TEAM_MEMBER:
      return t('activity.inviteSent');
    case ActivityType.ACCEPT_INVITATION:
      return t('activity.inviteAccepted');
    case ActivityType.SAVE_CALCULATION:
      return t('features.activitySaveCalculation');
    case ActivityType.CREATE_MONITOR:
      return t('features.activityCreateMonitor');
    case ActivityType.CREATE_BUDGET:
      return t('features.activityCreateBudget');
    case ActivityType.EXPORT_CSV:
      return t('features.activityExportCsv');
    case ActivityType.CREATE_API_KEY:
      return t('features.activityCreateApiKey');
    case ActivityType.REVOKE_API_KEY:
      return t('features.activityRevokeApiKey');
    case ActivityType.SUBMIT_FEEDBACK:
      return t('features.activitySubmitFeedback');
    default:
      return t('shared.unknown');
  }
}

export default async function ActivityPage() {
  const t = await getServerT();
  const plan = await getCurrentPlanContext();
  const teamWide = plan.entitlements.teamSharing && Boolean(plan.teamId);
  const logs = await getActivityLogs({ teamId: plan.teamId, teamWide });

  return (
    <section className="flex-1 p-4 lg:p-8">
      <h1 className="text-lg lg:text-2xl font-medium text-gray-900 mb-6">
        {t('activity.title')}
      </h1>
      <Card>
        <CardHeader>
          <CardTitle>{teamWide ? t('features.teamActivity') : t('activity.recent')}</CardTitle>
        </CardHeader>
        <CardContent>
          {logs.length > 0 ? (
            <ul className="space-y-4">
              {logs.map((log) => {
                const Icon = iconMap[log.action as ActivityType] || Settings;
                const formattedAction = formatAction(
                  log.action as ActivityType,
                  t
                );

                return (
                  <li key={log.id} className="flex items-center space-x-4">
                    <div className="bg-orange-100 rounded-full p-2">
                      <Icon className="w-5 h-5 text-orange-600 dark:text-orange-300" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-gray-900">
                        {formattedAction}
                        {log.ipAddress && t('activity.fromIp').replace('{ip}', log.ipAddress)}
                      </p>
                      {teamWide && (log.userName || log.userEmail) && (
                        <p className="text-xs text-gray-500">{log.userName || log.userEmail}</p>
                      )}
                      <p className="text-xs text-gray-500">
                        {getRelativeTime(new Date(log.timestamp), t)}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-center justify-center text-center py-12">
              <AlertCircle className="h-12 w-12 text-orange-500 mb-4" />
              <h3 className="text-lg font-semibold text-gray-900 mb-2">
                {t('activity.empty')}
              </h3>
              <p className="text-sm text-gray-500 max-w-sm">
                {t('activity.emptyHint')}
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
