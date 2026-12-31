"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Download } from "lucide-react";
import { api } from "@/lib/api";
import { downloadCsv, formatMoney, formatNumber } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { AccessDeniedCard, ErrorState, Skeleton } from "@/components/ui/feedback";

export default function ReportsPage() {
  const { hasAnyRole, hasRole } = useAuth();
  const canAccess = hasAnyRole("ADMIN", "COMPLIANCE_OFFICER");
  const isCompliance = hasRole("COMPLIANCE_OFFICER");

  const [days, setDays] = useState(30);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["reports", "summary", days],
    queryFn: () => api.reportsSummary(days),
    enabled: canAccess,
  });

  if (!canAccess) {
    return <AccessDeniedCard requiredRoles="ADMIN or COMPLIANCE_OFFICER" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Financial Reconciliation &amp; Reports</h1>
          <p className="text-xs text-[#929BB5]">Vault-cash parity verification, volume analytics, and top liquidity accounts.</p>
        </div>
        <div className="flex gap-2">
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="h-8 w-32">
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="365">Last 365 days</option>
          </Select>
          <Button
            variant="secondary"
            size="sm"
            disabled={!data}
            onClick={() =>
              data &&
              downloadCsv("apexledger_reconciliation.csv", data.reconciliation as unknown as Record<string, unknown>[])
            }
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
        </div>
      </div>

      {isLoading ? (
        <Skeleton className="h-72" />
      ) : error || !data ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load reports"} onRetry={() => refetch()} />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Vault Cash vs. Customer Liabilities Parity</CardTitle>
              <CardDescription>Zero-variance proof that customer balances equal net bank vault movements</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] text-[#929BB5]">
                    <tr>
                      <th className="px-4 py-3">Currency</th>
                      <th className="px-4 py-3 text-right">Accounts</th>
                      <th className="px-4 py-3 text-right">Customer Liabilities</th>
                      <th className="px-4 py-3 text-right">Vault Cash Assets</th>
                      <th className="px-4 py-3 text-right">Variance</th>
                      <th className="px-4 py-3 text-right">Parity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1A213A]">
                    {data.reconciliation.map((r) => (
                      <tr key={r.currency_code}>
                        <td className="px-4 py-3 font-mono font-semibold text-[#7DA0FF]">{r.currency_code}</td>
                        <td className="px-4 py-3 text-right font-mono">{formatNumber(r.account_count)}</td>
                        <td className="px-4 py-3 text-right font-mono">{formatMoney(r.customer_liabilities, r.currency_code)}</td>
                        <td className="px-4 py-3 text-right font-mono">{formatMoney(r.vault_cash_assets, r.currency_code)}</td>
                        <td className="px-4 py-3 text-right font-mono">{formatMoney(r.variance, r.currency_code)}</td>
                        <td className="px-4 py-3 text-right">
                          <Badge variant={r.balanced ? "green" : "red"}>
                            <CheckCircle2 className="h-3 w-3" />
                            {r.balanced ? "BALANCED" : "VARIANCE"}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Transaction Breakdown ({days}d)</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] text-[#929BB5]">
                      <tr>
                        <th className="px-4 py-2.5">Type</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Count</th>
                        <th className="px-4 py-2.5 text-right">Volume</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1A213A]">
                      {data.transaction_breakdown.map((row, idx) => (
                        <tr key={idx}>
                          <td className="px-4 py-2.5"><StatusBadge status={row.transaction_type} /></td>
                          <td className="px-4 py-2.5"><StatusBadge status={row.status} /></td>
                          <td className="px-4 py-2.5 text-right font-mono">{formatNumber(row.tx_count)}</td>
                          <td className="px-4 py-2.5 text-right font-mono">{formatMoney(row.total_amount, row.currency_code)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Top Accounts by Derived Balance</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] text-[#929BB5]">
                      <tr>
                        <th className="px-4 py-2.5">Account</th>
                        <th className="px-4 py-2.5">Holder</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1A213A]">
                      {data.top_accounts.map((a) => (
                        <tr key={a.account_number}>
                          <td className="px-4 py-2.5 font-mono text-[#7DA0FF]">{a.account_number}</td>
                          <td className="px-4 py-2.5 text-[#CBD3EC]">{a.full_name}</td>
                          <td className="px-4 py-2.5"><StatusBadge status={a.status} /></td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold text-[#45D4D9]">
                            {formatMoney(a.balance, a.currency_code)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </div>

          {isCompliance && data.alert_breakdown.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Fraud Alert Summary by Rule (Compliance Only)</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-3">
                {data.alert_breakdown.map((ab, idx) => (
                  <div key={idx} className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold">{ab.rule_code}</span>
                      <StatusBadge status={ab.alert_status} />
                    </div>
                    <div className="mt-1 font-mono text-base font-semibold text-[#45D4D9]">{ab.count}</div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
