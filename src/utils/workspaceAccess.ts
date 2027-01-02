export type UserAccessRole = 'owner' | 'co_owner' | 'assistant';

export interface RolePermissions {
  role: UserAccessRole;
  label: string;
  shortLabel: string;
  description: string;
  canViewCostBasis: boolean;
  canEditCostBasis: boolean;
  canViewReports: boolean;
  canEditPricingRules: boolean;
  canDeleteRecords: boolean;
  canManageTeam: boolean;
  canImportReplaceDatabase: boolean;
  canExportCatalog: boolean;
  canRunIntake: boolean;
  canUseSellMode: boolean;
  canPrintLabels: boolean;
}

export interface SharedWorkspaceConnection {
  workspaceOwnerId: string;
  workspaceName: string;
  ownerLabel?: string | null;
  role: 'assistant' | 'co_owner';
  inviteCode: string;
  joinedAt: string;
}

export function formatShortWorkspaceId(workspaceOwnerId: string | null | undefined): string {
  if (!workspaceOwnerId || typeof workspaceOwnerId !== 'string') return 'LOCAL';
  const clean = workspaceOwnerId.trim();
  if (!clean) return 'LOCAL';
  return `WS-${clean.slice(0, 8)}`;
}

export interface OnboardingState {
  completed: boolean;
  dismissedBanner: boolean;
  completedAt: string | null;
  selectedRole: UserAccessRole;
  workspaceName: string;
  checklistDone: string[];
}

export const ONBOARDING_STORAGE_KEY = 'paxmaster_onboarding_v1';
export const SHARED_WORKSPACE_STORAGE_KEY = 'paxmaster_shared_workspace_v1';

export const DEFAULT_ONBOARDING_STATE: OnboardingState = {
  completed: false,
  dismissedBanner: false,
  completedAt: null,
  selectedRole: 'owner',
  workspaceName: 'My Card Shop',
  checklistDone: [],
};

export function getPermissionsForRole(role: UserAccessRole): RolePermissions {
  if (role === 'owner') {
    return {
      role: 'owner',
      label: 'Business Owner',
      shortLabel: 'Owner',
      description:
        'Full access to inventory, cost basis, profit margins, financial reports, pricing rules, JSON database import/export, and live team invite management.',
      canViewCostBasis: true,
      canEditCostBasis: true,
      canViewReports: true,
      canEditPricingRules: true,
      canDeleteRecords: true,
      canManageTeam: true,
      canImportReplaceDatabase: true,
      canExportCatalog: true,
      canRunIntake: true,
      canUseSellMode: true,
      canPrintLabels: true,
    };
  }

  if (role === 'co_owner') {
    return {
      role: 'co_owner',
      label: 'Co-Owner / Manager',
      shortLabel: 'Co-Owner',
      description:
        'Full live operational and financial access to the shared database, including cost basis, reports, pricing rules, and catalog management. Invite management remains with the primary Owner.',
      canViewCostBasis: true,
      canEditCostBasis: true,
      canViewReports: true,
      canEditPricingRules: true,
      canDeleteRecords: true,
      canManageTeam: false,
      canImportReplaceDatabase: true,
      canExportCatalog: true,
      canRunIntake: true,
      canUseSellMode: true,
      canPrintLabels: true,
    };
  }

  return {
    role: 'assistant',
    label: 'Assistant / Staff',
    shortLabel: 'Assistant',
    description:
      'Built for counter staff and inventory helpers: scan & intake cards, run Sell Mode POS, print custom labels, manage holds, and verify matches in Workbench. Cost basis, profit margins, reports, and destructive deletes stay private to the Owner.',
    canViewCostBasis: false,
    canEditCostBasis: false,
    canViewReports: false,
    canEditPricingRules: false,
    canDeleteRecords: false,
    canManageTeam: false,
    canImportReplaceDatabase: false,
    canExportCatalog: false,
    canRunIntake: true,
    canUseSellMode: true,
    canPrintLabels: true,
  };
}

export function loadOnboardingState(): OnboardingState {
  try {
    const raw = localStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ONBOARDING_STATE };
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    const role: UserAccessRole =
      parsed.selectedRole === 'assistant' || parsed.selectedRole === 'co_owner'
        ? parsed.selectedRole
        : 'owner';
    return {
      completed: Boolean(parsed.completed),
      dismissedBanner: Boolean(parsed.dismissedBanner),
      completedAt: typeof parsed.completedAt === 'string' ? parsed.completedAt : null,
      selectedRole: role,
      workspaceName:
        typeof parsed.workspaceName === 'string' && parsed.workspaceName.trim()
          ? parsed.workspaceName.trim().slice(0, 120)
          : DEFAULT_ONBOARDING_STATE.workspaceName,
      checklistDone: Array.isArray(parsed.checklistDone)
        ? parsed.checklistDone.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return { ...DEFAULT_ONBOARDING_STATE };
  }
}

export function saveOnboardingState(state: OnboardingState): void {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSharedWorkspaceConnection(): SharedWorkspaceConnection | null {
  try {
    const raw = localStorage.getItem(SHARED_WORKSPACE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SharedWorkspaceConnection>;
    if (
      typeof parsed.workspaceOwnerId !== 'string' ||
      !parsed.workspaceOwnerId.trim() ||
      typeof parsed.inviteCode !== 'string' ||
      !parsed.inviteCode.trim()
    ) {
      return null;
    }
    const role: 'assistant' | 'co_owner' =
      parsed.role === 'co_owner' ? 'co_owner' : 'assistant';
    return {
      workspaceOwnerId: parsed.workspaceOwnerId.trim(),
      workspaceName:
        typeof parsed.workspaceName === 'string' && parsed.workspaceName.trim()
          ? parsed.workspaceName.trim().slice(0, 120)
          : 'Shared Shop Database',
      ownerLabel:
        typeof parsed.ownerLabel === 'string' && parsed.ownerLabel.trim()
          ? parsed.ownerLabel.trim().slice(0, 160)
          : null,
      role,
      inviteCode: parsed.inviteCode.trim().toUpperCase(),
      joinedAt: typeof parsed.joinedAt === 'string' ? parsed.joinedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveSharedWorkspaceConnection(conn: SharedWorkspaceConnection | null): void {
  try {
    if (!conn) {
      localStorage.removeItem(SHARED_WORKSPACE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(SHARED_WORKSPACE_STORAGE_KEY, JSON.stringify(conn));
  } catch {
    // Ignore storage quota errors
  }
}

export const INVITE_CODE_FORMAT_REGEX = /^PAX-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export function normalizeInviteCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 32);
}

export function isValidInviteCodeFormat(raw: string): boolean {
  return INVITE_CODE_FORMAT_REGEX.test(normalizeInviteCode(raw));
}
