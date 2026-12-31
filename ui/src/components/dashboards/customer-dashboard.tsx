"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ArrowUpRight, CreditCard, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { formatDateTime, formatMoney, formatShortDate } from "@/lib/format";
import { parseMinorUnits, toChartPlotValue } from "@/lib/money";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { TransactionDetailModal } from "@/components/transactions/transaction-detail-drawer";

export function CustomerDashboardView() {
  const [days, setDays] = useState<number>(30);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["dashboard", "customer", days],
    queryFn: () => api.customerDashboard({ days }),
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-28" />)}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (error || !data) {
    return <ErrorState message={error instanceof Error ? error.message : "Failed to load customer dashboard"} onRetry={() => refetch()} />;
  }

  const primaryBalance = data.balances_by_currency[0];
  const primaryFlow = data.period_cashflow[0];
  const hasZeroBalance =
    data.accounts.length > 0 &&
    data.accounts.every((a) => parseMinorUnits(a.balance) === BigInt(0));
  const chartData = data.daily_cashflow
    .filter((d) => !primaryBalance || d.currency_code === primaryBalance.currency_code)
    .map((d) => ({
      label: formatShortDate(d.day),
      receivedRaw: d.received_amount,
      sentRaw: d.sent_amount,
      received: toChartPlotValue(d.received_amount),
      sent: toChartPlotValue(d.sent_amount),
    }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Customer Portfolio</h1>
          <p className="text-xs text-[#929BB5]">Derived balances, cashflow, and statements strictly scoped to your accounts.</p>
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
          <Link href="/transfers">
            <Button size="sm">
              <ArrowLeftRight className="h-3.5 w-3.5" />
              New Transfer
            </Button>
          </Link>
        </div>
      </div>

      {/* Zero-balance onboarding notice */}
      {hasZeroBalance && (
        <div
          role="status"
          className="rounded-2xl border border-[#4169FF]/35 bg-[#4169FF]/10 px-4 py-3.5 text-xs text-[#CBD3EC]"
        >
          <div className="font-semibold text-[#F3F5FC]">Your account is active and ready for funding</div>
          <p className="mt-1 text-[#929BB5]">
            Your available derived balance is currently{" "}
            <strong className="font-mono text-[#45D4D9]">
              {primaryBalance ? formatMoney(primaryBalance.total_balance, primaryBalance.currency_code) : "0.00"}
            </strong>
            . A <strong className="text-[#F3F5FC]">Teller or Administrator</strong> must deposit funds into your account (
            <span className="font-mono text-[#F3F5FC]">{data.accounts[0]?.account_number}</span>) before you can make outgoing transfers.
          </p>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Total Balance ({primaryBalance?.currency_code || "PKR"})</span>
              <Wallet className="h-4 w-4 text-[#4169FF]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl tabular-nums">
              {primaryBalance ? formatMoney(primaryBalance.total_balance, primaryBalance.currency_code) : "PKR 0.00"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {data.balances_by_currency.slice(1).map((b) => (
              <span key={b.currency_code} className="mr-2 font-mono text-[#45D4D9]">
                + {formatMoney(b.total_balance, b.currency_code)}
              </span>
            ))}
            {data.balances_by_currency.length <= 1 && "Computed live from journal_entries"}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Owned Accounts</span>
              <CreditCard className="h-4 w-4 text-[#876BFF]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl tabular-nums">{data.owned_accounts_count}</CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {data.accounts.filter((a) => a.status === "ACTIVE").length} active ·{" "}
            {data.accounts.filter((a) => a.status === "FROZEN").length} frozen
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Received ({days}d)</span>
              <TrendingUp className="h-4 w-4 text-[#16C784]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl text-[#16C784] tabular-nums">
              {primaryFlow ? formatMoney(primaryFlow.received_total, primaryFlow.currency_code) : "PKR 0.00"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Credits to owned accounts</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Sent ({days}d)</span>
              <TrendingDown className="h-4 w-4 text-[#F5A623]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl text-[#F5A623] tabular-nums">
              {primaryFlow ? formatMoney(primaryFlow.sent_total, primaryFlow.currency_code) : "PKR 0.00"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Debits from owned accounts</CardContent>
        </Card>
      </div>

      {/* Cashflow Chart + Account Cards */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Personal Cashflow ({primaryBalance?.currency_code || "PKR"})</CardTitle>
            <CardDescription>Daily credits received vs. debits transferred</CardDescription>
          </CardHeader>
          <CardContent>
            {chartData.length === 0 ? (
              <EmptyState title="No cashflow in window" description="Execute a transfer or deposit to view daily cashflow curves." />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="custRec" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#16C784" stopOpacity={0.32} />
                        <stop offset="95%" stopColor="#16C784" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="custSent" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#876BFF" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#876BFF" stopOpacity={0.01} />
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
                      formatter={(_val: number, name: string, item) => {
                        const p = item?.payload as { receivedRaw?: string; sentRaw?: string };
                        const ccy = primaryBalance?.currency_code || "PKR";
                        return [
                          formatMoney(name === "received" ? p?.receivedRaw : p?.sentRaw, ccy),
                          name === "received" ? "Received" : "Sent",
                        ];
                      }}
                    />
                    <Area type="monotone" dataKey="received" stroke="#16C784" strokeWidth={2} fill="url(#custRec)" isAnimationActive={false} />
                    <Area type="monotone" dataKey="sent" stroke="#876BFF" strokeWidth={2} fill="url(#custSent)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Your Accounts</CardTitle>
            <CardDescription>Click an account for statement &amp; CSV export</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {data.accounts.map((a) => (
              <Link
                key={a.account_id}
                href={`/accounts?selected=${encodeURIComponent(a.account_number)}`}
                className="flex items-center justify-between rounded-xl border border-[#222B4A] bg-[#0D1120] px-3.5 py-3 transition-colors hover:border-[#4169FF]/50 hover:bg-[#151B32]"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#F3F5FC]">{a.account_number}</span>
                    <StatusBadge status={a.status} />
                  </div>
                  <div className="mt-1 text-[11px] text-[#7E88A6]">
                    {a.account_type} · Daily limit {formatMoney(a.daily_transfer_limit, a.currency_code)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-xs font-semibold text-[#45D4D9] tabular-nums">
                    {formatMoney(a.balance, a.currency_code)}
                  </div>
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-[#7DA0FF]">
                    Statement <ArrowUpRight className="h-3 w-3" />
                  </span>
                </div>
              </Link>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Recent Activity */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Recent Activity</CardTitle>
            <CardDescription>Latest posted and reversed entries on your accounts</CardDescription>
          </div>
          <Link href="/transactions" className="text-xs font-medium text-[#7DA0FF] hover:underline">
            View all transactions
          </Link>
        </CardHeader>
        <CardContent>
          {data.recent_activity.length === 0 ? (
            <EmptyState title="No recent activity" description="Your posted deposits and transfers will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="py-2 pr-3">Reference</th>
                    <th className="py-2 pr-3">Account</th>
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Side</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Timestamp</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {data.recent_activity.map((item, idx) => (
                    <tr
                      key={`${item.transaction_id}-${idx}`}
                      onClick={() => setSelectedTxId(item.transaction_id)}
                      className="cursor-pointer transition-colors hover:bg-[#151B32]/70"
                    >
                      <td className="py-2.5 pr-3 font-mono text-[#7DA0FF]">{item.reference_code}</td>
                      <td className="py-2.5 pr-3 font-mono">{item.account_number}</td>
                      <td className="py-2.5 pr-3"><StatusBadge status={item.transaction_type} /></td>
                      <td className="py-2.5 pr-3">
                        <Badge variant={item.entry_type === "CREDIT" ? "green" : "amber"}>{item.entry_type}</Badge>
                      </td>
                      <td className="py-2.5 pr-3"><StatusBadge status={item.status} /></td>
                      <td className="py-2.5 pr-3 text-[#929BB5]">{formatDateTime(item.created_at)}</td>
                      <td className="py-2.5 text-right font-mono font-semibold tabular-nums">
                        {formatMoney(item.amount, item.currency_code)}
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
