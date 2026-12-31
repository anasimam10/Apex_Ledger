"use client";

import React, { useCallback, useEffect, useState } from "react";
import { RotateCcw, ShieldAlert } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import type { TransactionDetail } from "@/lib/types";
import { formatDateTime, formatMoney } from "@/lib/format";
import { minorUnitsToDecimalString, parseMinorUnits } from "@/lib/money";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { Modal } from "@/components/ui/modal";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorState, Skeleton } from "@/components/ui/feedback";

export function TransactionDetailModal({
  txId,
  open,
  onClose,
  onReversed,
}: {
  txId: string | null;
  open: boolean;
  onClose: () => void;
  onReversed?: () => void;
}) {
  const { hasAnyRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const canReverse = hasAnyRole("ADMIN", "COMPLIANCE_OFFICER");

  const [detail, setDetail] = useState<TransactionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showReverseConfirm, setShowReverseConfirm] = useState(false);
  const [reason, setReason] = useState("Operational correction / authorized dispute reversal");
  const [reversing, setReversing] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!txId || !open) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api.transactionDetail(txId);
      setDetail(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load transaction");
    } finally {
      setLoading(false);
    }
  }, [txId, open]);

  useEffect(() => {
    setShowReverseConfirm(false);
    loadDetail();
  }, [loadDetail]);

  const handleReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setReversing(true);
    try {
      const res = await api.reverse(detail.transaction_id, reason.trim());
      toast({
        kind: "success",
        title: "Compensating reversal posted",
        description: `Reversal transaction ${res.reversal_transaction_id} created without modifying original journal rows.`,
      });
      setShowReverseConfirm(false);
      await loadDetail();
      await queryClient.invalidateQueries();
      onReversed?.();
    } catch (err) {
      const msg = err instanceof ApiError ? `${err.code}: ${err.message}` : "Reversal failed";
      toast({ kind: "error", title: "Reversal refused by database", description: msg });
    } finally {
      setReversing(false);
    }
  };

  let debitMinor = BigInt(0);
  let creditMinor = BigInt(0);
  if (detail) {
    for (const line of detail.journal_entries) {
      if (line.entry_type === "DEBIT") debitMinor += parseMinorUnits(line.amount);
      if (line.entry_type === "CREDIT") creditMinor += parseMinorUnits(line.amount);
    }
  }
  const debitTotalStr = minorUnitsToDecimalString(debitMinor);
  const ccy = detail?.journal_entries[0]?.currency_code || "PKR";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={detail ? `Transaction ${detail.reference_code}` : "Transaction Details"}
      subtitle={txId ? `UUID: ${txId}` : undefined}
      maxWidth="max-w-3xl"
    >
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadDetail} />
      ) : detail ? (
        <div className="space-y-5 text-xs">
          {/* Header Metadata */}
          <div className="grid gap-3 rounded-xl border border-[#222B4A] bg-[#0D1120] p-4 sm:grid-cols-4">
            <div>
              <div className="text-[10px] font-medium uppercase text-[#7E88A6]">Type / Status</div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <StatusBadge status={detail.transaction_type} />
                <StatusBadge status={detail.status} />
              </div>
            </div>
            <div>
              <div className="text-[10px] font-medium uppercase text-[#7E88A6]">Amount</div>
              <div className="mt-1.5 font-mono text-sm font-semibold text-[#F3F5FC] tabular-nums">
                {formatMoney(debitTotalStr, ccy)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-medium uppercase text-[#7E88A6]">Initiated By</div>
              <div className="mt-1.5 font-medium text-[#CBD3EC]">
                {detail.created_by_email || "Protected"}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-medium uppercase text-[#7E88A6]">Timestamp</div>
              <div className="mt-1.5 text-[#CBD3EC]">{formatDateTime(detail.created_at)}</div>
            </div>
            {detail.description && (
              <div className="sm:col-span-4 border-t border-[#1E2642] pt-2 text-[#929BB5]">
                <span className="font-medium text-[#F3F5FC]">Description:</span> {detail.description}
              </div>
            )}
          </div>

          {/* Double-Entry Journal Lines */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs font-semibold text-[#F3F5FC]">
                Immutable Double-Entry Journal Lines
              </h4>
              <Badge variant={debitMinor === creditMinor ? "green" : "red"}>
                Debits = Credits ({formatMoney(debitTotalStr, ccy)})
              </Badge>
            </div>
            <div className="overflow-x-auto rounded-xl border border-[#222B4A]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#151B32] text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="px-3 py-2">Entry ID</th>
                    <th className="px-3 py-2">Side</th>
                    <th className="px-3 py-2">Account</th>
                    <th className="px-3 py-2">Ledger Category</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {detail.journal_entries.map((line) => (
                    <tr key={line.entry_id} className="bg-[#0D1120]">
                      <td className="px-3 py-2 font-mono text-[#929BB5]">#{line.entry_id}</td>
                      <td className="px-3 py-2">
                        <Badge variant={line.entry_type === "DEBIT" ? "amber" : "green"}>
                          {line.entry_type}
                        </Badge>
                      </td>
                      <td className="px-3 py-2">
                        {line.account_number ? (
                          <div>
                            <span className="font-mono font-medium text-[#F3F5FC]">
                              {line.account_number}
                            </span>
                            {line.customer_name && (
                              <span className="ml-1.5 text-[#7E88A6]">({line.customer_name})</span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#7E88A6] italic">Bank Vault Cash (NULL)</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-[#929BB5]">
                        {line.ledger_account_code} · {line.ledger_account_name}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#F3F5FC] tabular-nums">
                        {formatMoney(line.amount, line.currency_code)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Reversal Info */}
          {detail.reversal && (
            <div className="rounded-xl border border-[#222B4A] bg-[#0D1120] p-3.5">
              <div className="font-semibold text-[#F3F5FC]">Compensating Reversal Link</div>
              <div className="mt-1.5 grid gap-2 text-[#929BB5] sm:grid-cols-2">
                <div>
                  Original TX:{" "}
                  <span className="font-mono text-[#CBD3EC]">
                    {detail.reversal.original_transaction_id}
                  </span>
                </div>
                <div>
                  Reversal TX:{" "}
                  <span className="font-mono text-[#CBD3EC]">
                    {detail.reversal.reversal_transaction_id}
                  </span>
                </div>
                <div>Authorized by: {detail.reversal.authorized_by_email}</div>
                <div>Reversed at: {formatDateTime(detail.reversal.reversed_at)}</div>
                <div className="sm:col-span-2">Reason: {detail.reversal.reason}</div>
              </div>
            </div>
          )}

          {/* Related Fraud Alerts (COMPLIANCE_OFFICER only) */}
          {detail.fraud_alerts.length > 0 && (
            <div className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[#F3F5FC]">
                <ShieldAlert className="h-3.5 w-3.5 text-[#F5A623]" />
                Linked Fraud Alerts ({detail.fraud_alerts.length})
              </h4>
              {detail.fraud_alerts.map((a) => (
                <div
                  key={a.alert_id}
                  className="rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/10 p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#F3F5FC]">
                      Alert #{a.alert_id} · {a.rule_code} ({a.account_number})
                    </span>
                    <div className="flex gap-1.5">
                      <StatusBadge status={a.severity} />
                      <StatusBadge status={a.alert_status} />
                    </div>
                  </div>
                  <pre className="mt-2 overflow-x-auto rounded-lg border border-[#222B4A] bg-[#080B16] p-2.5 font-mono text-[11px] text-[#CBD3EC]">
                    {JSON.stringify(a.evidence, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
          )}

          {/* Compensating Reversal Action (ADMIN / COMPLIANCE_OFFICER only) */}
          {canReverse &&
            detail.status === "POSTED" &&
            (detail.transaction_type === "DEPOSIT" || detail.transaction_type === "TRANSFER") && (
              <div className="border-t border-[#1E2642] pt-4">
                {!showReverseConfirm ? (
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[11px] text-[#929BB5]">
                      Corrections post a new mirrored REVERSAL entry without modifying original ledger rows.
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setShowReverseConfirm(true)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reverse Transaction
                    </Button>
                  </div>
                ) : (
                  <form
                    onSubmit={handleReverse}
                    className="space-y-3 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/10 p-3.5"
                  >
                    <div className="font-semibold text-[#F3F5FC]">
                      Confirm Compensating Reversal
                    </div>
                    <Input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Enter mandatory reversal reason..."
                      minLength={3}
                      required
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowReverseConfirm(false)}
                      >
                        Cancel
                      </Button>
                      <Button type="submit" variant="primary" size="sm" disabled={reversing}>
                        {reversing ? "Posting Reversal…" : "Post Compensating Reversal"}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            )}
        </div>
      ) : null}
    </Modal>
  );
}
