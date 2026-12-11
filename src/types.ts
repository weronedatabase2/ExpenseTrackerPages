export interface User {
  userId: string;
  email: string;
  name: string;
  createdAt: string;
}

export type GroupType = 'family' | 'trip' | 'friends' | 'other';

export interface GroupSummaryItem {
  groupId: string;
  name: string;
  type: GroupType;
  currency: string;
  ownerId: string;
  inviteCode: string;
  syncSecret: string;
  createdAt: string;
  memberCount: number;
  isOwner: boolean;
  isMember: boolean;
}

export interface GroupMember {
  userId: string;
  name: string;
  email: string;
  role: 'owner' | 'member';
  joinedAt: string;
}

export type WalletType = 'cash' | 'bank' | 'card' | 'savings' | 'other';

export interface Wallet {
  walletId: string;
  name: string;
  type: WalletType;
  currency: string;
  openingBalance: number;
  balance: number;
  archived?: boolean;
}

export interface Category {
  categoryId: string;
  name: string;
  icon: string;
  color: string;
  scope: 'global' | 'user' | 'group';
  groupId?: string;
}

export interface Budget {
  budgetId: string;
  month: string;
  categoryId: string;
  categoryName: string;
  categoryIcon: string;
  limitAmount: number;
  spent: number;
  remaining: number;
}

export interface RecurringItem {
  recurringId: string;
  frequency: 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  nextRunDate: string;
  active: boolean;
  template: {
    amount?: number;
    currency?: string;
    note?: string;
    splitMode?: SplitMode;
    payerId?: string;
    categoryId?: string;
    walletId?: string;
  };
  createdBy: string;
  createdAt: string;
}

export interface GroupDetail {
  group: GroupSummaryItem;
  members: GroupMember[];
  wallets: Wallet[];
  categories: Category[];
  budgets: Budget[];
  recurring: RecurringItem[];
  version: number;
}

export type ExpenseType = 'expense' | 'income' | 'transfer';
export type SplitMode = 'equal' | 'exact' | 'percent' | 'shares';

export interface Expense {
  expenseId: string;
  groupId: string;
  type: ExpenseType;
  payerId: string;
  amount: number;
  currency: string;
  fxRate: number;
  baseAmount: number;
  categoryId: string;
  walletId: string;
  note: string;
  date: string;
  createdAt: string;
  createdBy: string;
  splitMode: SplitMode | '';
  extra?: {
    toWalletId?: string;
    recurringId?: string;
  } | null;
}

export interface ExpenseSplit {
  userId: string;
  name: string;
  amountOwed: number;
}

export interface ExpenseComment {
  commentId: string;
  expenseId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface Payment {
  paymentId: string;
  groupId: string;
  fromUserId: string;
  toUserId: string;
  amount: number;
  currency: string;
  baseAmount: number;
  note: string;
  date: string;
  createdAt: string;
  createdBy: string;
}

export interface ActivityItem {
  activityId: string;
  userId: string;
  name: string;
  type: string;
  message: Record<string, any>;
  createdAt: string;
}

export interface MemberBalance {
  userId: string;
  name: string;
  paid: number;
  share: number;
  net: number;
}

export interface SettlementSuggestion {
  fromUserId: string;
  fromName: string;
  toUserId: string;
  toName: string;
  amount: number;
}

export interface CategoryTotal {
  categoryId: string;
  name: string;
  icon: string;
  color: string;
  total: number;
}

export interface TrendPoint {
  month: string;
  expense: number;
  income: number;
}

export interface GroupSummaryReport {
  group: { groupId: string; currency: string };
  month: string;
  totals: { expense: number; income: number; net: number };
  byCategory: CategoryTotal[];
  byMember: MemberBalance[];
  trend: TrendPoint[];
  nets: Record<string, number>;
  settlements: SettlementSuggestion[];
  budgets: Budget[];
  wallets: Wallet[];
  version: number;
}

export type GroupTab =
  | 'expenses'
  | 'settle'
  | 'reports'
  | 'budgets'
  | 'wallets'
  | 'activity'
  | 'members'
  | 'settings';

export interface BackendFileInfo {
  filename: string;
  name: string;
  type: 'SERVER_JS' | 'JSON';
  size: number;
  mtime: string;
  sha256: string;
}

export interface DeployHistoryEntry {
  id: string;
  timestamp: string;
  scriptId: string;
  deploymentId: string;
  versionNumber: number;
  description: string;
  webAppUrl?: string;
  filesCount: number;
  trigger: 'manual' | 'auto';
  status: 'success' | 'error';
  error?: string;
}

export interface GasStatusResponse {
  scriptId: string;
  deploymentId: string;
  autoDeploy: boolean;
  lastPushedHash: string;
  lastVersion: number | null;
  lastDeployedAt: string | null;
  lastWebAppUrl: string;
  currentHash: string;
  unsynced: boolean;
  isDeploying: boolean;
  files: BackendFileInfo[];
  history: DeployHistoryEntry[];
}

export interface GasDeploymentInfo {
  deploymentId: string;
  versionNumber: number | null;
  description: string;
  updateTime: string;
  webAppUrl: string;
  isHead: boolean;
}
