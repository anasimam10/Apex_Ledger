"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, ShieldCheck } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, ApiError } from "@/lib/api";
import { formatDateTime, formatNumber, formatShortDate } from "@/lib/format";
import { useToast } from "@/components/layout/toast-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";

export function ComplianceDashboardView() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [scanning, setScanning] = useState(false);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["dashboard", "compliance"],
    queryFn: () => api.complianceDashboard({ days: 30 }),
  });

  const handleRunScan = async () => {
    setScanning(true);
    try {
      const res = await api.fraudScan();
      const summary = res.map((r) => `${r.rule_code}: ${r.alerts_recorded}`).join(", ");
      toast({
        kind: "success",
        title: "SQL fraud scan completed",
        description: summary || "No new anomalies detected.",
      });
      await queryClient.invalidateQueries({ queryKey: ["dashboard", "compliance"] });
      await queryClient.invalidateQueries({ queryKey: ["fraud"] });
    } catch (err) {
      const msg = err instanceof ApiError ? `${err.code}: ${err.message}` : "Scan failed";
      toast({ kind: "error", title: "Fraud scan failed", description: msg });
    } finally {
      setScanning(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (error || !data) {
    return <ErrorState message={error instanceof Error ? error.message : "Failed to load compliance dashboard"} onRetry={() => refetch()} />;
  }

  const dailyChart = data.daily_detections.map((d) => ({
    label: formatShortDate(d.day),
    velocity: d.velocity_alerts,
    layering: d.layering_alerts,
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Compliance &amp; Risk Console</h1>
          <p className="text-xs text-[#929BB5]">PostgreSQL SQL window-function velocity analysis and recursive CTE layering detection.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/risk-monitor"><Button variant="secondary" size="sm">Open Alert Workbench</Button></Link>
          <Button size="sm" onClick={handleRunScan} disabled={scanning}>
            <Play className="h-3.5 w-3.5" />
            {scanning ? "Scanning PostgreSQL..." : "Run Fraud Scan"}
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Open Alerts</span>
              <ShieldAlert className="h-4 w-4 text-[#F5A623]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl text-[#F5A623] tabular-nums">
              {formatNumber(data.summary.open_alerts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Pending investigation or triage</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Confirmed Alerts</span>
              <AlertTriangle className="h-4 w-4 text-[#E45B68]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl text-[#F48791] tabular-nums">
              {formatNumber(data.summary.confirmed_alerts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Verified suspicious activity</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Dismissed Alerts</span>
              <CheckCircle2 className="h-4 w-4 text-[#16C784]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl text-[#16C784] tabular-nums">
              {formatNumber(data.summary.dismissed_alerts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Cleared false positives</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Flagged Accounts</span>
              <ShieldCheck className="h-4 w-4 text-[#876BFF]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl tabular-nums">
              {formatNumber(data.summary.accounts_requiring_investigation)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            {data.summary.last_detected_at ? `Last alert: ${formatShortDate(data.summary.last_detected_at)}` : "No recent alerts"}
          </CardContent>
        </Card>
      </div>

      {/* Rules + Detection Trend */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Alerts by Active Fraud Rule</CardTitle>
            <CardDescription>Persisted rule performance from fraud_rules &amp; fraud_alerts</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {data.alerts_by_rule.map((rule) => (
              <div key={rule.rule_code} className="rounded-xl border border-[#222B4A] bg-[#0D1120] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#F3F5FC]">{rule.rule_code}</span>
                      <StatusBadge status={rule.severity} />
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#929BB5]">{rule.rule_name}</div>
                  </div>
                  <div className="flex gap-1.5 text-[11px]">
                    <Badge variant="amber">{rule.open_alerts} OPEN</Badge>
                    <Badge variant="green">{rule.confirmed_alerts} CONFIRMED</Badge>
                    <Badge variant="default">{rule.dismissed_alerts} DISMISSED</Badge>
                  </div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Detections by Day (30d)</CardTitle>
            <CardDescription>VELOCITY_BURST vs. LAYERING_CHAIN detections</CardDescription>
          </CardHeader>
          <CardContent>
            {dailyChart.length === 0 ? (
              <EmptyState title="No detections in last 30 days" description="Run a fraud scan or investigate historical alerts in Risk Monitor." />
            ) : (
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dailyChart} margin={{ top: 8, right: 10, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E2642" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#7E88A6" }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: "#7E88A6" }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#151B32",
                        borderColor: "#2A355B",
                        borderRadius: 10,
                        fontSize: 12,
                        color: "#F3F5FC",
                      }}
                    />
                    <Bar dataKey="velocity" name="Velocity Burst" stackId="a" fill="#45D4D9" radius={[0, 0, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="layering" name="Layering Chain" stackId="a" fill="#876BFF" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Flagged Accounts + Recent Detections */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Accounts Requiring Investigation</CardTitle>
            <CardDescription>Accounts sorted by unresolved open alerts</CardDescription>
          </CardHeader>
          <CardContent>
            {data.flagged_accounts.length === 0 ? (
              <EmptyState title="No flagged accounts" description="All accounts currently have zero fraud alerts." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E2642] text-[11px] text-[#929BB5]">
                    <tr>
                      <th className="py-2 pr-2">Account</th>
                      <th className="py-2 pr-2">Holder</th>
                      <th className="py-2 pr-2">Risk Score</th>
                      <th className="py-2 text-right">Open / Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1A213A]">
                    {data.flagged_accounts.map((a) => (
                      <tr key={a.account_number}>
                        <td className="py-2 pr-2 font-mono text-[#7DA0FF]">{a.account_number}</td>
                        <td className="py-2 pr-2 text-[#CBD3EC]">{a.full_name}</td>
                        <td className="py-2 pr-2 font-mono">{a.risk_score}</td>
                        <td className="py-2 text-right font-mono">
                          <span className="text-[#F5A623]">{a.open_alerts}</span> / {a.total_alerts}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Recent Alert Detections</CardTitle>
              <CardDescription>Click through to Risk Monitor for full JSON evidence</CardDescription>
            </div>
            <Link href="/risk-monitor" className="text-xs font-medium text-[#7DA0FF] hover:underline">
              Investigate all
            </Link>
          </CardHeader>
          <CardContent>
            {data.recent_detections.length === 0 ? (
              <EmptyState title="No alerts logged" description="Run Scan to execute VELOCITY_BURST and LAYERING_CHAIN rules." />
            ) : (
              <div className="space-y-2">
                {data.recent_detections.slice(0, 6).map((d) => (
                  <Link
                    key={d.alert_id}
                    href={`/risk-monitor?alertId=${d.alert_id}`}
                    className="flex items-center justify-between rounded-xl border border-[#222B4A] bg-[#0D1120] px-3 py-2.5 transition-colors hover:border-[#4169FF]/45 hover:bg-[#151B32]"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-[#F3F5FC]">#{d.alert_id} · {d.rule_code}</span>
                        <StatusBadge status={d.alert_status} />
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#7E88A6]">
                        {d.account_number} · {formatDateTime(d.detected_at)}
                      </div>
                    </div>
                    <StatusBadge status={d.transaction_status} />
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
