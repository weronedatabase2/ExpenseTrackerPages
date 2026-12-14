import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  ArrowRight,
  ArrowLeftRight,
  Wallet as WalletIcon,
  CreditCard,
  Banknote,
  PiggyBank,
  Folder,
  Pencil,
  Trash2,
  Archive,
  Copy,
  RefreshCw,
  Crown,
  UserPlus,
  UserMinus,
  LogOut,
  Play,
  Pause,
  Repeat,
  Tag,
  Receipt,
  Scale,
  Target,
  Activity as ActivityIcon,
  CheckCircle2,
  X,
} from 'lucide-react';
import { apiCall } from '../lib/api';
import {
  currentMonthISO,
  formatDateLabel,
  formatMoney,
  formatMonthLabel,
  formatTimeAgo,
  MONEY_CURRENCIES,
  recentMonths,
  todayISO,
} from '../lib/format';
import { Sync } from '../lib/sync';
import {
  fetchGroupBundle,
  getCachedGroupBundle,
  removeCachedGroupBundle,
  setLastOpenedGroupId,
  updateCachedGroupBundle,
} from '../lib/cache';
import type {
  ActivityItem,
  Budget,
  Category,
  Expense,
  ExpenseType,
  GroupDetail,
  GroupSummaryReport,
  GroupTab,
  GroupType,
  Payment,
  RecurringItem,
  User,
  Wallet,
  WalletType,
} from '../types';
import {
  Avatar,
  ConfirmDialog,
  EmptyState,
  Modal,
  SkeletonList,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
  useToast,
} from './UI';
import { ExpenseFormModal } from './ExpenseFormModal';
import { ExpenseDetailModal } from './ExpenseDetailModal';

const ReportsTab = React.lazy(() =>
  import('./ReportsTab').then((m) => ({ default: m.ReportsTab }))
);

interface GroupWorkspaceProps {
  groupId: string;
  activeTab: GroupTab;
  currentUser: User;
  onChangeTab: (tab: GroupTab) => void;
  onGroupLoaded?: (detail: GroupDetail) => void;
  onGroupDeleted: () => Promise<void>;
}

const WALLET_ICON: Record<WalletType, React.ReactNode> = {
  cash: <Banknote className="w-5 h-5" />,
  bank: <WalletIcon className="w-5 h-5" />,
  card: <CreditCard className="w-5 h-5" />,
  savings: <PiggyBank className="w-5 h-5" />,
  other: <Folder className="w-5 h-5" />,
};

const CATEGORY_SWATCHES = [
  '#10b981',
  '#0ea5e9',
  '#6366f1',
  '#8b5cf6',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#14b8a6',
  '#64748b',
];

function formatActivityDescription(
  item: ActivityItem,
  memberMap: Map<string, string>,
  cur: string
): string {
  const m = item.message || {};
  const who = (uid?: string) => (uid ? memberMap.get(uid) || 'a member' : 'a member');
  switch (item.type) {
    case 'group.created':
      return `created the group "${m.name || ''}"`;
    case 'group.updated':
      return 'updated group settings';
    case 'member.joined':
      return 'joined the group via invite code';
    case 'member.added':
      return `added ${who(m.userId)} to the group`;
    case 'member.removed':
      return `removed ${who(m.userId)} from the group`;
    case 'member.left':
      return 'left the group';
    case 'ownership.transferred':
      return `transferred ownership to ${who(m.toUserId)}`;
    case 'expense.added':
      return `added ${m.type === 'income' ? 'income' : 'an expense'} of ${formatMoney(
        Number(m.amount || 0),
        m.currency || cur
      )}`;
    case 'expense.updated':
      return 'edited a transaction';
    case 'expense.deleted':
      return 'deleted a transaction';
    case 'payment.recorded':
      return `recorded a settlement of ${formatMoney(
        Number(m.amount || 0),
        m.currency || cur
      )} from ${who(m.from)} to ${who(m.to)}`;
    case 'payment.deleted':
      return 'deleted a settlement record';
    case 'comment.added':
      return 'commented on a transaction';
    case 'wallet.added':
      return `created wallet "${m.name || ''}"`;
    case 'wallet.updated':
      return 'updated a wallet';
    case 'wallet.deleted':
      return 'deleted a wallet';
    case 'wallet.transfer':
      return `transferred ${formatMoney(Number(m.amount || 0), cur)} between wallets`;
    case 'budget.set':
      return `set a budget of ${formatMoney(Number(m.limit || 0), cur)} for ${m.month || ''}`;
    case 'recurring.added':
      return `scheduled a ${m.frequency || ''} recurring transaction starting ${m.nextRunDate || ''}`;
    default:
      return item.type.replace(/\./g, ' ');
  }
}

