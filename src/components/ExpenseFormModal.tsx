import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Trash2, Check, AlertTriangle } from 'lucide-react';
import { apiCall } from '../lib/api';
import { formatMoney, MONEY_CURRENCIES, todayISO } from '../lib/format';
import { Sync } from '../lib/sync';
import type {
  Expense,
  ExpenseSplit,
  ExpenseType,
  GroupDetail,
  SplitMode,
  User,
} from '../types';
import { Avatar, ConfirmDialog, Modal, inputCls, labelCls, primaryBtnCls, useToast } from './UI';

interface ParticipantState {
  userId: string;
  name: string;
  included: boolean;
  amount: string;
  percent: string;
  shares: string;
}

interface ExpenseFormModalProps {
  open: boolean;
  groupDetail: GroupDetail;
  currentUser: User;
  expense?: Expense | null;
  initialType?: ExpenseType;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function ExpenseFormModal({
  open,
  groupDetail,
  currentUser,
  expense,
  initialType = 'expense',
  onClose,
  onSaved,
}: ExpenseFormModalProps) {
  const { toast } = useToast();
  const editing = Boolean(expense);
  const groupCurrency = groupDetail.group.currency;
  const wallets = useMemo(
    () => (groupDetail.wallets || []).filter((w) => !w.archived),
    [groupDetail.wallets]
  );
  const members = groupDetail.members || [];
  const categories = groupDetail.categories || [];

  const [type, setType] = useState<ExpenseType>(initialType);
  const [amountStr, setAmountStr] = useState('');
  const [currency, setCurrency] = useState(groupCurrency);
  const [fxRateStr, setFxRateStr] = useState('1');
  const [date, setDate] = useState(todayISO());
  const [payerId, setPayerId] = useState(currentUser.userId);
  const [categoryId, setCategoryId] = useState('');
  const [walletId, setWalletId] = useState('');
  const [fromWalletId, setFromWalletId] = useState('');
  const [toWalletId, setToWalletId] = useState('');
  const [note, setNote] = useState('');
  const [splitMode, setSplitMode] = useState<SplitMode>('equal');
  const [participants, setParticipants] = useState<ParticipantState[]>([]);

  const [loadingSplits, setLoadingSplits] = useState(false);
  const [fetchingFx, setFetchingFx] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Track open/expense identity so background live updates to groupDetail
  // NEVER wipe out the user's unsaved form inputs while typing.
  const initKeyRef = React.useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initKeyRef.current = null;
      return;
    }
    const targetKey = `${expense?.expenseId || 'new'}:${initialType}`;
    if (initKeyRef.current === targetKey) {
      // Non-destructively append any newly joined members without touching user edits
      setParticipants((prev) => {
        const existingIds = new Set(prev.map((p) => p.userId));
        const additions = members
          .filter((m) => !existingIds.has(m.userId))
          .map((m) => ({
            userId: m.userId,
            name: m.name,
            included: false,
            amount: '',
            percent: '',
            shares: '1',
          }));
        return additions.length ? [...prev, ...additions] : prev;
      });
      return;
    }
    initKeyRef.current = targetKey;

    setError('');
    setConfirmDeleteOpen(false);

    const defaultW1 = wallets[0]?.walletId || '';
    const defaultW2 = wallets[1]?.walletId || '';

