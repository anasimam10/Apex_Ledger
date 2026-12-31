"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  CheckCircle2,
  CreditCard,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import { api } from "@/lib/api";
import { formatDateTime, formatMoney, formatNumber } from "@/lib/format";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, Skeleton } from "@/components/ui/feedback";
import { VolumeChart } from "@/components/charts/volume-chart";
import { DistributionCharts } from "@/components/charts/distribution-charts";
import { TransactionDetailModal } from "@/components/transactions/transaction-detail-drawer";

export function AdminDashboardView() {
  const [days, setDays] = useState(30);
  const [customMode, setCustomMode] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  const rangeParams =
    customMode && startDate && endDate ? { start_date: startDate, end_date: endDate } : { days };

  const { data: overview, isLoading, error, refetch } = useQuery({
    queryKey: ["dashboard", "admin", rangeParams],
    queryFn: () => api.adminDashboard(rangeParams),
  });

  const { data: recentTx } = useQuery({
    queryKey: ["transactions", "admin-recent"],
    queryFn: () => api.transactions({ page: 1, page_size: 8 }),
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-28" />)}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (error || !overview) {
    return <ErrorState message={error instanceof Error ? error.message : "Failed to load admin dashboard"} onRetry={() => refetch()} />;
  }

  const primaryVol = overview.kpis.volume_by_currency[0];
  const integrityOk = overview.kpis.ledger_integrity.is_valid;

  return (
    <div className="space-y-5">
      {/* System Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#1E2642] bg-[#101426]/90 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5 text-[#CBD3EC]">
            <span className="h-2 w-2 rounded-full bg-[#16C784]" />
            PostgreSQL 16 Connected
          </span>
          <span className="inline-flex items-center gap-1.5 text-[#CBD3EC]">
            <ShieldCheck className={`h-3.5 w-3.5 ${integrityOk ? "text-[#16C784]" : "text-[#E45B68]"}`} />
            Ledger Integrity:{" "}
            <strong className={integrityOk ? "text-[#16C784]" : "text-[#E45B68]"}>
              {integrityOk ? "Verified" : "Attention Needed"}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[#929BB5]">
            <ShieldAlert className="h-3.5 w-3.5 text-[#F5A623]" />
            Open Alerts: <strong className="font-mono text-[#F3F5FC]">{overview.kpis.open_alerts}</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-0.5">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => {
                  setCustomMode(false);
                  setDays(d);
                }}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                  !customMode && days === d ? "bg-[#4169FF] text-white" : "text-[#929BB5] hover:text-white"
                }`}
              >
                {d}d
              </button>
            ))}
            <button
              type="button"
              onClick={() => setCustomMode((v) => !v)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                customMode ? "bg-[#4169FF] text-white" : "text-[#929BB5] hover:text-white"
              }`}
            >
              Custom
            </button>
          </div>
          {customMode && (
            <div className="flex items-center gap-1.5">
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="h-7 w-32 text-[11px]" />
              <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="h-7 w-32 text-[11px]" />
            </div>
          )}
        </div>
      </div>

      {/* 5 KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Transaction Volume</span>
              <TrendingUp className="h-4 w-4 text-[#4169FF]" />
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {primaryVol ? formatMoney(primaryVol.volume, primaryVol.currency_code) : "PKR 0.00"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {overview.kpis.volume_by_currency.slice(1).map((v) => (
              <span key={v.currency_code} className="mr-2 font-mono text-[#45D4D9]">
                + {formatMoney(v.volume, v.currency_code)}
              </span>
            ))}
            {overview.kpis.volume_by_currency.length <= 1 && "Double-entry ledger debits"}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Total Transactions</span>
              <Activity className="h-4 w-4 text-[#876BFF]" />
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {formatNumber(overview.kpis.total_transactions)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {overview.kpis.posted_transactions} posted · {overview.kpis.recent_reversals} reversals
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Posted Rate</span>
              <CheckCircle2 className="h-4 w-4 text-[#16C784]" />
            </CardDescription>
            <CardTitle className="font-mono text-lg text-[#16C784] tabular-nums">
              {overview.kpis.success_rate_pct}%
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Non-reversed posted headers</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Active Accounts</span>
              <CreditCard className="h-4 w-4 text-[#45D4D9]" />
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {formatNumber(overview.kpis.accounts.active_accounts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {overview.kpis.accounts.total_accounts} total · {overview.kpis.accounts.frozen_accounts} frozen
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Ledger Integrity</span>
              <ShieldCheck className="h-4 w-4 text-[#16C784]" />
            </CardDescription>
            <CardTitle className={`font-mono text-lg ${integrityOk ? "text-[#16C784]" : "text-[#E45B68]"}`}>
              {integrityOk ? "HEALTHY" : "BROKEN"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {formatNumber(overview.kpis.ledger_integrity.audit_records)} chained audit records
          </CardContent>
        </Card>
      </div>

      {/* Main Volume Chart */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Transaction Activity &amp; Liquidity Throughput</CardTitle>
            <CardDescription>Daily ledger debit volume grouped by currency</CardDescription>
          </div>
          <div className="flex gap-2">
            <Link href="/accounts"><Button variant="secondary" size="sm">Manage Accounts</Button></Link>
            <Link href="/users"><Button variant="secondary" size="sm"><Users className="h-3.5 w-3.5" />Users</Button></Link>
          </div>
        </CardHeader>
        <CardContent>
          <VolumeChart data={overview.daily_activity} />
        </CardContent>
      </Card>

      <DistributionCharts
        distributions={overview.distributions}
        volumeByCurrency={overview.kpis.volume_by_currency}
      />

      {/* Recent Operations */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Recent Banking Operations</CardTitle>
            <CardDescription>Click any transaction row to inspect journal entries or execute an authorized reversal</CardDescription>
          </div>
          <Link href="/transactions" className="text-xs font-medium text-[#7DA0FF] hover:underline">
            Full Transaction Browser
          </Link>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1E2642] text-[11px] font-medium text-[#929BB5]">
                <tr>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Flow</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A213A]">
                {(recentTx?.items || []).map((tx) => (
                  <tr
                    key={tx.transaction_id}
                    onClick={() => setSelectedTxId(tx.transaction_id)}
                    className="cursor-pointer transition-colors hover:bg-[#151B32]/70"
                  >
                    <td className="py-2.5 pr-3 font-mono text-[#7DA0FF]">{tx.reference_code}</td>
                    <td className="py-2.5 pr-3"><StatusBadge status={tx.transaction_type} /></td>
                    <td className="py-2.5 pr-3 font-mono text-[#CBD3EC]">
                      {tx.from_account || "VAULT"} → {tx.to_account || "VAULT"}
                    </td>
                    <td className="py-2.5 pr-3"><StatusBadge status={tx.status} /></td>
                    <td className="py-2.5 pr-3 text-[#929BB5]">{formatDateTime(tx.created_at)}</td>
                    <td className="py-2.5 text-right font-mono font-semibold tabular-nums">
                      {formatMoney(tx.amount, tx.currency_code || "PKR")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <TransactionDetailModal
        txId={selectedTxId}
        open={Boolean(selectedTxId)}
        onClose={() => setSelectedTxId(null)}
        onReversed={() => refetch()}
      />
    </div>
  );
}
