"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Building2, Landmark, PlusCircle, Receipt } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { formatDateTime, formatMoney, formatNumber, formatShortDate } from "@/lib/format";
import { toChartPlotValue } from "@/lib/money";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { TransactionDetailModal } from "@/components/transactions/transaction-detail-drawer";

export function TellerDashboardView() {
  const [days, setDays] = useState(30);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["dashboard", "teller", days],
    queryFn: () => api.tellerDashboard({ days }),
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (error || !data) {
    return <ErrorState message={error instanceof Error ? error.message : "Failed to load teller dashboard"} onRetry={() => refetch()} />;
  }

  const primarySummary = data.deposit_summary_by_currency[0];
  const chartData = data.daily_deposits
    .filter((d) => !primarySummary || d.currency_code === primarySummary.currency_code)
    .map((d) => ({
      label: formatShortDate(d.day),
      volumeRaw: d.deposit_volume,
      volume: toChartPlotValue(d.deposit_volume),
      count: d.deposit_count,
    }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Teller Window Operations</h1>
          <p className="text-xs text-[#929BB5]">Vault cash deposits and customer account lookup within branch window scope.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#222B4A] bg-[#101426] p-0.5">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  days === d ? "bg-[#4169FF] text-white" : "text-[#929BB5] hover:text-white"
                }`}
              >
                {d}d
              </button>
            ))}
          </div>
          <Link href="/deposits">
            <Button size="sm">
              <PlusCircle className="h-3.5 w-3.5" />
              Accept Deposit
            </Button>
          </Link>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Your Deposits ({days}d)</span>
              <Receipt className="h-4 w-4 text-[#45D4D9]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl tabular-nums">
              {primarySummary ? formatMoney(primarySummary.deposit_volume, primarySummary.currency_code) : "PKR 0.00"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {formatNumber(primarySummary?.deposit_count ?? 0)} deposits posted by your teller ID
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Searchable Customer Accounts</span>
              <Building2 className="h-4 w-4 text-[#4169FF]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl tabular-nums">
              {formatNumber(data.accounts.active_accounts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {data.accounts.total_accounts} total · {data.accounts.frozen_accounts} frozen
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Vault Counterparty Rule</span>
              <Landmark className="h-4 w-4 text-[#16C784]" />
            </CardDescription>
            <CardTitle className="font-mono text-base text-[#16C784]">Double-Entry Active</CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            Every deposit debits Vault Cash (1000) &amp; credits Customer Deposit (2000).
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Your Daily Deposit Throughput ({primarySummary?.currency_code || "PKR"})</CardTitle>
          <CardDescription>Aggregated from transactions authored by your session identity</CardDescription>
        </CardHeader>
        <CardContent>
          {chartData.length === 0 ? (
            <EmptyState title="No teller deposits in range" description="Accept a deposit to record vault cash movement." />
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="tellerCyan" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#45D4D9" stopOpacity={0.32} />
                      <stop offset="95%" stopColor="#45D4D9" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2642" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#7E88A6" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#7E88A6" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#151B32",
                      borderColor: "#2A355B",
                      borderRadius: 12,
                      fontSize: 12,
                      color: "#F3F5FC",
                    }}
                    formatter={(_v: number, _n: string, item) => [
                      formatMoney((item?.payload as { volumeRaw?: string })?.volumeRaw, primarySummary?.currency_code || "PKR"),
                      "Deposits",
                    ]}
                  />
                  <Area type="monotone" dataKey="volume" stroke="#45D4D9" strokeWidth={2.2} fill="url(#tellerCyan)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent Window Deposits</CardTitle>
          <CardDescription>Latest deposits accepted under your teller session</CardDescription>
        </CardHeader>
        <CardContent>
          {data.recent_deposits.length === 0 ? (
            <EmptyState title="No deposits yet" description="Use the Deposit workflow to credit an active customer account." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="py-2 pr-3">Reference</th>
                    <th className="py-2 pr-3">Account</th>
                    <th className="py-2 pr-3">Customer</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Timestamp</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {data.recent_deposits.map((d) => (
                    <tr
                      key={d.transaction_id}
                      onClick={() => setSelectedTxId(d.transaction_id)}
                      className="cursor-pointer transition-colors hover:bg-[#151B32]/70"
                    >
                      <td className="py-2.5 pr-3 font-mono text-[#7DA0FF]">{d.reference_code}</td>
                      <td className="py-2.5 pr-3 font-mono">{d.account_number}</td>
                      <td className="py-2.5 pr-3 text-[#CBD3EC]">{d.customer_name}</td>
                      <td className="py-2.5 pr-3"><StatusBadge status={d.status} /></td>
                      <td className="py-2.5 pr-3 text-[#929BB5]">{formatDateTime(d.created_at)}</td>
                      <td className="py-2.5 text-right font-mono font-semibold text-[#16C784] tabular-nums">
                        {formatMoney(d.amount, d.currency_code)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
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
