import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as RechartsTooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
import { Download, PieChart as PieIcon } from 'lucide-react';
import { apiCall } from '../lib/api';
import { formatMoney, formatMonthLabel, recentMonths } from '../lib/format';
import type { GroupSummaryReport, User } from '../types';
import { Avatar, EmptyState, SkeletonList, inputCls, secondaryBtnCls, useToast } from './UI';

interface ReportsTabProps {
  groupId: string;
  currentUser: User;
  summary: GroupSummaryReport | null;
  selectedMonth: string;
  loading: boolean;
  onChangeMonth: (month: string) => Promise<void>;
}

export function ReportsTab({
  groupId,
  currentUser,
  summary,
  selectedMonth,
  loading,
  onChangeMonth,
}: ReportsTabProps) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const months = useMemo(() => recentMonths(18), []);

  async function handleExportCSV() {
    setExporting(true);
    try {
      const data = await apiCall<{ csv: string; filename?: string }>('csvExport', {
        groupId,
        month: selectedMonth,
      });
      const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename || `splitspend-${groupId}-${selectedMonth}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('CSV exported', 'success');
    } catch (err: any) {
      toast(err?.message || 'CSV export failed', 'error');
    } finally {
      setExporting(false);
    }
  }

  if (!summary && loading) {
    return (
      <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
        <SkeletonList rows={5} />
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
        <EmptyState
          icon={<PieIcon className="w-5 h-5" />}
          title="No summary available"
          description="Add expenses or income in this group to generate spending charts and monthly breakdowns."
        />
      </div>
    );
  }

  const cur = summary.group.currency;
  const catData = (summary.byCategory || []).filter((c) => c.total > 0);
  const trendData = (summary.trend || []).map((t) => ({
    ...t,
    label: t.month.slice(5) + '/' + t.month.slice(2, 4),
  }));

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Monthly overview · {formatMonthLabel(summary.month)}
          </h2>
          <p className="text-xs font-medium text-slate-600 dark:text-neutral-300">
            All amounts converted to group currency ({cur})
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <select
            aria-label="Report month"
            value={selectedMonth}
            onChange={(e) => void onChangeMonth(e.target.value)}
            className={`${inputCls} sm:w-48`}
          >
            {months.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={exporting}
            onClick={handleExportCSV}
            className={secondaryBtnCls}
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-600 dark:text-neutral-400">
            Total spent · {formatMonthLabel(summary.month)}
          </div>
          <div className="font-mono tabular-nums text-2xl font-bold text-rose-600 dark:text-rose-400 mt-2">
            {formatMoney(summary.totals.expense, cur)}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-600 dark:text-neutral-400">
            Total income · {formatMonthLabel(summary.month)}
          </div>
          <div className="font-mono tabular-nums text-2xl font-bold text-emerald-700 dark:text-emerald-400 mt-2">
            {formatMoney(summary.totals.income, cur)}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-600 dark:text-neutral-400">
            Net cashflow
          </div>
          <div
            className={`font-mono tabular-nums text-2xl font-bold mt-2 ${
              summary.totals.net >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-950 dark:text-white'
            }`}
          >
            {summary.totals.net >= 0 ? '+' : ''}
            {formatMoney(summary.totals.net, cur)}
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Category Donut */}
        <div className="lg:col-span-5 bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs flex flex-col">
          <h3 className="font-display text-sm font-bold text-slate-950 dark:text-white mb-4">
            Spending by category
          </h3>
          {catData.length === 0 ? (
            <EmptyState
              icon={<PieIcon className="w-5 h-5" />}
              title="No expenses this month"
              description="Expenses recorded for this month will break down by category here."
            />
          ) : (
            <>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={catData}
                      dataKey="total"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={56}
                      outerRadius={88}
                      paddingAngle={2}
                      strokeWidth={0}
                    >
                      {catData.map((entry) => (
                        <Cell key={entry.categoryId || entry.name} fill={entry.color || '#64748b'} />
                      ))}
                    </Pie>
                    <RechartsTooltip
                      formatter={(val: any) => formatMoney(Number(val), cur)}
                      contentStyle={{
                        borderRadius: '12px',
                        border: '1px solid #404040',
                        backgroundColor: '#0a0a0a',
                        color: '#fafafa',
                        fontSize: '12px',
                        fontWeight: 600,
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-4 divide-y divide-slate-200 dark:divide-neutral-800">
                {catData.map((c) => {
                  const pct =
                    summary.totals.expense > 0
                      ? Math.round((c.total / summary.totals.expense) * 100)
                      : 0;
                  return (
                    <div
                      key={c.categoryId || c.name}
                      className="flex items-center justify-between gap-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3 h-3 rounded-xs shrink-0"
                          style={{ backgroundColor: c.color || '#64748b' }}
                        />
                        <span className="truncate font-semibold text-slate-800 dark:text-neutral-200">
                          {c.name}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-slate-950 dark:text-white shrink-0">
                        {formatMoney(c.total, cur)}{' '}
                        <span className="text-slate-600 dark:text-neutral-400 font-medium">({pct}%)</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* 6-Month Bar Chart */}
        <div className="lg:col-span-7 bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h3 className="font-display text-sm font-bold text-slate-950 dark:text-white">
              6-month cashflow trend
            </h3>
            <div className="flex items-center gap-4 text-xs font-semibold text-slate-700 dark:text-neutral-200">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-rose-500" />
                Expenses
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-emerald-500" />
                Income
              </span>
            </div>
          </div>
          <div className="h-72 w-full flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trendData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(163,163,163,0.22)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 12, fill: '#737373', fontWeight: 600 }}
                  axisLine={{ stroke: 'rgba(163,163,163,0.3)' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#737373', fontWeight: 600 }}
                  axisLine={false}
                  tickLine={false}
                  width={56}
                />
                <RechartsTooltip
                  formatter={(val: any, name: any) => [
                    formatMoney(Number(val), cur),
                    name === 'expense' ? 'Expenses' : 'Income',
                  ]}
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid #404040',
                    backgroundColor: '#0a0a0a',
                    color: '#fafafa',
                    fontSize: '12px',
                    fontWeight: 600,
                  }}
                />
                <Bar dataKey="expense" fill="#f43f5e" radius={[6, 6, 0, 0]} maxBarSize={32} />
                <Bar dataKey="income" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={32} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Member Contributions & Budgets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs">
          <h3 className="font-display text-sm font-bold text-slate-950 dark:text-white mb-3">
            Member ledger (all time)
          </h3>
          {summary.byMember.length === 0 ? (
            <p className="text-sm font-medium text-slate-600 dark:text-neutral-300">No expenses recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b-2 border-slate-200 dark:border-neutral-800 text-xs text-slate-700 dark:text-neutral-300">
                    <th className="py-2.5 text-left font-semibold">Member</th>
                    <th className="py-2.5 text-right font-semibold">Paid</th>
                    <th className="py-2.5 text-right font-semibold">Share</th>
                    <th className="py-2.5 text-right font-semibold">Net</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-neutral-800">
                  {summary.byMember.map((mm) => (
                    <tr key={mm.userId}>
                      <td className="py-3 pr-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={mm.name} size="sm" />
                          <span className="font-semibold text-slate-950 dark:text-white truncate">
                            {mm.name}
                            {mm.userId === currentUser.userId && (
                              <span className="text-xs font-medium text-slate-500 dark:text-neutral-400 ml-1">(you)</span>
                            )}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 text-right font-mono tabular-nums font-medium text-slate-700 dark:text-neutral-200">
                        {formatMoney(mm.paid, cur)}
                      </td>
                      <td className="py-3 text-right font-mono tabular-nums font-medium text-slate-700 dark:text-neutral-200">
                        {formatMoney(mm.share, cur)}
                      </td>
                      <td
                        className={`py-3 text-right font-mono tabular-nums font-bold ${
                          mm.net > 0.005
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : mm.net < -0.005
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-600 dark:text-neutral-400'
                        }`}
                      >
                        {mm.net >= 0 ? '+' : ''}
                        {formatMoney(mm.net, cur)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl p-5 shadow-xs">
          <h3 className="font-display text-sm font-bold text-slate-950 dark:text-white mb-3">
            Budgets · {formatMonthLabel(summary.month)}
          </h3>
          {!summary.budgets || summary.budgets.length === 0 ? (
            <p className="text-sm font-medium text-slate-600 dark:text-neutral-300">
              No budgets set for this month. Add monthly limits in the Budgets tab.
            </p>
          ) : (
            <div className="space-y-4">
              {summary.budgets.map((b) => {
                const pct = b.limitAmount > 0 ? Math.min(100, (b.spent / b.limitAmount) * 100) : 0;
                const over = b.spent > b.limitAmount;
                const warn = !over && pct >= 80;
                return (
                  <div key={b.budgetId} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-semibold text-slate-900 dark:text-neutral-100 truncate">
                        {b.categoryName}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-neutral-200 shrink-0">
                        {formatMoney(b.spent, cur)} / {formatMoney(b.limitAmount, cur)}
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-200 dark:bg-neutral-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          over ? 'bg-rose-500' : warn ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-neutral-300 flex justify-between">
                      <span className={over ? 'text-rose-600 dark:text-rose-400' : warn ? 'text-amber-700 dark:text-amber-400' : ''}>
                        {over ? 'Over budget' : warn ? 'Near limit' : 'On track'}
                      </span>
                      <span className="font-mono tabular-nums">
                        {b.remaining >= 0
                          ? `${formatMoney(b.remaining, cur)} left`
                          : `${formatMoney(-b.remaining, cur)} over`}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