export function GroupWorkspace({
  groupId,
  activeTab,
  currentUser,
  onChangeTab,
  onGroupLoaded,
  onGroupDeleted,
}: GroupWorkspaceProps) {
  const { toast } = useToast();
  const months = useMemo(() => recentMonths(18), []);

  // Core data (hydrated immediately from persistent localStorage + RAM cache)
  const cachedInit = getCachedGroupBundle(currentUser.userId, groupId);
  const [groupDetail, setGroupDetail] = useState<GroupDetail | null>(cachedInit?.detail ?? null);
  const [expenses, setExpenses] = useState<Expense[]>(cachedInit?.expenses ?? []);
  const [payments, setPayments] = useState<Payment[]>(cachedInit?.payments ?? []);
  const [activity, setActivity] = useState<ActivityItem[]>(cachedInit?.activity ?? []);
  const [summary, setSummary] = useState<GroupSummaryReport | null>(cachedInit?.summary ?? null);
  const [budgets, setBudgets] = useState<Budget[]>(cachedInit?.budgets ?? []);

  const [loading, setLoading] = useState(!cachedInit);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [loadingBudgets, setLoadingBudgets] = useState(false);
  const [loadingPayments, setLoadingPayments] = useState(false);
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [paymentsLoaded, setPaymentsLoaded] = useState(Boolean(cachedInit?.payments));
  const [activityLoaded, setActivityLoaded] = useState(Boolean(cachedInit?.activity));
  const [error, setError] = useState('');

  // Selected months & filters
  const [reportMonth, setReportMonth] = useState(currentMonthISO());
  const [budgetMonth, setBudgetMonth] = useState(currentMonthISO());
  const [filterMonth, setFilterMonth] = useState(''); // '' = all time
  const [filterCategory, setFilterCategory] = useState('');
  const [filterPayer, setFilterPayer] = useState('');
  const [filterQuery, setFilterQuery] = useState('');

  // Expense create/edit/detail modals
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseInitialType, setExpenseInitialType] = useState<ExpenseType>('expense');
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [detailExpenseId, setDetailExpenseId] = useState<string | null>(null);

  // Payment modal
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payFrom, setPayFrom] = useState('');
  const [payTo, setPayTo] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(todayISO());
  const [payNote, setPayNote] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [deletingPaymentId, setDeletingPaymentId] = useState<string | null>(null);

  // Budget modal
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [budgetCatId, setBudgetCatId] = useState('');
  const [budgetLimit, setBudgetLimit] = useState('');
  const [budgetBusy, setBudgetBusy] = useState(false);

  // Wallet modal
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [editingWallet, setEditingWallet] = useState<Wallet | null>(null);
  const [wName, setWName] = useState('');
  const [wType, setWType] = useState<WalletType>('bank');
  const [wCurrency, setWCurrency] = useState('USD');
  const [wOpening, setWOpening] = useState('0');
  const [wBusy, setWBusy] = useState(false);
  const [confirmWalletAction, setConfirmWalletAction] = useState<{
    wallet: Wallet;
    kind: 'archive' | 'delete';
  } | null>(null);

  // Members state
  const [inviteEmail, setInviteEmail] = useState('');
  const [addingMember, setAddingMember] = useState(false);
  const [confirmRegenInvite, setConfirmRegenInvite] = useState(false);
  const [confirmMemberAction, setConfirmMemberAction] = useState<{
    userId: string;
    name: string;
    kind: 'remove' | 'transfer';
  } | null>(null);
  const [confirmLeaveOrDelete, setConfirmLeaveOrDelete] = useState<'leave' | 'delete' | null>(null);
  const [dangerBusy, setDangerBusy] = useState(false);

  // Settings: Group edit, Recurring, Categories
  const [gsName, setGsName] = useState('');
  const [gsType, setGsType] = useState<GroupType>('family');
  const [gsCurrency, setGsCurrency] = useState('USD');
  const [gsBusy, setGsBusy] = useState(false);

  const [recModalOpen, setRecModalOpen] = useState(false);
  const [recNote, setRecNote] = useState('');
  const [recAmount, setRecAmount] = useState('');
  const [recFreq, setRecFreq] = useState<RecurringItem['frequency']>('monthly');
  const [recDate, setRecDate] = useState(todayISO());
  const [recCategoryId, setRecCategoryId] = useState('');
  const [recWalletId, setRecWalletId] = useState('');
  const [recPayerId, setRecPayerId] = useState('');
  const [recBusy, setRecBusy] = useState(false);
  const [runningRecurring, setRunningRecurring] = useState(false);

  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catIcon, setCatIcon] = useState('🏷️');
  const [catColor, setCatColor] = useState('#10b981');
  const [catScope, setCatScope] = useState<'group' | 'user'>('group');
  const [catBusy, setCatBusy] = useState(false);

  const loadSeqRef = useRef(0);
  const gsDirtyRef = useRef(false);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const loadSummaryBg = useCallback(
    async (gid: string, rMonth: string, seq: number) => {
      setLoadingSummary(true);
      try {
        const sumRes = await apiCall<GroupSummaryReport>('groupSummary', {
          groupId: gid,
          month: rMonth,
        });
        if (loadSeqRef.current !== seq) return;
        setSummary(sumRes || null);
        updateCachedGroupBundle(currentUser.userId, gid, { summary: sumRes || null });
      } catch {
        // Non-blocking background summary fetch
      } finally {
        if (loadSeqRef.current === seq) setLoadingSummary(false);
      }
    },
    [currentUser.userId]
  );

  const loadPaymentsTab = useCallback(
    async (gid: string, seq: number) => {
      setLoadingPayments(true);
      try {
        const payRes = await apiCall<{ payments: Payment[] }>('listPayments', { groupId: gid });
        if (loadSeqRef.current !== seq) return;
        const rows = payRes?.payments || [];
        setPayments(rows);
        setPaymentsLoaded(true);
        updateCachedGroupBundle(currentUser.userId, gid, { payments: rows });
      } catch {
        // ignore
      } finally {
        if (loadSeqRef.current === seq) setLoadingPayments(false);
      }
    },
    [currentUser.userId]
  );

  const loadActivityTab = useCallback(
    async (gid: string, seq: number) => {
      setLoadingActivity(true);
      try {
        const actRes = await apiCall<ActivityItem[]>('listActivity', { groupId: gid, limit: 100 });
        if (loadSeqRef.current !== seq) return;
        const rows = Array.isArray(actRes) ? actRes : [];
        setActivity(rows);
        setActivityLoaded(true);
        updateCachedGroupBundle(currentUser.userId, gid, { activity: rows });
      } catch {
        // ignore
      } finally {
        if (loadSeqRef.current === seq) setLoadingActivity(false);
      }
    },
    [currentUser.userId]
  );

  const loadAll = useCallback(
    async (opts?: { silent?: boolean; repMonth?: string; budMonth?: string }) => {
      const seq = ++loadSeqRef.current;
      const rMonth = opts?.repMonth ?? reportMonth;
      const bMonth = opts?.budMonth ?? budgetMonth;
      const hasCached = Boolean(getCachedGroupBundle(currentUser.userId, groupId));
      if (!opts?.silent && !hasCached) setLoading(true);
      setError('');
      try {
        // Single-round-trip bundle: detail + expenses + summary + budgets in ONE Apps Script call
        const bundle = await fetchGroupBundle(currentUser.userId, groupId, {
          reportMonth: rMonth,
          budgetMonth: bMonth,
          limit: 300,
        });
        if (loadSeqRef.current !== seq) return;
        setGroupDetail(bundle.detail);
        setExpenses(bundle.expenses);
        if (bundle.summary !== undefined) {
          setSummary(bundle.summary);
        }
        if (bundle.budgets) {
          setBudgets(bundle.budgets);
        }
        Sync.recordVersion(groupId, bundle.detail.version);
        if (!gsDirtyRef.current) {
          setGsName(bundle.detail.group.name);
          setGsType(bundle.detail.group.type);
          setGsCurrency(bundle.detail.group.currency);
        }
        onGroupLoaded?.(bundle.detail);
        setLoading(false);

        // Only fetch summary separately if an older backend deployment used the fallback path
        if (bundle.summary === undefined) {
          void loadSummaryBg(groupId, rMonth, seq);
        }
        if (activeTabRef.current === 'settle') {
          void loadPaymentsTab(groupId, seq);
        } else {
          setPaymentsLoaded(false);
        }
        if (activeTabRef.current === 'activity') {
          void loadActivityTab(groupId, seq);
        } else {
          setActivityLoaded(false);
        }
      } catch (err: any) {
        if (loadSeqRef.current !== seq) return;
        if (err?.code === 'FORBIDDEN' || err?.code === 'NOT_FOUND') {
          removeCachedGroupBundle(currentUser.userId, groupId);
          toast('You no longer have access to this group.', 'info');
          void onGroupDeleted();
          return;
        }
        setError(err?.message || 'Failed to load group.');
        setLoading(false);
      }
    },
    [
      currentUser.userId,
      groupId,
      reportMonth,
      budgetMonth,
      onGroupLoaded,
      loadSummaryBg,
      loadPaymentsTab,
      loadActivityTab,
    ]
  );

  // Initial load on groupId change (hydrate instantly from persistent cache if available)
  useEffect(() => {
    setLastOpenedGroupId(currentUser.userId, groupId);
    const cached = getCachedGroupBundle(currentUser.userId, groupId);
    setGroupDetail(cached?.detail ?? null);
    setExpenses(cached?.expenses ?? []);
    setPayments(cached?.payments ?? []);
    setActivity(cached?.activity ?? []);
    setSummary(cached?.summary ?? null);
    setBudgets(cached?.budgets ?? []);
    setPaymentsLoaded(Boolean(cached?.payments));
    setActivityLoaded(Boolean(cached?.activity));
    setLoading(!cached);
    setFilterMonth('');
    setFilterCategory('');
    setFilterPayer('');
    setFilterQuery('');
    gsDirtyRef.current = false;
    if (cached?.detail) {
      setGsName(cached.detail.group.name);
      setGsType(cached.detail.group.type);
      setGsCurrency(cached.detail.group.currency);
      onGroupLoaded?.(cached.detail);
    }
    void loadAll({ silent: Boolean(cached) });
  }, [groupId]);

  // Lazy-load payments or activity only when the user opens those tabs
  useEffect(() => {
    if (!groupDetail) return;
    if (activeTab === 'settle' && !paymentsLoaded && !loadingPayments) {
      void loadPaymentsTab(groupId, loadSeqRef.current);
    } else if (activeTab === 'activity' && !activityLoaded && !loadingActivity) {
      void loadActivityTab(groupId, loadSeqRef.current);
    }
  }, [
    activeTab,
    groupId,
    groupDetail,
    paymentsLoaded,
    loadingPayments,
    activityLoaded,
    loadingActivity,
    loadPaymentsTab,
    loadActivityTab,
  ]);

  // Ensure the active group is subscribed as soon as its syncSecret is loaded
  // (App.tsx keeps all user groups subscribed across navigation)
  useEffect(() => {
    const secret = groupDetail?.group?.syncSecret;
    if (!secret) return;
    Sync.follow(groupId, secret);
  }, [groupId, groupDetail?.group?.syncSecret]);

  // Reload on real-time change events from other users / tabs
  useEffect(() => {
    let timer: number | null = null;
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail?.groupId !== groupId) return;
      if (detail?.action === 'group.deleted') {
        removeCachedGroupBundle(currentUser.userId, groupId);
        toast('This group was deleted by its owner.', 'info');
        void onGroupDeleted();
        return;
      }
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void loadAll({ silent: true });
      }, 300);
    };
    window.addEventListener('ss:change', onChange);
    return () => {
      window.removeEventListener('ss:change', onChange);
      if (timer) window.clearTimeout(timer);
    };
  }, [groupId, currentUser.userId, loadAll, onGroupDeleted, toast]);

  // Report month switch
  async function handleChangeReportMonth(nextMonth: string) {
    setReportMonth(nextMonth);
    setLoadingSummary(true);
    try {
      const sum = await apiCall<GroupSummaryReport>('groupSummary', {
        groupId,
        month: nextMonth,
      });
      setSummary(sum);
    } catch (err: any) {
      toast(err?.message || 'Could not load report for that month.', 'error');
    } finally {
      setLoadingSummary(false);
    }
  }

  // Budget month switch
  async function handleChangeBudgetMonth(nextMonth: string) {
    setBudgetMonth(nextMonth);
    setLoadingBudgets(true);
    try {
      const rows = await apiCall<Budget[]>('listBudgets', { groupId, month: nextMonth });
      setBudgets(Array.isArray(rows) ? rows : []);
    } catch (err: any) {
      toast(err?.message || 'Could not load budgets.', 'error');
    } finally {
      setLoadingBudgets(false);
    }
  }

  // Lookup maps
  const memberMap = useMemo(() => {
    const m = new Map<string, string>();
    groupDetail?.members.forEach((u) => m.set(u.userId, u.name));
    return m;
  }, [groupDetail]);

  const categoryMap = useMemo(() => {
    const m = new Map<string, Category>();
    groupDetail?.categories.forEach((c) => m.set(c.categoryId, c));
    return m;
  }, [groupDetail]);

  const walletMap = useMemo(() => {
    const m = new Map<string, Wallet>();
    groupDetail?.wallets.forEach((w) => m.set(w.walletId, w));
    return m;
  }, [groupDetail]);

  // Filtered expenses grouped by date
  const filteredExpenses = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return expenses.filter((e) => {
      if (filterMonth && e.date.slice(0, 7) !== filterMonth) return false;
      if (filterCategory && e.categoryId !== filterCategory) return false;
      if (filterPayer && e.payerId !== filterPayer) return false;
      if (q) {
        const cat = categoryMap.get(e.categoryId)?.name.toLowerCase() || '';
        const payer = (memberMap.get(e.payerId) || '').toLowerCase();
        const note = (e.note || '').toLowerCase();
        if (!note.includes(q) && !cat.includes(q) && !payer.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, filterMonth, filterCategory, filterPayer, filterQuery, categoryMap, memberMap]);

  const groupedExpenses = useMemo(() => {
    const groups: Array<{ date: string; items: Expense[] }> = [];
    for (const e of filteredExpenses) {
      const d = e.date.slice(0, 10);
      const last = groups[groups.length - 1];
      if (last && last.date === d) {
        last.items.push(e);
      } else {
        groups.push({ date: d, items: [e] });
      }
    }
    return groups;
  }, [filteredExpenses]);

  const filteredTotals = useMemo(() => {
    let spent = 0;
    let income = 0;
    for (const e of filteredExpenses) {
      if (e.type === 'expense') spent += Number(e.baseAmount || 0);
      else if (e.type === 'income') income += Number(e.baseAmount || 0);
    }
    return { spent, income, net: income - spent };
  }, [filteredExpenses]);

  // Action handlers
  function openPaymentModal(fromId?: string, toId?: string, amount?: number) {
    if (!groupDetail) return;
    const members = groupDetail.members;
    const defaultFrom = fromId || currentUser.userId;
    const defaultTo =
      toId || members.find((m) => m.userId !== defaultFrom)?.userId || '';
    setPayFrom(defaultFrom);
    setPayTo(defaultTo);
    setPayAmount(amount ? String(Number(amount.toFixed(2))) : '');
    setPayDate(todayISO());
    setPayNote('');
    setPayModalOpen(true);
  }

  async function handleRecordPayment(ev: React.FormEvent) {
    ev.preventDefault();
    if (!groupDetail) return;
    setPayBusy(true);
    try {
      await apiCall('recordPayment', {
        groupId,
        fromUserId: payFrom,
        toUserId: payTo,
        amount: Number(payAmount),
        currency: groupDetail.group.currency,
        date: payDate,
        note: payNote.trim(),
      });
      toast('Settlement recorded', 'success');
      Sync.publish(groupId, { action: 'payment.recorded' }, currentUser.name);
      setPayModalOpen(false);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not record payment', 'error');
    } finally {
      setPayBusy(false);
    }
  }

  async function handleDeletePayment() {
    if (!deletingPaymentId) return;
    try {
      await apiCall('deletePayment', { paymentId: deletingPaymentId });
      toast('Settlement deleted', 'success');
      Sync.publish(groupId, { action: 'payment.deleted' }, currentUser.name);
      setDeletingPaymentId(null);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not delete settlement', 'error');
    }
  }

  async function handleSaveBudget(ev: React.FormEvent) {
    ev.preventDefault();
    setBudgetBusy(true);
    try {
      await apiCall('setBudget', {
        groupId,
        month: budgetMonth,
        categoryId: budgetCatId,
        limitAmount: Number(budgetLimit),
      });
      toast('Budget saved', 'success');
      Sync.publish(groupId, { action: 'budget.set' }, currentUser.name);
      setBudgetModalOpen(false);
      setBudgetLimit('');
      await loadAll({ silent: true, budMonth: budgetMonth });
    } catch (err: any) {
      toast(err?.message || 'Could not save budget', 'error');
    } finally {
      setBudgetBusy(false);
    }
  }

  async function handleDeleteBudget(budgetId: string) {
    try {
      await apiCall('deleteBudget', { budgetId });
      toast('Budget removed', 'success');
      Sync.publish(groupId, { action: 'budget.deleted' }, currentUser.name);
      await loadAll({ silent: true, budMonth: budgetMonth });
    } catch (err: any) {
      toast(err?.message || 'Could not remove budget', 'error');
    }
  }

  function openWalletModal(wallet?: Wallet) {
    if (wallet) {
      setEditingWallet(wallet);
      setWName(wallet.name);
      setWType(wallet.type);
      setWCurrency(wallet.currency);
      setWOpening(String(wallet.openingBalance));
    } else {
      setEditingWallet(null);
      setWName('');
      setWType('bank');
      setWCurrency(groupDetail?.group.currency || 'USD');
      setWOpening('0');
    }
    setWalletModalOpen(true);
  }

  async function handleSaveWallet(ev: React.FormEvent) {
    ev.preventDefault();
    setWBusy(true);
    try {
      if (editingWallet) {
        await apiCall('updateWallet', {
          walletId: editingWallet.walletId,
          name: wName.trim(),
          type: wType,
          currency: wCurrency,
          openingBalance: Number(wOpening || 0),
        });
        toast('Wallet updated', 'success');
      } else {
        await apiCall('addWallet', {
          groupId,
          name: wName.trim(),
          type: wType,
          currency: wCurrency,
          openingBalance: Number(wOpening || 0),
        });
        toast('Wallet created', 'success');
      }
      Sync.publish(groupId, { action: 'wallet.changed' }, currentUser.name);
      setWalletModalOpen(false);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not save wallet', 'error');
    } finally {
      setWBusy(false);
    }
  }

  async function handleConfirmWalletAction() {
    if (!confirmWalletAction) return;
    try {
      if (confirmWalletAction.kind === 'archive') {
        await apiCall('updateWallet', {
          walletId: confirmWalletAction.wallet.walletId,
          archived: true,
        });
        toast('Wallet archived', 'success');
      } else {
        await apiCall('deleteWallet', {
          walletId: confirmWalletAction.wallet.walletId,
        });
        toast('Wallet deleted', 'success');
      }
      Sync.publish(groupId, { action: 'wallet.changed' }, currentUser.name);
      setConfirmWalletAction(null);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Action failed', 'error');
      setConfirmWalletAction(null);
    }
  }

  async function handleAddMember(ev: React.FormEvent) {
    ev.preventDefault();
    setAddingMember(true);
    try {
      await apiCall('addMemberByEmail', { groupId, email: inviteEmail.trim() });
      setInviteEmail('');
      toast('Member added to group', 'success');
      Sync.publish(groupId, { action: 'member.added' }, currentUser.name);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not add member', 'error');
    } finally {
      setAddingMember(false);
    }
  }

  async function handleRegenerateInvite() {
    const prevSecret = groupDetail?.group?.syncSecret;
    try {
      const res = await apiCall<{ inviteCode: string; syncSecret?: string }>('regenerateInvite', {
        groupId,
      });
      toast('New invite code generated', 'success');
      // Notify currently connected peers on the previous channel so they refresh and pick up the new secret
      if (prevSecret) {
        Sync.publish(groupId, { action: 'group.invite_reset' }, currentUser.name, prevSecret);
      }
      if (res?.syncSecret) {
        Sync.follow(groupId, res.syncSecret);
      }
      setConfirmRegenInvite(false);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not regenerate code', 'error');
    }
  }

  async function handleConfirmMemberAction() {
    if (!confirmMemberAction) return;
    try {
      if (confirmMemberAction.kind === 'remove') {
        await apiCall('removeMember', {
          groupId,
          userId: confirmMemberAction.userId,
        });
        toast(`Removed ${confirmMemberAction.name}`, 'success');
        Sync.publish(groupId, { action: 'member.removed' }, currentUser.name);
      } else {
        await apiCall('transferOwnership', {
          groupId,
          userId: confirmMemberAction.userId,
          newOwnerId: confirmMemberAction.userId,
        });
        toast(`Ownership transferred to ${confirmMemberAction.name}`, 'success');
        Sync.publish(groupId, { action: 'ownership.transferred' }, currentUser.name);
      }
      setConfirmMemberAction(null);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Action failed', 'error');
      setConfirmMemberAction(null);
    }
  }

  async function handleConfirmLeaveOrDelete() {
    if (!confirmLeaveOrDelete) return;
    setDangerBusy(true);
    try {
      if (confirmLeaveOrDelete === 'leave') {
        await apiCall('leaveGroup', { groupId });
        Sync.publish(groupId, { action: 'member.left' }, currentUser.name);
        toast('You left the group', 'info');
      } else {
        await apiCall('deleteGroup', { groupId });
        Sync.publish(groupId, { action: 'group.deleted' }, currentUser.name);
        toast('Group permanently deleted', 'success');
      }
      Sync.unfollow(groupId);
      removeCachedGroupBundle(currentUser.userId, groupId);
      setConfirmLeaveOrDelete(null);
      await onGroupDeleted();
    } catch (err: any) {
      toast(err?.message || 'Could not complete request', 'error');
      setConfirmLeaveOrDelete(null);
    } finally {
      setDangerBusy(false);
    }
  }

  async function handleUpdateGroup(ev: React.FormEvent) {
    ev.preventDefault();
    setGsBusy(true);
    try {
      await apiCall('updateGroup', {
        groupId,
        name: gsName.trim(),
        type: gsType,
        currency: gsCurrency,
      });
      gsDirtyRef.current = false;
      toast('Group settings saved', 'success');
      Sync.publish(groupId, { action: 'group.updated' }, currentUser.name);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not update group', 'error');
    } finally {
      setGsBusy(false);
    }
  }

  async function handleAddRecurring(ev: React.FormEvent) {
    ev.preventDefault();
    if (!groupDetail) return;
    setRecBusy(true);
    try {
      await apiCall('addRecurring', {
        groupId,
        frequency: recFreq,
        nextRunDate: recDate,
        template: {
          amount: Number(recAmount),
          currency: groupDetail.group.currency,
          note: recNote.trim() || 'Recurring expense',
          categoryId: recCategoryId,
          walletId: recWalletId,
          payerId: recPayerId || currentUser.userId,
          splitMode: 'equal',
        },
      });
      toast('Recurring rule created', 'success');
      Sync.publish(groupId, { action: 'recurring.added' }, currentUser.name);
      setRecModalOpen(false);
      setRecNote('');
      setRecAmount('');
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not save recurring rule', 'error');
    } finally {
      setRecBusy(false);
    }
  }

  async function handleToggleRecurring(recurringId: string) {
    try {
      await apiCall('toggleRecurring', { recurringId });
      Sync.publish(groupId, { action: 'recurring.updated' }, currentUser.name);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not update rule', 'error');
    }
  }

  async function handleDeleteRecurring(recurringId: string) {
    try {
      await apiCall('deleteRecurring', { recurringId });
      toast('Recurring rule removed', 'success');
      Sync.publish(groupId, { action: 'recurring.deleted' }, currentUser.name);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not delete rule', 'error');
    }
  }

  async function handleRunDueRecurring() {
    setRunningRecurring(true);
    try {
      const res = await apiCall<{ created: number }>('processRecurring', { groupId });
      const count = res?.created || 0;
      toast(
        count > 0
          ? `Created ${count} due recurring ${count === 1 ? 'expense' : 'expenses'}`
          : 'No recurring expenses are due today',
        count > 0 ? 'success' : 'info'
      );
      if (count > 0) {
        Sync.publish(groupId, { action: 'expense.changed' }, currentUser.name);
        await loadAll({ silent: true });
      }
    } catch (err: any) {
      toast(err?.message || 'Could not run recurring expenses', 'error');
    } finally {
      setRunningRecurring(false);
    }
  }

  async function handleAddCategory(ev: React.FormEvent) {
    ev.preventDefault();
    setCatBusy(true);
    try {
      await apiCall('addCategory', {
        name: catName.trim(),
        icon: catIcon.trim() || '🏷️',
        color: catColor,
        scope: catScope,
        groupId: catScope === 'group' ? groupId : undefined,
      });
      toast('Category created', 'success');
      if (catScope === 'group') {
        Sync.publish(groupId, { action: 'category.changed' }, currentUser.name);
      }
      setCatModalOpen(false);
      setCatName('');
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not add category', 'error');
    } finally {
      setCatBusy(false);
    }
  }

  async function handleDeleteCategory(categoryId: string) {
    try {
      await apiCall('deleteCategory', { categoryId });
      toast('Category deleted', 'success');
      Sync.publish(groupId, { action: 'category.changed' }, currentUser.name);
      await loadAll({ silent: true });
    } catch (err: any) {
      toast(err?.message || 'Could not delete category', 'error');
    }
  }

  function handleCopyInvite(code: string) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(code).then(
        () => toast(`Invite code ${code} copied`, 'success'),
        () => toast(`Invite code: ${code}`, 'info')
      );
    } else {
      toast(`Invite code: ${code}`, 'info');
    }
  }

  if (loading && !groupDetail) {
    return (
      <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
        <SkeletonList rows={6} />
      </div>
    );
  }

  if (error && !groupDetail) {
    return (
      <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
        <EmptyState
          icon={<RefreshCw className="w-5 h-5" />}
          title="Could not load this group"
          description={error}
          action={
            <button type="button" onClick={() => void loadAll()} className={primaryBtnCls}>
              Retry
            </button>
          }
        />
      </div>
    );
  }

  if (!groupDetail) return null;

  const cur = groupDetail.group.currency;
  const isOwner = groupDetail.group.isOwner;
  const hasFilters = Boolean(filterMonth || filterCategory || filterPayer || filterQuery);
  const myNet = summary?.nets?.[currentUser.userId] ?? 0;

  return (
    <div className="space-y-6">
      {/* Group Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-neutral-300">
            <span className="capitalize">{groupDetail.group.type}</span>
            <span>·</span>
            <span className="font-mono">{cur}</span>
            <span>·</span>
            <span>
              {groupDetail.members.length}{' '}
              {groupDetail.members.length === 1 ? 'member' : 'members'}
            </span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white truncate mt-0.5">
            {groupDetail.group.name}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll({ silent: true })}
            aria-label="Refresh group data"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border-[1.5px] border-slate-300 dark:border-neutral-700 bg-white dark:bg-[#171717] text-slate-800 dark:text-neutral-100 hover:bg-slate-100 dark:hover:bg-[#242424] shadow-2xs transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          {activeTab === 'wallets' ? (
            <button
              type="button"
              onClick={() => openWalletModal()}
              className={primaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              New wallet
            </button>
          ) : activeTab === 'budgets' ? (
            <button
              type="button"
              onClick={() => {
                setBudgetCatId('');
                setBudgetLimit('');
                setBudgetModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Set budget
            </button>
          ) : activeTab === 'settle' ? (
            <button
              type="button"
              onClick={() => openPaymentModal()}
              className={primaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Record payment
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setEditingExpense(null);
                setExpenseInitialType('expense');
                setExpenseModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Add expense
            </button>
          )}
        </div>
      </div>

      {/* ===================== TAB: EXPENSES ===================== */}
      {activeTab === 'expenses' && (
        <div className="space-y-5">
          {/* Compact KPI summary strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                {filterMonth ? `Spent (${formatMonthLabel(filterMonth)})` : 'Total spent'}
              </div>
              <div className="font-mono tabular-nums text-xl font-bold text-slate-950 dark:text-white mt-1">
                {formatMoney(filteredTotals.spent, cur)}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                Income logged
              </div>
              <div className="font-mono tabular-nums text-xl font-bold text-emerald-700 dark:text-emerald-400 mt-1">
                {formatMoney(filteredTotals.income, cur)}
              </div>
            </div>
            <div
              role="button"
              tabIndex={0}
              onClick={() => onChangeTab('settle')}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') onChangeTab('settle');
              }}
              className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 hover:border-emerald-600 dark:hover:border-emerald-400 rounded-2xl p-4 shadow-xs cursor-pointer transition-colors"
            >
              <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                Your net balance
              </div>
              <div
                className={`font-mono tabular-nums text-xl font-bold mt-1 ${
                  !summary && loadingSummary
                    ? 'text-slate-400 dark:text-neutral-500'
                    : myNet > 0.005
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : myNet < -0.005
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-950 dark:text-white'
                }`}
              >
                {!summary && loadingSummary
                  ? '…'
                  : `${myNet > 0.005 ? '+' : ''}${formatMoney(myNet, cur)}`}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                Entries shown
              </div>
              <div className="font-mono tabular-nums text-xl font-bold text-slate-950 dark:text-white mt-1">
                {filteredExpenses.length}
              </div>
            </div>
          </div>

          {/* Filter bar */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-3.5 shadow-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
              <div className="lg:col-span-4 relative">
                <Search className="w-4 h-4 text-slate-600 dark:text-neutral-300 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Search note, category, payer…"
                  className={`${inputCls} pl-10`}
                />
              </div>
              <div className="lg:col-span-3">
                <select
                  aria-label="Filter by month"
                  value={filterMonth}
                  onChange={(e) => setFilterMonth(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All time</option>
                  {months.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-3">
                <select
                  aria-label="Filter by category"
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All categories</option>
                  {groupDetail.categories.map((c) => (
                    <option key={c.categoryId} value={c.categoryId}>
                      {c.icon} {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-2 flex gap-2">
                <select
                  aria-label="Filter by payer"
                  value={filterPayer}
                  onChange={(e) => setFilterPayer(e.target.value)}
                  className={inputCls}
                >
                  <option value="">Anyone</option>
                  {groupDetail.members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </select>
                {hasFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterMonth('');
                      setFilterCategory('');
                      setFilterPayer('');
                      setFilterQuery('');
                    }}
                    aria-label="Clear filters"
                    className="min-w-[44px] min-h-[44px] rounded-xl border-[1.5px] border-slate-300 dark:border-neutral-600 bg-slate-50 dark:bg-[#171717] flex items-center justify-center text-slate-700 dark:text-neutral-200 hover:text-slate-950 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-[#242424] shrink-0 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Transaction list */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
            {groupedExpenses.length === 0 ? (
              <EmptyState
                icon={<Receipt className="w-5 h-5" />}
                title={hasFilters ? 'No matching transactions' : 'No transactions yet'}
                description={
                  hasFilters
                    ? 'Try clearing one of your filters or switching to All time.'
                    : 'Log your first shared expense, income entry, or wallet transfer.'
                }
                action={
                  !hasFilters ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingExpense(null);
                        setExpenseInitialType('expense');
                        setExpenseModalOpen(true);
                      }}
                      className={primaryBtnCls}
                    >
                      <Plus className="w-4 h-4" />
                      Add first expense
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div>
                {groupedExpenses.map((grp) => (
                  <div key={grp.date}>
                    <div className="px-4 sm:px-5 py-2 bg-slate-100 dark:bg-[#080808] border-y first:border-t-0 border-slate-200 dark:border-neutral-800 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-neutral-200">
                      <span>{formatDateLabel(grp.date)}</span>
                      <span className="font-mono tabular-nums font-medium text-slate-600 dark:text-neutral-300">{grp.date}</span>
                    </div>
                    <div className="divide-y divide-slate-200 dark:divide-neutral-800">
                      {grp.items.map((e) => {
                        const cat = categoryMap.get(e.categoryId);
                        const payer = memberMap.get(e.payerId) || 'Member';
                        const wallet = walletMap.get(e.walletId);
                        const toWallet = e.extra?.toWalletId
                          ? walletMap.get(e.extra.toWalletId)
                          : null;

                        const title =
                          e.note ||
                          (e.type === 'transfer'
                            ? `${wallet?.name || 'Wallet'} → ${toWallet?.name || 'Wallet'}`
                            : cat?.name || (e.type === 'income' ? 'Income' : 'Expense'));

                        const subtitleParts: string[] = [];
                        if (e.type === 'transfer') {
                          subtitleParts.push(
                            `${wallet?.name || 'Wallet'} → ${toWallet?.name || 'Wallet'}`
                          );
                        } else {
                          subtitleParts.push(
                            e.type === 'income' ? `Logged by ${payer}` : `Paid by ${payer}`
                          );
                          if (wallet) subtitleParts.push(wallet.name);
                          if (e.type === 'expense' && e.splitMode) {
                            subtitleParts.push(`Split ${e.splitMode}`);
                          }
                        }

                        return (
                          <button
                            key={e.expenseId}
                            type="button"
                            onClick={() => setDetailExpenseId(e.expenseId)}
                            className="w-full text-left px-4 sm:px-5 py-3.5 flex items-center gap-3.5 hover:bg-slate-100/80 dark:hover:bg-[#1a1a1a] transition-colors focus-visible:outline-none focus-visible:bg-slate-100 dark:focus-visible:bg-[#1a1a1a]"
                          >
                            <div
                              className="w-10 h-10 rounded-xl border border-slate-300/60 dark:border-neutral-700/60 flex items-center justify-center text-base shrink-0"
                              style={{
                                backgroundColor:
                                  e.type === 'transfer'
                                    ? 'rgba(100,116,139,0.18)'
                                    : `${cat?.color || '#10b981'}28`,
                              }}
                            >
                              {e.type === 'transfer' ? (
                                <ArrowLeftRight className="w-4 h-4 text-slate-700 dark:text-neutral-200" />
                              ) : (
                                cat?.icon || '📦'
                              )}
                            </div>

                            <div className="flex-1 min-w-0">
                              <div className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                                {title}
                              </div>
                              <div className="text-xs font-medium text-slate-600 dark:text-neutral-300 truncate mt-0.5">
                                {subtitleParts.join(' · ')}
                              </div>
                            </div>

                            <div className="text-right shrink-0">
                              <div
                                className={`font-mono tabular-nums text-sm font-bold ${
                                  e.type === 'income'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : e.type === 'transfer'
                                      ? 'text-slate-700 dark:text-neutral-300'
                                      : 'text-slate-950 dark:text-white'
                                }`}
                              >
                                {e.type === 'income' ? '+' : e.type === 'expense' ? '-' : ''}
                                {formatMoney(e.baseAmount, cur)}
                              </div>
                              {e.currency !== cur && (
                                <div className="font-mono tabular-nums text-[11px] font-medium text-slate-500 dark:text-neutral-400 mt-0.5">
                                  {formatMoney(e.amount, e.currency)}
                                </div>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== TAB: SETTLE UP ===================== */}
      {activeTab === 'settle' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Net Balances */}
            <div className="lg:col-span-6 bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808]">
                <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                  All-time member balances
                </h2>
                <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5">
                  Includes all split expenses and recorded settlements.
                </p>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-neutral-800">
                {groupDetail.members.map((m) => {
                  const net = summary?.nets?.[m.userId] ?? 0;
                  const isMe = m.userId === currentUser.userId;
                  return (
                    <div
                      key={m.userId}
                      className="px-5 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar name={m.name} size="md" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                            {m.name}
                            {isMe && (
                              <span className="text-xs font-medium text-slate-500 dark:text-neutral-400 ml-1.5">
                                (you)
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-slate-600 dark:text-neutral-300">
                            {net > 0.005
                              ? 'Gets back'
                              : net < -0.005
                                ? 'Owes the group'
                                : 'All settled up'}
                          </div>
                        </div>
                      </div>
                      <div
                        className={`font-mono tabular-nums text-sm font-bold shrink-0 ${
                          net > 0.005
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : net < -0.005
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-600 dark:text-neutral-300'
                        }`}
                      >
                        {net > 0.005 ? '+' : ''}
                        {formatMoney(net, cur)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Suggested Simplified Settlements */}
            <div className="lg:col-span-6 bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808]">
                <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                  Suggested settlements
                </h2>
                <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5">
                  Minimum transfers needed to bring everyone to zero.
                </p>
              </div>
              {!summary?.settlements || summary.settlements.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />}
                  title="Everyone is settled up"
                  description="No outstanding balances remain in this group."
                />
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-neutral-800">
                  {summary.settlements.map((s, idx) => (
                    <div
                      key={`${s.fromUserId}-${s.toUserId}-${idx}`}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 text-sm">
                        <span className="font-semibold text-slate-950 dark:text-white truncate">
                          {s.fromName}
                        </span>
                        <ArrowRight className="w-4 h-4 text-slate-500 dark:text-neutral-400 shrink-0" />
                        <span className="font-semibold text-slate-950 dark:text-white truncate">
                          {s.toName}
                        </span>
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <span className="font-mono tabular-nums text-sm font-bold text-slate-950 dark:text-white">
                          {formatMoney(s.amount, cur)}
                        </span>
                        <button
                          type="button"
                          onClick={() => openPaymentModal(s.fromUserId, s.toUserId, s.amount)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-2xs transition-colors whitespace-nowrap"
                        >
                          Mark paid
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Settlement History */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808] flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                Settlement history
              </h2>
              <span className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                {payments.length} {payments.length === 1 ? 'record' : 'records'}
              </span>
            </div>
            {loadingPayments && payments.length === 0 ? (
              <SkeletonList rows={3} />
            ) : payments.length === 0 ? (
              <EmptyState
                icon={<Scale className="w-5 h-5" />}
                title="No settlements recorded yet"
                description="When someone pays back a balance, record it here to keep everyone's net accurate."
              />
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-neutral-800">
                {payments.map((p) => {
                  const canDelete =
                    p.createdBy === currentUser.userId || isOwner;
                  return (
                    <div
                      key={p.paymentId}
                      className="px-5 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-950 dark:text-white flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold">
                            {memberMap.get(p.fromUserId) || 'Member'}
                          </span>
                          <span className="text-slate-600 dark:text-neutral-300">paid</span>
                          <span className="font-semibold">
                            {memberMap.get(p.toUserId) || 'Member'}
                          </span>
                        </div>
                        <div className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5">
                          {formatDateLabel(p.date)}
                          {p.note ? ` · ${p.note}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono tabular-nums text-sm font-bold text-emerald-700 dark:text-emerald-400">
                          {formatMoney(p.baseAmount, cur)}
                        </span>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => setDeletingPaymentId(p.paymentId)}
                            aria-label="Delete settlement"
                            className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] flex items-center justify-center text-slate-600 dark:text-neutral-300 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== TAB: REPORTS ===================== */}
      {activeTab === 'reports' && (
        <React.Suspense
          fallback={
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
              <SkeletonList rows={5} />
            </div>
          }
        >
          <ReportsTab
            groupId={groupId}
            currentUser={currentUser}
            summary={summary}
            selectedMonth={reportMonth}
            loading={loadingSummary}
            onChangeMonth={handleChangeReportMonth}
          />
        </React.Suspense>
      )}

      {/* ===================== TAB: BUDGETS ===================== */}
      {activeTab === 'budgets' && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                Monthly budgets
              </h2>
              <p className="text-xs font-medium text-slate-600 dark:text-neutral-300">
                Set an overall spending cap or per-category targets for any month.
              </p>
            </div>
            <select
              aria-label="Budget month"
              value={budgetMonth}
              onChange={(e) => void handleChangeBudgetMonth(e.target.value)}
              className={`${inputCls} sm:w-52`}
            >
              {months.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {loadingBudgets ? (
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
              <SkeletonList rows={3} />
            </div>
          ) : budgets.length === 0 ? (
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
              <EmptyState
                icon={<Target className="w-5 h-5" />}
                title={`No budgets set for ${formatMonthLabel(budgetMonth)}`}
                description="Create an Overall group cap or individual category budgets to track spending pace."
                action={
                  <button
                    type="button"
                    onClick={() => {
                      setBudgetCatId('');
                      setBudgetLimit('');
                      setBudgetModalOpen(true);
                    }}
                    className={primaryBtnCls}
                  >
                    <Plus className="w-4 h-4" />
                    Set a budget
                  </button>
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {budgets.map((b) => {
                const pct =
                  b.limitAmount > 0 ? Math.round((b.spent / b.limitAmount) * 100) : 0;
                const over = b.remaining < 0;
                const warn = !over && pct >= 80;
                return (
                  <div
                    key={b.budgetId}
                    className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs space-y-3.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-[#171717] border border-slate-300/70 dark:border-neutral-700 flex items-center justify-center text-lg shrink-0">
                          {b.categoryIcon || '🎯'}
                        </span>
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-950 dark:text-white truncate">
                            {b.categoryName}
                          </h3>
                          <p
                            className={`text-xs font-semibold mt-0.5 ${
                              over
                                ? 'text-rose-600 dark:text-rose-400'
                                : warn
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {over
                              ? `Over by ${formatMoney(Math.abs(b.remaining), cur)}`
                              : `${formatMoney(b.remaining, cur)} remaining`}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setBudgetCatId(b.categoryId);
                            setBudgetLimit(String(b.limitAmount));
                            setBudgetModalOpen(true);
                          }}
                          aria-label={`Edit ${b.categoryName} budget`}
                          className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] flex items-center justify-center text-slate-700 dark:text-neutral-200 hover:text-slate-950 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-[#242424] transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBudget(b.budgetId)}
                          aria-label={`Delete ${b.categoryName} budget`}
                          className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] flex items-center justify-center text-slate-700 dark:text-neutral-200 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="h-2.5 rounded-full bg-slate-200 dark:bg-neutral-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          over
                            ? 'bg-rose-500'
                            : warn
                              ? 'bg-amber-500'
                              : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-neutral-200 font-mono tabular-nums">
                      <span>Spent: {formatMoney(b.spent, cur)}</span>
                      <span>
                        {pct}% of {formatMoney(b.limitAmount, cur)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ===================== TAB: WALLETS ===================== */}
      {activeTab === 'wallets' && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                Group wallets &amp; accounts
              </h2>
              <p className="text-xs font-medium text-slate-600 dark:text-neutral-300">
                Live balances combine opening balance, income, expenses, and transfers.
              </p>
            </div>
            {groupDetail.wallets.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  setEditingExpense(null);
                  setExpenseInitialType('transfer');
                  setExpenseModalOpen(true);
                }}
                className={secondaryBtnCls}
              >
                <ArrowLeftRight className="w-4 h-4" />
                Transfer between wallets
              </button>
            )}
          </div>

          {groupDetail.wallets.length === 0 ? (
            <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
              <EmptyState
                icon={<WalletIcon className="w-5 h-5" />}
                title="No active wallets"
                description="Add a shared cash pot, bank account, or travel card to track balances."
                action={
                  <button
                    type="button"
                    onClick={() => openWalletModal()}
                    className={primaryBtnCls}
                  >
                    <Plus className="w-4 h-4" />
                    Add wallet
                  </button>
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {groupDetail.wallets.map((w) => (
                <div
                  key={w.walletId}
                  className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-[#171717] border border-slate-300/80 dark:border-neutral-700 text-slate-800 dark:text-neutral-100 flex items-center justify-center shrink-0">
                        {WALLET_ICON[w.type] || WALLET_ICON.other}
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-display text-base font-bold text-slate-950 dark:text-white truncate">
                          {w.name}
                        </h3>
                        <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 capitalize">
                          {w.type} · {w.currency}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                      Current balance
                    </div>
                    <div
                      className={`font-mono tabular-nums text-2xl font-bold mt-0.5 ${
                        w.balance < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-950 dark:text-white'
                      }`}
                    >
                      {formatMoney(w.balance, w.currency)}
                    </div>
                    <div className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-1 font-mono tabular-nums">
                      Opening: {formatMoney(w.openingBalance, w.currency)}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200 dark:border-neutral-800 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openWalletModal(w)}
                      className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] text-xs font-semibold text-slate-800 dark:text-neutral-100 hover:bg-slate-200 dark:hover:bg-[#242424] inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmWalletAction({ wallet: w, kind: 'archive' })}
                      className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] text-xs font-semibold text-slate-800 dark:text-neutral-100 hover:bg-slate-200 dark:hover:bg-[#242424] inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      Archive
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmWalletAction({ wallet: w, kind: 'delete' })}
                      className="min-h-[38px] px-3 rounded-lg border border-rose-300 dark:border-rose-700/80 bg-rose-50/70 dark:bg-rose-950/40 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 inline-flex items-center gap-1.5 ml-auto transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================== TAB: ACTIVITY ===================== */}
      {activeTab === 'activity' && (
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808]">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              Group activity
            </h2>
          </div>
          {loadingActivity && activity.length === 0 ? (
            <SkeletonList rows={4} />
          ) : activity.length === 0 ? (
            <EmptyState
              icon={<ActivityIcon className="w-5 h-5" />}
              title="No activity yet"
              description="Expenses, settlements, budget updates, and membership changes appear here."
            />
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-neutral-800">
              {activity.map((item) => (
                <div
                  key={item.activityId}
                  className="px-5 py-3.5 flex items-start gap-3.5"
                >
                  <Avatar name={item.name} size="sm" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-slate-800 dark:text-neutral-200 leading-snug">
                      <span className="font-bold text-slate-950 dark:text-white">
                        {item.name}
                      </span>{' '}
                      {formatActivityDescription(item, memberMap, cur)}
                    </p>
                    <p className="text-xs font-medium text-slate-500 dark:text-neutral-400 mt-0.5">
                      {formatTimeAgo(item.createdAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================== TAB: MEMBERS ===================== */}
      {activeTab === 'members' && (
        <div className="space-y-6 max-w-4xl">
          {/* Invite Code Card */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                Group invite code
              </div>
              <div className="font-mono tabular-nums text-2xl font-bold tracking-[0.2em] text-slate-950 dark:text-white mt-1">
                {groupDetail.group.inviteCode}
              </div>
              <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-1">
                Anyone with a SplitSpend account can enter this code to join.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleCopyInvite(groupDetail.group.inviteCode)}
                className={primaryBtnCls}
              >
                <Copy className="w-4 h-4" />
                Copy code
              </button>
              {isOwner && (
                <button
                  type="button"
                  onClick={() => setConfirmRegenInvite(true)}
                  className={secondaryBtnCls}
                >
                  <RefreshCw className="w-4 h-4" />
                  Regenerate
                </button>
              )}
            </div>
          </div>

          {/* Add by Email */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 sm:p-6 shadow-xs">
            <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
              Add an existing user by email
            </h2>
            <form
              onSubmit={handleAddMember}
              className="mt-3 flex flex-col sm:flex-row gap-2.5"
            >
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@example.com"
                className={`${inputCls} flex-1`}
              />
              <button type="submit" disabled={addingMember} className={primaryBtnCls}>
                <UserPlus className="w-4 h-4" />
                {addingMember ? 'Adding…' : 'Add member'}
              </button>
            </form>
          </div>

          {/* Member List */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808]">
              <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                Members ({groupDetail.members.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-neutral-800">
              {groupDetail.members.map((m) => {
                const isMe = m.userId === currentUser.userId;
                return (
                  <div
                    key={m.userId}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar name={m.name} size="md" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                          {m.name}
                          {isMe && (
                            <span className="text-xs font-medium text-slate-500 dark:text-neutral-400 ml-1.5">
                              (you)
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-medium text-slate-600 dark:text-neutral-300 truncate">
                          {m.email} · {m.role === 'owner' ? 'Owner' : 'Member'}
                        </div>
                      </div>
                    </div>
                    {isOwner && !isMe && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmMemberAction({
                              userId: m.userId,
                              name: m.name,
                              kind: 'transfer',
                            })
                          }
                          className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] text-xs font-semibold text-slate-800 dark:text-neutral-100 hover:bg-slate-200 dark:hover:bg-[#242424] inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Crown className="w-3.5 h-3.5" />
                          Make owner
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmMemberAction({
                              userId: m.userId,
                              name: m.name,
                              kind: 'remove',
                            })
                          }
                          className="min-h-[38px] px-3 rounded-lg border border-rose-300 dark:border-rose-700/80 bg-rose-50/70 dark:bg-rose-950/40 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 inline-flex items-center gap-1.5 transition-colors"
                        >
                          <UserMinus className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Leave or Delete Group */}
          <div className="bg-white dark:bg-[#0d0d0d] border-[1.5px] border-rose-300 dark:border-rose-700/80 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-bold text-slate-950 dark:text-white">
                {isOwner ? 'Delete this group' : 'Leave this group'}
              </h3>
              <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5">
                {isOwner
                  ? 'Permanently removes the group, its expenses, splits, settlements, wallets, budgets, and activity.'
                  : 'You will no longer see this group or receive updates. Transfer ownership first if you are the owner.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConfirmLeaveOrDelete(isOwner ? 'delete' : 'leave')}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold shadow-xs inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              {isOwner ? <Trash2 className="w-4 h-4" /> : <LogOut className="w-4 h-4" />}
              {isOwner ? 'Delete group' : 'Leave group'}
            </button>
          </div>
        </div>
      )}

      {/* ===================== TAB: SETTINGS ===================== */}
      {activeTab === 'settings' && (
        <div className="space-y-6 max-w-4xl">
          {/* Group General Settings */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
            <div>
              <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                Group details
              </h2>
              <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5">
                {isOwner
                  ? 'Update the group name, type, or reporting base currency.'
                  : 'Only the group owner can modify group details.'}
              </p>
            </div>
            <form onSubmit={handleUpdateGroup} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="gs-name" className={labelCls}>
                    Group name
                  </label>
                  <input
                    id="gs-name"
                    type="text"
                    required
                    maxLength={80}
                    disabled={!isOwner}
                    value={gsName}
                    onChange={(e) => {
                      gsDirtyRef.current = true;
                      setGsName(e.target.value);
                    }}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="gs-type" className={labelCls}>
                    Type
                  </label>
                  <select
                    id="gs-type"
                    disabled={!isOwner}
                    value={gsType}
                    onChange={(e) => {
                      gsDirtyRef.current = true;
                      setGsType(e.target.value as GroupType);
                    }}
                    className={inputCls}
                  >
                    <option value="family">Family</option>
                    <option value="trip">Trip</option>
                    <option value="friends">Friends</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="gs-cur" className={labelCls}>
                    Base currency
                  </label>
                  <select
                    id="gs-cur"
                    disabled={!isOwner}
                    value={gsCurrency}
                    onChange={(e) => {
                      gsDirtyRef.current = true;
                      setGsCurrency(e.target.value);
                    }}
                    className={inputCls}
                  >
                    {MONEY_CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {isOwner && (
                <button type="submit" disabled={gsBusy} className={primaryBtnCls}>
                  {gsBusy ? 'Saving…' : 'Save group settings'}
                </button>
              )}
            </form>
          </div>

          {/* Recurring Expenses */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                  Recurring expenses
                </h2>
                <p className="text-xs font-medium text-slate-600 dark:text-neutral-300">
                  Automatically generate rent, utilities, or subscriptions on schedule.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={runningRecurring}
                  onClick={() => void handleRunDueRecurring()}
                  className={secondaryBtnCls}
                >
                  <Play className="w-4 h-4" />
                  {runningRecurring ? 'Running…' : 'Run due now'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecPayerId(currentUser.userId);
                    setRecWalletId(groupDetail.wallets[0]?.walletId || '');
                    setRecCategoryId(groupDetail.categories[0]?.categoryId || '');
                    setRecDate(todayISO());
                    setRecModalOpen(true);
                  }}
                  className={primaryBtnCls}
                >
                  <Plus className="w-4 h-4" />
                  Add rule
                </button>
              </div>
            </div>
            {groupDetail.recurring.length === 0 ? (
              <EmptyState
                icon={<Repeat className="w-5 h-5" />}
                title="No recurring rules"
                description="Schedule repeating bills so you never have to enter them manually each month."
              />
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-neutral-800">
                {groupDetail.recurring.map((r) => (
                  <div
                    key={r.recurringId}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                        {r.template.note || 'Recurring expense'}
                        {!r.active && (
                          <span className="ml-2 text-xs font-semibold text-amber-700 dark:text-amber-400">
                            Paused
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-medium text-slate-600 dark:text-neutral-300 capitalize mt-0.5">
                        {r.frequency} · Next run {r.nextRunDate} ·{' '}
                        <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                          {formatMoney(r.template.amount || 0, r.template.currency || cur)}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleRecurring(r.recurringId)}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] text-xs font-semibold text-slate-800 dark:text-neutral-100 hover:bg-slate-200 dark:hover:bg-[#242424] inline-flex items-center gap-1.5 transition-colors"
                      >
                        {r.active ? (
                          <>
                            <Pause className="w-3.5 h-3.5" /> Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" /> Resume
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRecurring(r.recurringId)}
                        aria-label="Delete recurring rule"
                        className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] flex items-center justify-center text-slate-600 dark:text-neutral-300 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Categories */}
          <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808] flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-950 dark:text-white">
                  Categories
                </h2>
                <p className="text-xs font-medium text-slate-600 dark:text-neutral-300">
                  Built-in defaults plus custom group or personal categories.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCatModalOpen(true)}
                className={primaryBtnCls}
              >
                <Tag className="w-4 h-4" />
                New category
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 sm:gap-px bg-slate-200 dark:bg-neutral-800">
              {groupDetail.categories.map((c) => (
                <div
                  key={c.categoryId}
                  className="bg-white dark:bg-[#0d0d0d] px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-8 h-8 rounded-lg border border-slate-300/60 dark:border-neutral-700/60 flex items-center justify-center text-sm shrink-0"
                      style={{ backgroundColor: `${c.color}2a` }}
                    >
                      {c.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                        {c.name}
                      </div>
                      <div className="text-[11px] font-medium text-slate-600 dark:text-neutral-300 capitalize">{c.scope}</div>
                    </div>
                  </div>
                  {c.scope !== 'global' && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteCategory(c.categoryId)}
                      aria-label={`Delete ${c.name}`}
                      className="min-w-[34px] min-h-[34px] rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] flex items-center justify-center text-slate-600 dark:text-neutral-300 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================== MODALS ===================== */}

      <ExpenseFormModal
        open={expenseModalOpen}
        groupDetail={groupDetail}
        currentUser={currentUser}
        expense={editingExpense}
        initialType={expenseInitialType}
        onClose={() => {
          setExpenseModalOpen(false);
          setEditingExpense(null);
        }}
        onSaved={async () => {
          await loadAll({ silent: true });
        }}
      />

      <ExpenseDetailModal
        expenseId={detailExpenseId}
        groupDetail={groupDetail}
        currentUser={currentUser}
        onClose={() => setDetailExpenseId(null)}
        onEdit={(exp) => {
          setDetailExpenseId(null);
          setEditingExpense(exp);
          setExpenseInitialType(exp.type);
          setExpenseModalOpen(true);
        }}
        onDeleted={async () => {
          await loadAll({ silent: true });
        }}
      />

      {/* Record Settlement Modal */}
      <Modal
        open={payModalOpen}
        title="Record a settlement"
        subtitle={`Logged in ${cur}. Reduces the net balance between two members.`}
        onClose={() => setPayModalOpen(false)}
      >
        <form onSubmit={handleRecordPayment} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pay-from" className={labelCls}>
                From (payer)
              </label>
              <select
                id="pay-from"
                value={payFrom}
                onChange={(e) => setPayFrom(e.target.value)}
                className={inputCls}
              >
                {groupDetail.members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="pay-to" className={labelCls}>
                To (receiver)
              </label>
              <select
                id="pay-to"
                value={payTo}
                onChange={(e) => setPayTo(e.target.value)}
                className={inputCls}
              >
                {groupDetail.members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pay-amt" className={labelCls}>
                Amount ({cur})
              </label>
              <input
                id="pay-amt"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className={`${inputCls} font-mono tabular-nums`}
              />
            </div>
            <div>
              <label htmlFor="pay-date" className={labelCls}>
                Date
              </label>
              <input
                id="pay-date"
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label htmlFor="pay-note" className={labelCls}>
              Note (optional)
            </label>
            <input
              id="pay-note"
              type="text"
              maxLength={300}
              value={payNote}
              onChange={(e) => setPayNote(e.target.value)}
              placeholder="e.g. Bank transfer, Venmo"
              className={inputCls}
            />
          </div>
          <button type="submit" disabled={payBusy} className={`${primaryBtnCls} w-full`}>
            {payBusy ? 'Recording…' : 'Record settlement'}
          </button>
        </form>
      </Modal>

      {/* Budget Modal */}
      <Modal
        open={budgetModalOpen}
        title="Set monthly budget"
        subtitle={`Target for ${formatMonthLabel(budgetMonth)}`}
        onClose={() => setBudgetModalOpen(false)}
      >
        <form onSubmit={handleSaveBudget} className="space-y-4">
          <div>
            <label htmlFor="bg-cat" className={labelCls}>
              Scope
            </label>
            <select
              id="bg-cat"
              value={budgetCatId}
              onChange={(e) => setBudgetCatId(e.target.value)}
              className={inputCls}
            >
              <option value="">Overall group spending</option>
              {groupDetail.categories.map((c) => (
                <option key={c.categoryId} value={c.categoryId}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="bg-limit" className={labelCls}>
              Monthly limit ({cur})
            </label>
            <input
              id="bg-limit"
              type="number"
              step="0.01"
              min="0.01"
              required
              value={budgetLimit}
              onChange={(e) => setBudgetLimit(e.target.value)}
              placeholder="1000.00"
              className={`${inputCls} font-mono tabular-nums`}
            />
          </div>
          <button type="submit" disabled={budgetBusy} className={`${primaryBtnCls} w-full`}>
            {budgetBusy ? 'Saving…' : 'Save budget'}
          </button>
        </form>
      </Modal>

      {/* Wallet Modal */}
      <Modal
        open={walletModalOpen}
        title={editingWallet ? 'Edit wallet' : 'Create wallet'}
        onClose={() => setWalletModalOpen(false)}
      >
        <form onSubmit={handleSaveWallet} className="space-y-4">
          <div>
            <label htmlFor="wl-name" className={labelCls}>
              Wallet name
            </label>
            <input
              id="wl-name"
              type="text"
              maxLength={60}
              required
              value={wName}
              onChange={(e) => setWName(e.target.value)}
              placeholder="e.g. Shared Checking, Trip Cash"
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="wl-type" className={labelCls}>
                Type
              </label>
              <select
                id="wl-type"
                value={wType}
                onChange={(e) => setWType(e.target.value as WalletType)}
                className={inputCls}
              >
                <option value="bank">Bank</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="savings">Savings</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label htmlFor="wl-cur" className={labelCls}>
                Currency
              </label>
              <select
                id="wl-cur"
                value={wCurrency}
                onChange={(e) => setWCurrency(e.target.value)}
                className={inputCls}
              >
                {MONEY_CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="wl-open" className={labelCls}>
              Opening balance
            </label>
            <input
              id="wl-open"
              type="number"
              step="0.01"
              value={wOpening}
              onChange={(e) => setWOpening(e.target.value)}
              className={`${inputCls} font-mono tabular-nums`}
            />
          </div>
          <button type="submit" disabled={wBusy} className={`${primaryBtnCls} w-full`}>
            {wBusy ? 'Saving…' : editingWallet ? 'Save changes' : 'Create wallet'}
          </button>
        </form>
      </Modal>

      {/* Recurring Modal */}
      <Modal
        open={recModalOpen}
        title="Add recurring expense"
        subtitle="Automatically split equally among all current group members."
        onClose={() => setRecModalOpen(false)}
      >
        <form onSubmit={handleAddRecurring} className="space-y-4">
          <div>
            <label htmlFor="rc-note" className={labelCls}>
              Description
            </label>
            <input
              id="rc-note"
              type="text"
              required
              maxLength={200}
              value={recNote}
              onChange={(e) => setRecNote(e.target.value)}
              placeholder="e.g. Monthly Rent, Internet"
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="rc-amt" className={labelCls}>
                Amount ({cur})
              </label>
              <input
                id="rc-amt"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={recAmount}
                onChange={(e) => setRecAmount(e.target.value)}
                className={`${inputCls} font-mono tabular-nums`}
              />
            </div>
            <div>
              <label htmlFor="rc-freq" className={labelCls}>
                Frequency
              </label>
              <select
                id="rc-freq"
                value={recFreq}
                onChange={(e) =>
                  setRecFreq(e.target.value as RecurringItem['frequency'])
                }
                className={inputCls}
              >
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="yearly">Yearly</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="rc-date" className={labelCls}>
                Next run date
              </label>
              <input
                id="rc-date"
                type="date"
                required
                value={recDate}
                onChange={(e) => setRecDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="rc-payer" className={labelCls}>
                Paid by
              </label>
              <select
                id="rc-payer"
                value={recPayerId}
                onChange={(e) => setRecPayerId(e.target.value)}
                className={inputCls}
              >
                {groupDetail.members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="rc-cat" className={labelCls}>
                Category
              </label>
              <select
                id="rc-cat"
                value={recCategoryId}
                onChange={(e) => setRecCategoryId(e.target.value)}
                className={inputCls}
              >
                {groupDetail.categories.map((c) => (
                  <option key={c.categoryId} value={c.categoryId}>
                    {c.icon} {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="rc-wal" className={labelCls}>
                Wallet
              </label>
              <select
                id="rc-wal"
                value={recWalletId}
                onChange={(e) => setRecWalletId(e.target.value)}
                className={inputCls}
              >
                <option value="">No wallet</option>
                {groupDetail.wallets.map((w) => (
                  <option key={w.walletId} value={w.walletId}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button type="submit" disabled={recBusy} className={`${primaryBtnCls} w-full`}>
            {recBusy ? 'Creating…' : 'Create recurring rule'}
          </button>
        </form>
      </Modal>

      {/* New Category Modal */}
      <Modal
        open={catModalOpen}
        title="New category"
        onClose={() => setCatModalOpen(false)}
      >
        <form onSubmit={handleAddCategory} className="space-y-4">
          <div className="grid grid-cols-4 gap-3">
            <div className="col-span-1">
              <label htmlFor="ct-icon" className={labelCls}>
                Icon
              </label>
              <input
                id="ct-icon"
                type="text"
                maxLength={8}
                value={catIcon}
                onChange={(e) => setCatIcon(e.target.value)}
                className={`${inputCls} text-center text-lg`}
              />
            </div>
            <div className="col-span-3">
              <label htmlFor="ct-name" className={labelCls}>
                Name
              </label>
              <input
                id="ct-name"
                type="text"
                maxLength={40}
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g. Coffee, Pets"
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <span className={labelCls}>Color</span>
            <div className="flex flex-wrap gap-2">
              {CATEGORY_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => setCatColor(swatch)}
                  aria-label={`Select color ${swatch}`}
                  className={`w-8 h-8 rounded-lg transition-transform ${
                    catColor === swatch
                      ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-black scale-105'
                      : ''
                  }`}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="ct-scope" className={labelCls}>
              Visibility
            </label>
            <select
              id="ct-scope"
              value={catScope}
              onChange={(e) => setCatScope(e.target.value as 'group' | 'user')}
              className={inputCls}
            >
              <option value="group">Shared with this group</option>
              <option value="user">Personal (visible across all my groups)</option>
            </select>
          </div>
          <button type="submit" disabled={catBusy} className={`${primaryBtnCls} w-full`}>
            {catBusy ? 'Saving…' : 'Create category'}
          </button>
        </form>
      </Modal>

      {/* Confirmations */}
      <ConfirmDialog
        open={Boolean(deletingPaymentId)}
        danger
        title="Delete settlement?"
        message="This will remove the payment record and restore the previous balance between the two members."
        confirmLabel="Delete settlement"
        onConfirm={() => void handleDeletePayment()}
        onCancel={() => setDeletingPaymentId(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmWalletAction)}
        danger={confirmWalletAction?.kind === 'delete'}
        title={
          confirmWalletAction?.kind === 'delete'
            ? `Delete wallet "${confirmWalletAction.wallet.name}"?`
            : `Archive wallet "${confirmWalletAction?.wallet.name}"?`
        }
        message={
          confirmWalletAction?.kind === 'delete'
            ? 'Wallets with existing transactions cannot be deleted — archive them instead to keep history intact.'
            : 'Archived wallets are hidden from active pickers while preserving all past transactions.'
        }
        confirmLabel={confirmWalletAction?.kind === 'delete' ? 'Delete wallet' : 'Archive wallet'}
        onConfirm={() => void handleConfirmWalletAction()}
        onCancel={() => setConfirmWalletAction(null)}
      />

      <ConfirmDialog
        open={confirmRegenInvite}
        title="Regenerate invite code?"
        message="The previous invite code will stop working immediately. Current members are unaffected."
        confirmLabel="Generate new code"
        onConfirm={() => void handleRegenerateInvite()}
        onCancel={() => setConfirmRegenInvite(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmMemberAction)}
        danger={confirmMemberAction?.kind === 'remove'}
        title={
          confirmMemberAction?.kind === 'transfer'
            ? `Transfer ownership to ${confirmMemberAction.name}?`
            : `Remove ${confirmMemberAction?.name}?`
        }
        message={
          confirmMemberAction?.kind === 'transfer'
            ? 'You will become a standard member and they will be able to edit group settings and manage members.'
            : 'They will immediately lose access to this group. Historical expenses remain intact.'
        }
        confirmLabel={
          confirmMemberAction?.kind === 'transfer' ? 'Transfer ownership' : 'Remove member'
        }
        onConfirm={() => void handleConfirmMemberAction()}
        onCancel={() => setConfirmMemberAction(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmLeaveOrDelete)}
        danger
        busy={dangerBusy}
        title={
          confirmLeaveOrDelete === 'delete'
            ? `Delete "${groupDetail.group.name}" permanently?`
            : `Leave "${groupDetail.group.name}"?`
        }
        message={
          confirmLeaveOrDelete === 'delete'
            ? 'This permanently deletes every expense, split, settlement, comment, wallet, budget, and activity record in this group. This cannot be undone.'
            : 'You will be removed from this group and will need a new invite code to rejoin.'
        }
        confirmLabel={confirmLeaveOrDelete === 'delete' ? 'Delete group' : 'Leave group'}
        onConfirm={() => void handleConfirmLeaveOrDelete()}
        onCancel={() => setConfirmLeaveOrDelete(null)}
      />
    </div>
  );
}
