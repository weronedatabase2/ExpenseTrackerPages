import React, { useEffect, useState } from 'react';
import { Pencil, Trash2, Send } from 'lucide-react';
import { apiCall } from '../lib/api';
import { formatDateLabel, formatMoney, formatTimeAgo } from '../lib/format';
import { Sync } from '../lib/sync';
import type { Expense, ExpenseComment, ExpenseSplit, GroupDetail, User } from '../types';
import { Avatar, ConfirmDialog, Modal, inputCls, secondaryBtnCls, useToast } from './UI';

interface ExpenseDetailModalProps {
  expenseId: string | null;
  groupDetail: GroupDetail;
  currentUser: User;
  onClose: () => void;
  onEdit: (expense: Expense) => void;
  onDeleted: () => Promise<void>;
}

export function ExpenseDetailModal({
  expenseId,
  groupDetail,
  currentUser,
  onClose,
  onEdit,
  onDeleted,
}: ExpenseDetailModalProps) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [expense, setExpense] = useState<Expense | null>(null);
  const [splits, setSplits] = useState<ExpenseSplit[]>([]);
  const [comments, setComments] = useState<ExpenseComment[]>([]);
  const [commentText, setCommentText] = useState('');
  const [sendingComment, setSendingComment] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const cur = groupDetail.group.currency;

  const loadDetail = React.useCallback(
    async (targetId: string, silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await apiCall<{
          expense: Expense;
          splits: ExpenseSplit[];
          comments: ExpenseComment[];
        }>('getExpense', {
          expenseId: targetId,
        });
        setExpense(data.expense);
        setSplits(data.splits || []);
        setComments(data.comments || []);
      } catch (err: any) {
        if (err?.code === 'NOT_FOUND') {
          toast('This entry was deleted by another member.', 'info');
          onClose();
          return;
        }
        if (!silent) {
          toast(err?.message || 'Could not load expense details', 'error');
          onClose();
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onClose, toast]
  );

  useEffect(() => {
    if (!expenseId) {
      setExpense(null);
      return;
    }
    setConfirmDelete(false);
    void loadDetail(expenseId, false);
  }, [expenseId, loadDetail]);

  // Live-update open expense details & comments when another member edits or comments
  useEffect(() => {
    if (!expenseId) return;
    let timer: number | null = null;
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail?.groupId !== groupDetail.group.groupId) return;
      if (detail?.action === 'expense.deleted' && detail?.expenseId === expenseId) {
        toast('This entry was deleted by another member.', 'info');
        onClose();
        return;
      }
      if (
        detail?.expenseId &&
        detail.expenseId !== expenseId &&
        detail?.action === 'comment.added'
      ) {
        return;
      }
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void loadDetail(expenseId, true);
      }, 250);
    };
    window.addEventListener('ss:change', onChange);
    return () => {
      window.removeEventListener('ss:change', onChange);
      if (timer) window.clearTimeout(timer);
    };
  }, [expenseId, groupDetail.group.groupId, loadDetail, onClose, toast]);

  function memberName(uid: string) {
    return groupDetail.members.find((m) => m.userId === uid)?.name || '(removed)';
  }

  function walletName(wid?: string) {
    if (!wid) return '—';
    return groupDetail.wallets.find((w) => w.walletId === wid)?.name || 'Archived wallet';
  }

  function categoryLabel(cid: string) {
    const c = groupDetail.categories.find((x) => x.categoryId === cid);
    return c ? `${c.icon} ${c.name}` : 'Uncategorized';
  }

  async function handleSendComment(ev: React.FormEvent) {
    ev.preventDefault();
    const text = commentText.trim();
    if (!text || !expense) return;
    setSendingComment(true);
    try {
      const res = await apiCall<{ comment: ExpenseComment }>('addComment', {
        expenseId: expense.expenseId,
        text,
      });
      setCommentText('');
      setComments((prev) =>
        prev.some((c) => c.commentId === res.comment.commentId) ? prev : [...prev, res.comment]
      );
      Sync.publish(
        groupDetail.group.groupId,
        { action: 'comment.added', expenseId: expense.expenseId },
        currentUser.name
      );
    } catch (err: any) {
      toast(err?.message || 'Could not post comment', 'error');
    } finally {
      setSendingComment(false);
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
      setConfirmDelete(false);
      onClose();
      await onDeleted();
    } catch (err: any) {
      toast(err?.message || 'Delete failed', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const canEdit =
    expense &&
    (String(expense.createdBy) === String(currentUser.userId) || groupDetail.group.isOwner);

  return (
    <>
      <Modal
        open={Boolean(expenseId)}
        title={expense?.note || (expense?.type === 'income' ? 'Income details' : expense?.type === 'transfer' ? 'Transfer details' : 'Expense details')}
        subtitle={expense ? `${formatDateLabel(expense.date)} · ${expense.type}` : undefined}
        onClose={onClose}
      >
        {loading || !expense ? (
          <div className="py-10 text-center text-sm font-medium text-slate-600 dark:text-neutral-300">Loading details…</div>
        ) : (
          <div className="space-y-6">
            {/* Hero amount */}
            <div className="pb-4 border-b border-slate-200 dark:border-neutral-800">
              <div
                className={`font-mono tabular-nums text-3xl font-bold tracking-tight ${
                  expense.type === 'income'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-950 dark:text-white'
                }`}
              >
                {expense.type === 'income' ? '+' : ''}
                {formatMoney(expense.amount, expense.currency)}
              </div>
              {expense.currency !== cur && (
                <p className="text-xs font-mono font-medium tabular-nums text-slate-600 dark:text-neutral-300 mt-1">
                  {formatMoney(expense.baseAmount, cur)} in group currency @ {expense.fxRate}
                </p>
              )}
            </div>

            {/* Metadata list */}
            <dl className="divide-y divide-slate-200 dark:divide-neutral-800 text-sm">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-600 dark:text-neutral-400 font-medium">
                  {expense.type === 'income' ? 'Received by' : expense.type === 'transfer' ? 'Logged by' : 'Paid by'}
                </dt>
                <dd className="font-semibold text-slate-950 dark:text-white">
                  {memberName(expense.payerId)}
                </dd>
              </div>
              {expense.type === 'transfer' ? (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-600 dark:text-neutral-400 font-medium">Wallets</dt>
                  <dd className="font-semibold text-slate-950 dark:text-white">
                    {walletName(expense.walletId)} → {walletName(expense.extra?.toWalletId)}
                  </dd>
                </div>
              ) : (
                <>
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-600 dark:text-neutral-400 font-medium">Category</dt>
                    <dd className="font-semibold text-slate-950 dark:text-white">
                      {categoryLabel(expense.categoryId)}
                    </dd>
                  </div>
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-600 dark:text-neutral-400 font-medium">Wallet</dt>
                    <dd className="font-semibold text-slate-950 dark:text-white">
                      {walletName(expense.walletId)}
                    </dd>
                  </div>
                </>
              )}
              {expense.extra?.recurringId && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-600 dark:text-neutral-400 font-medium">Schedule</dt>
                  <dd className="font-semibold text-slate-950 dark:text-white">Auto-generated recurring</dd>
                </div>
              )}
            </dl>

            {/* Splits */}
            {expense.type === 'expense' && splits.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-slate-700 dark:text-neutral-300 mb-2">
                  Split breakdown · {expense.splitMode || 'equal'}
                </h3>
                <div className="divide-y divide-slate-200 dark:divide-neutral-800 border-[1.5px] border-slate-300 dark:border-neutral-700 rounded-xl overflow-hidden">
                  {splits.map((sp) => (
                    <div
                      key={sp.userId}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-50 dark:bg-[#171717]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar name={sp.name} size="sm" />
                        <span className="text-sm font-semibold text-slate-900 dark:text-neutral-100 truncate">
                          {sp.name}
                          {sp.userId === currentUser.userId && (
                            <span className="text-xs font-medium text-slate-500 dark:text-neutral-400 ml-1">(you)</span>
                          )}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-sm font-bold text-slate-950 dark:text-white">
                        {formatMoney(sp.amountOwed, cur)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Comments */}
            <div>
              <h3 className="text-xs font-semibold text-slate-700 dark:text-neutral-300 mb-2">
                Comments ({comments.length})
              </h3>
              {comments.length > 0 ? (
                <div className="space-y-3 mb-3">
                  {comments.map((c) => (
                    <div key={c.commentId} className="flex items-start gap-2.5">
                      <Avatar name={c.name} size="sm" />
                      <div className="flex-1 min-w-0 bg-slate-100 dark:bg-[#171717] border border-slate-200 dark:border-neutral-700 rounded-xl px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-950 dark:text-white">
                            {c.name}
                          </span>
                          <span className="text-[11px] font-medium text-slate-500 dark:text-neutral-400">{formatTimeAgo(c.createdAt)}</span>
                        </div>
                        <p className="text-sm text-slate-800 dark:text-neutral-200 mt-0.5 break-words">
                          {c.text}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs font-medium text-slate-500 dark:text-neutral-400 mb-3">No comments yet.</p>
              )}

              <form onSubmit={handleSendComment} className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={1000}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Write a comment…"
                  className={inputCls}
                />
                <button
                  type="submit"
                  disabled={sendingComment || !commentText.trim()}
                  aria-label="Send comment"
                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs disabled:opacity-40 transition-colors shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </div>

            {/* Edit / Delete actions */}
            {canEdit && (
              <div className="pt-3 border-t border-slate-200 dark:border-neutral-800 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onEdit(expense);
                  }}
                  className={`${secondaryBtnCls} flex-1`}
                >
                  <Pencil className="w-4 h-4" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border-[1.5px] border-rose-300 dark:border-rose-700/80 bg-rose-50/70 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-sm font-semibold transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  Delete
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        danger
        busy={deleting}
        title="Delete this entry?"
        message="This removes the transaction, its splits, and its comments permanently."
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
