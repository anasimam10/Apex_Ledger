"use client";

import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw, Search, ShieldAlert } from "lucide-react";
import { api } from "@/lib/api";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { AccessDeniedCard, EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { TransactionDetailModal } from "@/components/transactions/transaction-detail-drawer";

export default function TransactionsPage() {
  const { hasAnyRole, hasRole } = useAuth();
  const canAccess = hasAnyRole("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER");
  const canSeeFraud = hasRole("COMPLIANCE_OFFICER");

  const [search, setSearch] = useState("");
  const [txType, setTxType] = useState("ALL");
  const [status, setStatus] = useState("ALL");
  const [currencyCode, setCurrencyCode] = useState("ALL");
  const [accountNumber, setAccountNumber] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState("desc");
  const [page, setPage] = useState(1);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("search");
    if (q) setSearch(q);
  }, []);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["transactions", search, txType, status, currencyCode, accountNumber, startDate, endDate, sortBy, sortDir, page],
    queryFn: () =>
      api.transactions({
        search: search || undefined,
        tx_type: txType,
        status,
        currency_code: currencyCode,
        account_number: accountNumber || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        sort_by: sortBy,
        sort_dir: sortDir,
        page,
        page_size: 20,
      }),
    enabled: canAccess,
  });

  if (!canAccess) {
    return <AccessDeniedCard requiredRoles="CUSTOMER, TELLER, ADMIN, or COMPLIANCE_OFFICER" />;
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Transactions Explorer</h1>
          <p className="text-xs text-[#929BB5]">
            Role-scoped double-entry ledger transactions. Click any row to inspect journal lines.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => refetch()}>
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </Button>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#647093]" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Reference, UUID, account, description..."
              className="pl-8"
            />
          </div>
          <Select value={txType} onChange={(e) => { setTxType(e.target.value); setPage(1); }}>
            <option value="ALL">All Types</option>
            <option value="TRANSFER">TRANSFER</option>
            <option value="DEPOSIT">DEPOSIT</option>
            <option value="REVERSAL">REVERSAL</option>
          </Select>
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="ALL">All Statuses</option>
            <option value="POSTED">POSTED</option>
            <option value="REVERSED">REVERSED</option>
          </Select>
          <Select value={currencyCode} onChange={(e) => { setCurrencyCode(e.target.value); setPage(1); }}>
            <option value="ALL">All Currencies</option>
            <option value="PKR">PKR</option>
            <option value="USD">USD</option>
          </Select>
          <Select value={`${sortBy}:${sortDir}`} onChange={(e) => {
            const [col, dir] = e.target.value.split(":");
            setSortBy(col);
            setSortDir(dir);
            setPage(1);
          }}>
            <option value="created_at:desc">Newest first</option>
            <option value="created_at:asc">Oldest first</option>
            <option value="amount:desc">Highest amount</option>
            <option value="amount:asc">Lowest amount</option>
          </Select>
          <Input
            value={accountNumber}
            onChange={(e) => { setAccountNumber(e.target.value.toUpperCase()); setPage(1); }}
            placeholder="Filter account (e.g. ACC-0001)"
            className="font-mono"
          />
          <Input type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); setPage(1); }} />
          <Input type="date" value={endDate} onChange={(e) => { setEndDate(e.target.value); setPage(1); }} />
        </CardContent>
      </Card>

      {isLoading ? (
        <Skeleton className="h-72" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load transactions"} onRetry={() => refetch()} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState title="No matching transactions" description="Adjust filters or date range to inspect ledger transactions." />
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">From → To</th>
                    <th className="px-4 py-3">Status</th>
                    {canSeeFraud && <th className="px-4 py-3">Risk</th>}
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {data.items.map((tx) => (
                    <tr
                      key={tx.transaction_id}
                      onClick={() => setSelectedTxId(tx.transaction_id)}
                      className="cursor-pointer transition-colors hover:bg-[#151B32]/65"
                    >
                      <td className="px-4 py-3 font-mono font-medium text-[#7DA0FF]">{tx.reference_code}</td>
                      <td className="px-4 py-3"><StatusBadge status={tx.transaction_type} /></td>
                      <td className="px-4 py-3 font-mono text-[#CBD3EC]">
                        {tx.from_account || "VAULT"} → {tx.to_account || "VAULT"}
                      </td>
                      <td className="px-4 py-3"><StatusBadge status={tx.status} /></td>
                      {canSeeFraud && (
                        <td className="px-4 py-3">
                          {tx.alert_count > 0 ? (
                            <Badge variant={tx.alert_severity === "HIGH" ? "red" : "amber"}>
                              <ShieldAlert className="h-3 w-3" />
                              {tx.alert_count} alert
                            </Badge>
                          ) : (
                            <span className="text-[#647093]">Clear</span>
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3 text-[#929BB5]">{formatDateTime(tx.created_at)}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#F3F5FC] tabular-nums">
                        {formatMoney(tx.amount, tx.currency_code || "PKR")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-[#1E2642] px-4 py-3 text-xs text-[#929BB5]">
              <span>
                Showing page {data.page} of {totalPages} ({data.total} total)
              </span>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <TransactionDetailModal
        txId={selectedTxId}
        open={Boolean(selectedTxId)}
        onClose={() => setSelectedTxId(null)}
        onReversed={() => refetch()}
      />
    </div>
  );
}