    if (expense) {
      setType(expense.type);
      setAmountStr(String(expense.amount));
      setCurrency(expense.currency || groupCurrency);
      setFxRateStr(String(expense.fxRate || 1));
      setDate(expense.date || todayISO());
      setPayerId(expense.payerId || currentUser.userId);
      setCategoryId(expense.categoryId || '');
      setWalletId(expense.walletId || defaultW1);
      setFromWalletId(expense.walletId || defaultW1);
      setToWalletId(expense.extra?.toWalletId || defaultW2);
      setNote(expense.note || '');
      setSplitMode((expense.splitMode as SplitMode) || 'equal');

      // Seed default participants, then fetch actual splits if this is an expense
      const baseParticipants: ParticipantState[] = members.map((m) => ({
        userId: m.userId,
        name: m.name,
        included: true,
        amount: '',
        percent: '',
        shares: '1',
      }));
      setParticipants(baseParticipants);

      if (expense.type === 'expense') {
        setLoadingSplits(true);
        apiCall<{ expense: Expense; splits: ExpenseSplit[] }>('getExpense', {
          expenseId: expense.expenseId,
        })
          .then((detail) => {
            if (initKeyRef.current !== targetKey) return;
            const splits = detail.splits || [];
            if (!splits.length) return;
            const splitMap = new Map(splits.map((s) => [String(s.userId), Number(s.amountOwed) || 0]));
            const fx = expense.fxRate && expense.fxRate > 0 ? expense.fxRate : 1;
            const totalBase = expense.baseAmount > 0 ? expense.baseAmount : expense.amount * fx;
            const mode = (expense.splitMode as SplitMode) || 'equal';

            setParticipants(
              members.map((m) => {
                const owedBase = splitMap.get(String(m.userId));
                const included = owedBase !== undefined;
                const origAmt = included ? Math.round((owedBase / fx) * 100) / 100 : 0;
                const pct = included && totalBase > 0 ? Math.round((owedBase / totalBase) * 10000) / 100 : 0;
                return {
                  userId: m.userId,
                  name: m.name,
                  included,
                  amount: included && mode === 'exact' ? origAmt.toFixed(2) : '',
                  percent: included && mode === 'percent' ? String(pct) : '',
                  shares: included ? '1' : '',
                };
              })
            );
          })
          .catch(() => {
            // Keep default equal participants if split fetch fails
          })
          .finally(() => setLoadingSplits(false));
      }
    } else {
      setType(initialType);
      setAmountStr('');
      setCurrency(groupCurrency);
      setFxRateStr('1');
      setDate(todayISO());
      setPayerId(currentUser.userId);
      setCategoryId('');
      setWalletId(defaultW1);
      setFromWalletId(defaultW1);
      setToWalletId(defaultW2);
      setNote('');
      setSplitMode('equal');
      setParticipants(
        members.map((m) => ({
          userId: m.userId,
          name: m.name,
          included: true,
          amount: '',
          percent: '',
          shares: '1',
        }))
      );
    }
  }, [open, expense, initialType, groupCurrency, currentUser.userId, members, wallets]);

  const parsedAmount = useMemo(() => {
    const n = Number(amountStr);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
  }, [amountStr]);

  const parsedFx = useMemo(() => {
    if (currency === groupCurrency || type === 'transfer') return 1;
    const n = Number(fxRateStr);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [currency, groupCurrency, fxRateStr, type]);

  const baseAmount = Math.round(parsedAmount * (parsedFx > 0 ? parsedFx : 1) * 100) / 100;

  // Split summary validation
  const splitValidation = useMemo(() => {
    const included = participants.filter((p) => p.included);
    if (!included.length) {
      return { valid: false, label: 'Select at least one person' };
    }
    if (splitMode === 'equal') {
      const each = parsedAmount / included.length;
      return {
        valid: true,
        label: `Each person pays ${formatMoney(each, currency)} (${included.length} ${
          included.length === 1 ? 'person' : 'people'
        })`,
      };
    }
    if (splitMode === 'exact') {
      const sum = included.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const diff = Math.round((parsedAmount - sum) * 100) / 100;
      const valid = Math.abs(diff) <= 0.011 && parsedAmount > 0;
      return {
        valid,
        label: valid
          ? `Exact splits match ${formatMoney(parsedAmount, currency)}`
          : `${formatMoney(sum, currency)} of ${formatMoney(parsedAmount, currency)} (${
              diff > 0 ? `${formatMoney(diff, currency)} remaining` : `${formatMoney(-diff, currency)} over`
            })`,
      };
    }
    if (splitMode === 'percent') {
      const sum = included.reduce((s, p) => s + (Number(p.percent) || 0), 0);
      const rounded = Math.round(sum * 100) / 100;
      const valid = Math.abs(sum - 100) <= 0.5;
      return {
        valid,
        label: valid ? 'Percentages total 100%' : `Percentages total ${rounded}% (must equal 100%)`,
      };
    }
    const shareSum = included.reduce((s, p) => s + (Number(p.shares) || 0), 0);
    const valid = shareSum > 0 && included.every((p) => (Number(p.shares) || 0) > 0);
    return {
      valid,
      label: valid ? `Total shares: ${shareSum}` : 'Every included member needs a positive share count',
    };
  }, [participants, splitMode, parsedAmount, currency]);

  async function handleFetchRates() {
    setFetchingFx(true);
    try {
      const data = await apiCall<{ base: string; rates: Record<string, number> }>('getRates', {});
      const r = data?.rates || {};
      const fromRate = currency === 'USD' ? 1 : r[currency];
      const toRate = groupCurrency === 'USD' ? 1 : r[groupCurrency];
      if (fromRate && toRate) {
        // 1 currency = (toRate / fromRate) groupCurrency
        const computed = Math.round((toRate / fromRate) * 1000000) / 1000000;
        setFxRateStr(String(computed));
        toast(`Updated rate: 1 ${currency} = ${computed} ${groupCurrency}`, 'success');
      } else {
        toast('Exchange rate unavailable for this currency pair.', 'error');
      }
    } catch (err: any) {
      toast(err?.message || 'Could not fetch exchange rates.', 'error');
    } finally {
      setFetchingFx(false);
    }
  }

  function updateParticipant(index: number, patch: Partial<ParticipantState>) {
    setParticipants((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    setError('');
    if (!(parsedAmount > 0)) {
      setError('Enter an amount greater than zero.');
      return;
    }
    if (currency !== groupCurrency && type !== 'transfer' && !(parsedFx > 0)) {
      setError('Enter a valid positive exchange rate.');
      return;
    }

    setSaving(true);
    try {
      if (type === 'transfer') {
        if (!fromWalletId || !toWalletId || fromWalletId === toWalletId) {
          setError('Choose two different wallets for a transfer.');
          setSaving(false);
          return;
        }
        if (editing && expense) {
          await apiCall('updateExpense', {
            expenseId: expense.expenseId,
            type: 'transfer',
            fromWalletId,
            toWalletId,
            amount: parsedAmount,
            currency,
            fxRate: 1,
            note: note.trim() || 'Transfer',
            date: date || todayISO(),
          });
          toast('Transfer updated', 'success');
        } else {
          // Fixed: call the dedicated 'transfer' action (not 'addExpense')
          await apiCall('transfer', {
            groupId: groupDetail.group.groupId,
            fromWalletId,
            toWalletId,
            amount: parsedAmount,
            currency,
            note: note.trim() || 'Transfer',
            date: date || todayISO(),
          });
          toast('Transfer recorded', 'success');
        }
      } else if (type === 'income') {
        const payload = {
          groupId: groupDetail.group.groupId,
          type: 'income',
          amount: parsedAmount,
          currency,
          fxRate: currency === groupCurrency ? 1 : parsedFx,
          categoryId,
          walletId,
          note: note.trim() || 'Income',
          date: date || todayISO(),
          payerId: payerId || currentUser.userId,
        };
        if (editing && expense) {
          await apiCall('updateExpense', { expenseId: expense.expenseId, ...payload });
          toast('Income updated', 'success');
        } else {
          await apiCall('addExpense', payload);
          toast('Income added', 'success');
        }
      } else {
        if (!splitValidation.valid) {
          setError(splitValidation.label);
          setSaving(false);
          return;
        }
        const included = participants.filter((p) => p.included);
        const splitRows = included.map((p) => {
          const row: Record<string, unknown> = { userId: p.userId };
          if (splitMode === 'exact') row.amount = Number(p.amount) || 0;
          if (splitMode === 'percent') row.percent = Number(p.percent) || 0;
          if (splitMode === 'shares') row.shares = Number(p.shares) || 0;
          return row;
        });

        const payload = {
          groupId: groupDetail.group.groupId,
          type: 'expense',
          amount: parsedAmount,
          currency,
          fxRate: currency === groupCurrency ? 1 : parsedFx,
          categoryId,
          walletId,
          note: note.trim(),
          date: date || todayISO(),
          payerId: payerId || currentUser.userId,
          splitMode,
          participants: splitRows,
        };
        if (editing && expense) {
          await apiCall('updateExpense', { expenseId: expense.expenseId, ...payload });
          toast('Expense updated', 'success');
        } else {
          await apiCall('addExpense', payload);
          toast('Expense added', 'success');
        }
      }

      Sync.publish(
        groupDetail.group.groupId,
        { action: 'expense.changed', expenseId: expense?.expenseId },
        currentUser.name
      );
      onClose();
      await onSaved();
    } catch (err: any) {
      setError(err?.message || 'Could not save entry.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!expense) return;
    setDeleting(true);
    try {
      await apiCall('deleteExpense', { expenseId: expense.expenseId });
      toast('Entry deleted', 'success');
      Sync.publish(
        groupDetail.group.groupId,
        { action: 'expense.deleted', expenseId: expense.expenseId },
        currentUser.name
      );
      setConfirmDeleteOpen(false);
      onClose();
      await onSaved();
    } catch (err: any) {
      toast(err?.message || 'Delete failed.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const includedCount = participants.filter((p) => p.included).length;

  return (
    <>
      <Modal
        open={open}
        wide
        title={
          editing
            ? `Edit ${type === 'income' ? 'income' : type === 'transfer' ? 'transfer' : 'expense'}`
            : `Add ${type === 'income' ? 'income' : type === 'transfer' ? 'transfer' : 'expense'}`
        }
        onClose={onClose}
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Type segmented control */}
          <div className="grid grid-cols-3 gap-1.5 p-1.5 rounded-xl bg-slate-200/85 dark:bg-[#171717] border border-slate-300 dark:border-neutral-700">
            {(['expense', 'income', 'transfer'] as ExpenseType[]).map((t) => {
              const disabled = t === 'transfer' && wallets.length < 2;
              return (
                <button
                  key={t}
                  type="button"
                  disabled={disabled}
                  onClick={() => setType(t)}
                  className={`min-h-[40px] rounded-lg text-sm capitalize transition-colors whitespace-nowrap ${
                    type === t
                      ? 'bg-white dark:bg-emerald-600 text-slate-950 dark:text-white font-bold shadow-sm border border-slate-300/90 dark:border-emerald-500'
                      : 'text-slate-700 dark:text-neutral-300 hover:text-slate-950 dark:hover:text-white font-semibold'
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  {t}
                </button>
              );
            })}
          </div>

          {/* Amount + Currency */}
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-8">
              <label htmlFor="ef-amount" className={labelCls}>Amount</label>
              <input
                id="ef-amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                placeholder="0.00"
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className={`${inputCls} font-mono tabular-nums text-xl font-bold`}
              />
            </div>
            <div className="col-span-4">
              <label htmlFor="ef-currency" className={labelCls}>Currency</label>
              <select
                id="ef-currency"
                value={currency}
                onChange={(e) => {
                  const next = e.target.value;
                  setCurrency(next);
                  if (next === groupCurrency) setFxRateStr('1');
                }}
                className={`${inputCls} font-mono font-semibold`}
              >
                {MONEY_CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>

          {/* FX Rate when currency != groupCurrency */}
          {currency !== groupCurrency && type !== 'transfer' && (
            <div className="p-3.5 rounded-xl bg-slate-100/90 dark:bg-[#121212] border border-slate-300 dark:border-neutral-700 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="ef-fx" className="text-xs font-semibold text-slate-800 dark:text-neutral-200">
                  Exchange rate (1 {currency} = ? {groupCurrency})
                </label>
                <button
                  type="button"
                  onClick={handleFetchRates}
                  disabled={fetchingFx}
                  className="text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${fetchingFx ? 'animate-spin' : ''}`} />
                  Fetch latest rate
                </button>
              </div>
              <div className="flex items-center gap-3">
                <input
                  id="ef-fx"
                  type="number"
                  inputMode="decimal"
                  step="any"
                  min="0.000001"
                  value={fxRateStr}
                  onChange={(e) => setFxRateStr(e.target.value)}
                  className={`${inputCls} font-mono tabular-nums`}
                />
                <div className="text-xs font-semibold text-slate-700 dark:text-neutral-200 whitespace-nowrap font-mono tabular-nums">
                  = {formatMoney(baseAmount, groupCurrency)}
                </div>
              </div>
            </div>
          )}

          {/* Transfer wallets */}
          {type === 'transfer' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-100/90 dark:bg-[#121212] border border-slate-300 dark:border-neutral-700">
              <div>
                <label htmlFor="ef-from-wallet" className={labelCls}>From wallet</label>
                <select
                  id="ef-from-wallet"
                  value={fromWalletId}
                  onChange={(e) => {
                    const next = e.target.value;
                    setFromWalletId(next);
                    if (next === toWalletId) {
                      const other = wallets.find((w) => w.walletId !== next);
                      if (other) setToWalletId(other.walletId);
                    }
                  }}
                  className={inputCls}
                >
                  {wallets.map((w) => (
                    <option key={w.walletId} value={w.walletId}>
                      {w.name} ({w.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ef-to-wallet" className={labelCls}>To wallet</label>
                <select
                  id="ef-to-wallet"
                  value={toWalletId}
                  onChange={(e) => setToWalletId(e.target.value)}
                  className={inputCls}
                >
                  {wallets.map((w) => (
                    <option key={w.walletId} value={w.walletId}>
                      {w.name} ({w.currency})
                    </option>
                  ))}
                </select>
              </div>
              <p className="sm:col-span-2 text-xs font-medium text-slate-600 dark:text-neutral-300">
                Transfers move funds between wallets without changing who-owes-whom balances.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="ef-payer" className={labelCls}>
                  {type === 'income' ? 'Received by' : 'Paid by'}
                </label>
                <select
                  id="ef-payer"
                  value={payerId}
                  onChange={(e) => setPayerId(e.target.value)}
                  className={inputCls}
                >
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                      {m.userId === currentUser.userId ? ' (you)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ef-category" className={labelCls}>Category</label>
                <select
                  id="ef-category"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">Uncategorized</option>
                  {categories.map((c) => (
                    <option key={c.categoryId} value={c.categoryId}>
                      {c.icon} {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* Date + Wallet */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="ef-date" className={labelCls}>Date</label>
              <input
                id="ef-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={inputCls}
              />
            </div>
            {type !== 'transfer' && wallets.length > 0 && (
              <div>
                <label htmlFor="ef-wallet" className={labelCls}>Wallet</label>
                <select
                  id="ef-wallet"
                  value={walletId}
                  onChange={(e) => setWalletId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">No wallet</option>
                  {wallets.map((w) => (
                    <option key={w.walletId} value={w.walletId}>
                      {w.name} ({w.currency})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Note */}
          <div>
            <label htmlFor="ef-note" className={labelCls}>Description / note</label>
            <input
              id="ef-note"
              type="text"
              maxLength={500}
              placeholder="Dinner at Bairro Alto, monthly groceries…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputCls}
            />
          </div>

          {/* Split Calculator (only for expenses) */}
          {type === 'expense' && (
            <div className="pt-3 border-t border-slate-200 dark:border-neutral-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-800 dark:text-neutral-200">
                  Split method
                </span>
                <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-200/85 dark:bg-[#171717] border border-slate-300 dark:border-neutral-700">
                  {(
                    [
                      { key: 'equal', label: 'Equal' },
                      { key: 'exact', label: 'Exact' },
                      { key: 'percent', label: '%' },
                      { key: 'shares', label: 'Shares' },
                    ] as Array<{ key: SplitMode; label: string }>
                  ).map((sm) => (
                    <button
                      key={sm.key}
                      type="button"
                      onClick={() => setSplitMode(sm.key)}
                      className={`min-h-[34px] px-2.5 rounded-lg text-xs transition-colors whitespace-nowrap ${
                        splitMode === sm.key
                          ? 'bg-white dark:bg-emerald-600 text-slate-950 dark:text-white font-bold shadow-sm border border-slate-300/90 dark:border-emerald-500'
                          : 'text-slate-700 dark:text-neutral-300 hover:text-slate-950 dark:hover:text-white font-semibold'
                      }`}
                    >
                      {sm.label}
                    </button>
                  ))}
                </div>
              </div>

              {loadingSplits ? (
                <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 py-3">Loading saved split details…</p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-neutral-800 border-[1.5px] border-slate-300 dark:border-neutral-700 rounded-xl overflow-hidden bg-white dark:bg-[#0d0d0d]">
                  {participants.map((p, idx) => (
                    <div
                      key={p.userId}
                      className="flex items-center gap-3 px-3.5 py-2.5 bg-white dark:bg-[#0d0d0d]"
                    >
                      <input
                        type="checkbox"
                        checked={p.included}
                        onChange={(e) => updateParticipant(idx, { included: e.target.checked })}
                        aria-label={`Include ${p.name}`}
                        className="w-[18px] h-[18px] rounded accent-emerald-600 cursor-pointer shrink-0"
                      />
                      <Avatar name={p.name} size="sm" />
                      <span className="flex-1 text-sm font-semibold text-slate-900 dark:text-neutral-100 truncate">
                        {p.name}
                        {p.userId === currentUser.userId && (
                          <span className="text-xs font-medium text-slate-500 dark:text-neutral-400 ml-1">(you)</span>
                        )}
                      </span>
                      {splitMode === 'equal' && (
                        <span className="font-mono tabular-nums text-sm font-semibold text-slate-800 dark:text-neutral-200">
                          {p.included && includedCount > 0 && parsedAmount > 0
                            ? formatMoney(parsedAmount / includedCount, currency)
                            : '—'}
                        </span>
                      )}
                      {splitMode === 'exact' && (
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          disabled={!p.included}
                          value={p.amount}
                          onChange={(e) => updateParticipant(idx, { amount: e.target.value })}
                          placeholder="0.00"
                          className="w-28 min-h-[38px] px-2.5 py-1 rounded-lg border-[1.5px] border-slate-400/90 dark:border-neutral-600 bg-slate-50 dark:bg-[#171717] text-slate-950 dark:text-white font-semibold placeholder:text-slate-500 dark:placeholder:text-neutral-400 text-right font-mono tabular-nums text-sm focus:outline-none focus:border-emerald-600 dark:focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/25 disabled:opacity-40"
                        />
                      )}
                      {splitMode === 'percent' && (
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          min="0"
                          max="100"
                          disabled={!p.included}
                          value={p.percent}
                          onChange={(e) => updateParticipant(idx, { percent: e.target.value })}
                          placeholder="0%"
                          className="w-24 min-h-[38px] px-2.5 py-1 rounded-lg border-[1.5px] border-slate-400/90 dark:border-neutral-600 bg-slate-50 dark:bg-[#171717] text-slate-950 dark:text-white font-semibold placeholder:text-slate-500 dark:placeholder:text-neutral-400 text-right font-mono tabular-nums text-sm focus:outline-none focus:border-emerald-600 dark:focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/25 disabled:opacity-40"
                        />
                      )}
                      {splitMode === 'shares' && (
                        <input
                          type="number"
                          inputMode="numeric"
                          step="1"
                          min="0"
                          disabled={!p.included}
                          value={p.shares}
                          onChange={(e) => updateParticipant(idx, { shares: e.target.value })}
                          placeholder="1"
                          className="w-20 min-h-[38px] px-2.5 py-1 rounded-lg border-[1.5px] border-slate-400/90 dark:border-neutral-600 bg-slate-50 dark:bg-[#171717] text-slate-950 dark:text-white font-semibold placeholder:text-slate-500 dark:placeholder:text-neutral-400 text-right font-mono tabular-nums text-sm focus:outline-none focus:border-emerald-600 dark:focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/25 disabled:opacity-40"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Split Summary */}
              <div
                className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-xs border-[1.5px] ${
                  splitValidation.valid
                    ? 'bg-emerald-100/80 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40 text-emerald-950 dark:text-emerald-100'
                    : 'bg-rose-100/85 dark:bg-rose-500/20 border-rose-300 dark:border-rose-500/40 text-rose-950 dark:text-rose-100'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  {splitValidation.valid ? (
                    <Check className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  {splitValidation.label}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  Base: {formatMoney(baseAmount, groupCurrency)}
                </span>
              </div>
            </div>
          )}

          {error && (
            <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 rounded-xl px-3.5 py-2.5">
              {error}
            </p>
          )}

          <div className="pt-2 flex flex-col gap-2">
            <button type="submit" disabled={saving} className={`${primaryBtnCls} w-full h-12`}>
              {saving ? 'Saving…' : editing ? 'Save changes' : `Save ${type}`}
            </button>
            {editing && (
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(true)}
                className="min-h-[44px] w-full inline-flex items-center justify-center gap-2 rounded-xl border-[1.5px] border-rose-300 dark:border-rose-700/80 bg-rose-50/70 dark:bg-rose-950/40 text-sm font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Delete entry
              </button>
            )}
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDeleteOpen}
        danger
        busy={deleting}
        title="Delete this entry?"
        message="This permanently removes the transaction along with its splits and comments."
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </>
  );
}
