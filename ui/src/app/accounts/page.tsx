"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Download, Lock, RefreshCw, Search, ShieldAlert, Unlock } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { BankAccount } from "@/lib/types";
import { downloadCsv, formatDateTime, formatMoney } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { AccessDeniedCard, EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";

export default function AccountsPage() {
  const { hasAnyRole, hasRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const canAccess = hasAnyRole("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER");
  const isCustomerOnly = hasRole("CUSTOMER") && !hasAnyRole("TELLER", "ADMIN", "COMPLIANCE_OFFICER");
  const isAdmin = hasRole("ADMIN");
  const canViewRisk = hasAnyRole("ADMIN", "COMPLIANCE_OFFICER");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [currencyFilter, setCurrencyFilter] = useState("ALL");

  const [selectedAcct, setSelectedAcct] = useState<BankAccount | null>(null);
  const [stmtDays, setStmtDays] = useState(31);
  const [statusTarget, setStatusTarget] = useState<{ acct: BankAccount; next: "ACTIVE" | "FROZEN" } | null>(null);
  const [changingStatus, setChangingStatus] = useState(false);

  const { data: accounts, isLoading, error, refetch } = useQuery({
    queryKey: ["accounts", search, statusFilter, currencyFilter],
    queryFn: () => api.accounts({ search, status: statusFilter, currency_code: currencyFilter }),
    enabled: canAccess,
  });

  const activeSelection = useMemo(() => {
    if (!accounts || accounts.length === 0) return null;
    if (selectedAcct) {
      const updated = accounts.find((a) => a.account_number === selectedAcct.account_number);
      if (updated) return updated;
    }
    return isCustomerOnly ? accounts[0] : null;
  }, [accounts, isCustomerOnly, selectedAcct]);

  const { data: statement, isLoading: stmtLoading } = useQuery({
    queryKey: ["statement", activeSelection?.account_number, stmtDays],
    queryFn: () => api.statement(activeSelection!.account_number, { days: stmtDays }),
    enabled: Boolean(isCustomerOnly && activeSelection?.account_number),
  });

  if (!canAccess) {
    return <AccessDeniedCard requiredRoles="CUSTOMER, TELLER, ADMIN, or COMPLIANCE_OFFICER" />;
  }

  const handleStatusChange = async () => {
    if (!statusTarget) return;
    setChangingStatus(true);
    try {
      await api.setAccountStatus(statusTarget.acct.account_number, statusTarget.next);
      toast({
        kind: "success",
        title: `Account ${statusTarget.acct.account_number} ${statusTarget.next}`,
        description: "Updated in PostgreSQL and recorded in ledger_audit_log.",
      });
      setStatusTarget(null);
      await queryClient.invalidateQueries({ queryKey: ["accounts"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (err) {
      const msg = err instanceof ApiError ? `${err.code}: ${err.message}` : "Failed to update account status";
      toast({ kind: "error", title: "Status update refused", description: msg });
    } finally {
      setChangingStatus(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">
            {isCustomerOnly ? "My Accounts & Statements" : "Customer Accounts"}
          </h1>
          <p className="text-xs text-[#929BB5]">
            Balances derived live from v_account_balances.
            {isAdmin ? " Administrators may freeze or re-activate accounts." : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasRole("CUSTOMER") && (
            <Link href="/transfers">
              <Button size="sm">
                <ArrowLeftRight className="h-3.5 w-3.5" />
                Send Transfer
              </Button>
            </Link>
          )}
          <Button variant="secondary" size="sm" onClick={() => refetch()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      {!isCustomerOnly && (
        <Card>
          <CardContent className="grid gap-3 pt-5 sm:grid-cols-4">
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#647093]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search account number, holder name, email..."
                className="pl-8"
              />
            </div>
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="FROZEN">FROZEN</option>
              <option value="CLOSED">CLOSED</option>
            </Select>
            <Select value={currencyFilter} onChange={(e) => setCurrencyFilter(e.target.value)}>
              <option value="ALL">All Currencies</option>
              <option value="PKR">PKR</option>
              <option value="USD">USD</option>
            </Select>
          </CardContent>
        </Card>
      )}

      {isLoading ? (
        <Skeleton className="h-64" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load accounts"} onRetry={() => refetch()} />
      ) : !accounts || accounts.length === 0 ? (
        <EmptyState title="No matching accounts" description="Adjust search or currency filters to view accounts." />
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="px-4 py-3">Account</th>
                    <th className="px-4 py-3">Holder</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Derived Balance</th>
                    <th className="px-4 py-3 text-right">Single / Daily Limit</th>
                    {canViewRisk && <th className="px-4 py-3 text-right">Risk</th>}
                    {isAdmin && <th className="px-4 py-3 text-right">Control</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {accounts.map((a) => (
                    <tr
                      key={a.account_id}
                      onClick={() => setSelectedAcct(a)}
                      className={`cursor-pointer transition-colors hover:bg-[#151B32]/65 ${
                        activeSelection?.account_number === a.account_number ? "bg-[#4169FF]/10" : ""
                      }`}
                    >
                      <td className="px-4 py-3 font-mono font-semibold text-[#7DA0FF]">{a.account_number}</td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-[#F3F5FC]">{a.full_name}</div>
                        <div className="text-[11px] text-[#7E88A6]">{a.owner_email || "Protected"}</div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant="outline">{a.account_type}</Badge>
                      </td>
                      <td className="px-4 py-3"><StatusBadge status={a.status} /></td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#45D4D9] tabular-nums">
                        {formatMoney(a.balance, a.currency_code)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-[#929BB5] tabular-nums">
                        {formatMoney(a.single_transfer_limit, a.currency_code)} / {formatMoney(a.daily_transfer_limit, a.currency_code)}
                      </td>
                      {canViewRisk && (
                        <td className="px-4 py-3 text-right font-mono text-[#CBD3EC]">
                          {a.risk_score ?? "—"}
                        </td>
                      )}
                      {isAdmin && (
                        <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                          {a.status === "ACTIVE" && (
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => setStatusTarget({ acct: a, next: "FROZEN" })}
                            >
                              <Lock className="h-3 w-3" />
                              Freeze
                            </Button>
                          )}
                          {a.status === "FROZEN" && (
                            <Button
                              variant="success"
                              size="sm"
                              onClick={() => setStatusTarget({ acct: a, next: "ACTIVE" })}
                            >
                              <Unlock className="h-3 w-3" />
                              Activate
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Customer Statement Panel */}
      {isCustomerOnly && activeSelection && (
        <Card>
          <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3">
            <div>
              <CardTitle>Statement · {activeSelection.account_number}</CardTitle>
              <CardDescription>
                Partition-pruned ledger entries for {activeSelection.account_number}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Select
                value={String(stmtDays)}
                onChange={(e) => setStmtDays(Number(e.target.value))}
                className="h-8 w-32"
              >
                <option value="7">Last 7 days</option>
                <option value="31">Last 31 days</option>
                <option value="90">Last 90 days</option>
                <option value="365">Last 365 days</option>
              </Select>
              <Button
                variant="secondary"
                size="sm"
                disabled={!statement || statement.lines.length === 0}
                onClick={() =>
                  statement &&
                  downloadCsv(
                    `statement_${statement.account_number}.csv`,
                    statement.lines as unknown as Record<string, unknown>[]
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {stmtLoading ? (
              <Skeleton className="h-40" />
            ) : !statement || statement.lines.length === 0 ? (
              <EmptyState title="No statement lines in window" description="Select a wider period or post a transaction." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E2642] text-[11px] text-[#929BB5]">
                    <tr>
                      <th className="py-2 pr-3">Reference</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3">Entry</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Description</th>
                      <th className="py-2 pr-3">Timestamp</th>
                      <th className="py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1A213A]">
                    {statement.lines.map((line) => (
                      <tr key={line.entry_id}>
                        <td className="py-2.5 pr-3 font-mono text-[#7DA0FF]">{line.reference_code}</td>
                        <td className="py-2.5 pr-3"><StatusBadge status={line.transaction_type} /></td>
                        <td className="py-2.5 pr-3">
                          <Badge variant={line.entry_type === "CREDIT" ? "green" : "amber"}>{line.entry_type}</Badge>
                        </td>
                        <td className="py-2.5 pr-3"><StatusBadge status={line.transaction_status} /></td>
                        <td className="py-2.5 pr-3 text-[#929BB5]">{line.description || "—"}</td>
                        <td className="py-2.5 pr-3 text-[#929BB5]">{formatDateTime(line.created_at)}</td>
                        <td className="py-2.5 text-right font-mono font-semibold tabular-nums">
                          {formatMoney(line.amount, statement.currency_code)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ADMIN Freeze / Activate Modal */}
      <Modal
        open={Boolean(statusTarget)}
        onClose={() => setStatusTarget(null)}
        title={`Confirm Account ${statusTarget?.next === "FROZEN" ? "Freeze" : "Activation"}`}
        subtitle={statusTarget ? `Target: ${statusTarget.acct.account_number}` : undefined}
        maxWidth="max-w-md"
      >
        {statusTarget && (
          <div className="space-y-4 text-xs">
            <div className="flex items-start gap-2.5 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/10 p-3.5 text-[#CBD3EC]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F5A623]" />
              <div>
                {statusTarget.next === "FROZEN"
                  ? "Freezing this account immediately blocks all PostgreSQL transfers and deposits involving it until re-activated by an Administrator."
                  : "Re-activating this account restores transfer and deposit eligibility."}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setStatusTarget(null)}>Cancel</Button>
              <Button
                variant={statusTarget.next === "FROZEN" ? "danger" : "success"}
                onClick={handleStatusChange}
                disabled={changingStatus}
              >
                {changingStatus ? "Updating PostgreSQL..." : `Confirm ${statusTarget.next}`}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
