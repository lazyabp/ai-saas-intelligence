export type PlanTier = 'free' | 'base' | 'plus' | 'pro';

export type PlanEntitlements = {
  tier: PlanTier;
  /** Human-facing plan name used for labels. */
  name: string;
  /** null = unlimited */
  savedCalculations: number | null;
  compareModels: number;
  /** null = full history */
  historyDays: number | null;
  priceMonitors: number;
  /** null = unlimited */
  csvExportsPerMonth: number | null;
  csvImport: boolean;
  priceAlerts: boolean;
  /** number of budget projects; null = unlimited */
  budgets: number | null;
  multiScenario: boolean;
  forecast: boolean;
  teamMembers: number;
  teamSharing: boolean;
  advancedAnalysis: boolean;
  historyExport: boolean;
  apiRequestsPerMonth: number;
  prioritySupport: boolean;
};

export const PLAN_ENTITLEMENTS: Record<PlanTier, PlanEntitlements> = {
  free: {
    tier: 'free',
    name: 'Free',
    savedCalculations: 2,
    compareModels: 2,
    historyDays: 30,
    priceMonitors: 0,
    csvExportsPerMonth: 0,
    csvImport: false,
    priceAlerts: false,
    budgets: 0,
    multiScenario: false,
    forecast: false,
    teamMembers: 1,
    teamSharing: false,
    advancedAnalysis: false,
    historyExport: false,
    apiRequestsPerMonth: 0,
    prioritySupport: false
  },
  base: {
    tier: 'base',
    name: 'Base',
    savedCalculations: 20,
    compareModels: 5,
    historyDays: 90,
    priceMonitors: 5,
    csvExportsPerMonth: 10,
    csvImport: false,
    priceAlerts: false,
    budgets: 1,
    multiScenario: false,
    forecast: false,
    teamMembers: 1,
    teamSharing: false,
    advancedAnalysis: false,
    historyExport: false,
    apiRequestsPerMonth: 0,
    prioritySupport: false
  },
  plus: {
    tier: 'plus',
    name: 'Plus',
    savedCalculations: null,
    compareModels: 10,
    historyDays: null,
    priceMonitors: 50,
    csvExportsPerMonth: null,
    csvImport: true,
    priceAlerts: true,
    budgets: 1,
    multiScenario: true,
    forecast: true,
    teamMembers: 1,
    teamSharing: false,
    advancedAnalysis: false,
    historyExport: false,
    apiRequestsPerMonth: 0,
    prioritySupport: true
  },
  pro: {
    tier: 'pro',
    name: 'Pro',
    savedCalculations: null,
    compareModels: 10,
    historyDays: null,
    priceMonitors: 200,
    csvExportsPerMonth: null,
    csvImport: true,
    priceAlerts: true,
    budgets: null,
    multiScenario: true,
    forecast: true,
    teamMembers: 5,
    teamSharing: true,
    advancedAnalysis: true,
    historyExport: true,
    apiRequestsPerMonth: 10000,
    prioritySupport: true
  }
};

export const PLAN_ORDER: PlanTier[] = ['free', 'base', 'plus', 'pro'];

export function tierFromPlanName(name: string | null | undefined): PlanTier {
  const normalized = (name ?? '').trim().toLowerCase();
  if (normalized === 'base' || normalized.startsWith('base ')) return 'base';
  if (normalized === 'plus' || normalized.startsWith('plus ')) return 'plus';
  if (normalized === 'pro' || normalized.startsWith('pro ')) return 'pro';
  return 'free';
}

export function entitlementForTier(tier: PlanTier): PlanEntitlements {
  return PLAN_ENTITLEMENTS[tier];
}

export function isWithinLimit(used: number, limit: number | null): boolean {
  return limit === null || used < limit;
}
