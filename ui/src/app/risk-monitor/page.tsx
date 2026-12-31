"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Eye, Play, Search, ShieldAlert, XCircle } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { FraudAlert, TransactionDetail } from "@/lib/types";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { AccessDeniedCard, EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { LayeringGraph, type HopEdgeDetail } from "@/components/charts/layering-graph";
import { TransactionDetailModal } from "@/components/transactions/transaction-detail-drawer";

export default function RiskMonitorPage() {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const isCompliance = hasRole("COMPLIANCE_OFFICER");

  const [statusFilter, setStatusFilter] = useState("ALL");
  const [ruleFilter, setRuleFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [selectedAlertId, setSelectedAlertId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [triagingId, setTriagingId] = useState<number | null>(null);
  const [inspectTxId, setInspectTxId] = useState<string | null>(null);

  const { data: rules, isLoading: rulesLoading, refetch: refetchRules } = useQuery({
    queryKey: ["fraud", "rules"],
    queryFn: api.fraudRules,
    enabled: isCompliance,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    refetchInterval: 15_000,
  });

  const { data: alertSummary } = useQuery({
    queryKey: ["fraud", "alert-summary"],
    queryFn: api.fraudAlertSummary,
    enabled: isCompliance,
  });

  const {
    data: alerts,
    isLoading: alertsLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["fraud", "alerts", statusFilter, ruleFilter, search],
    queryFn: () =>
      api.fraudAlerts({
        status: statusFilter,
        rule_code: ruleFilter,
        search: search || undefined,
      }),
    enabled: isCompliance,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const retentionSeconds = alertSummary?.dismissed_retention_seconds ?? 20;

  // Schedule automatic removal of DISMISSED alerts once the configured retention window expires
  useEffect(() => {
    if (!alerts || alerts.length === 0) return;
    const retentionMs = retentionSeconds * 1000;
    let nextExpiry = Infinity;
    for (const a of alerts) {
      if (a.alert_status === "DISMISSED" && a.dismissed_at) {
        const ts = Date.parse(a.dismissed_at);
        if (!Number.isNaN(ts)) {
          const exp = ts + retentionMs;
          if (exp < nextExpiry) nextExpiry = exp;
        }
      }
    }
    if (!Number.isFinite(nextExpiry)) return;
    const delayMs = Math.max(500, nextExpiry - Date.now() + 300);
    const timer = window.setTimeout(() => {
      queryClient.invalidateQueries({ queryKey: ["fraud", "alerts"] });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [alerts, queryClient, retentionSeconds]);

  const activeAlert: FraudAlert | null = useMemo(() => {
    if (!alerts || alerts.length === 0) return null;
    if (selectedAlertId) {
      const found = alerts.find((a) => a.alert_id === selectedAlertId);
      if (found) return found;
    }
    return alerts[0];
  }, [alerts, selectedAlertId]);

  // Fetch real transaction details for LAYERING_CHAIN hops so the graph displays persisted amounts & timestamps
  const chainTxIds = useMemo(() => {
    if (!activeAlert || activeAlert.rule_code !== "LAYERING_CHAIN") return [];
    const raw = activeAlert.evidence?.transaction_ids ?? activeAlert.evidence?.tx_ids;
    return Array.isArray(raw) ? raw.map(String) : [];
  }, [activeAlert]);

  const chainAccountPath = useMemo(() => {
    if (!activeAlert || activeAlert.rule_code !== "LAYERING_CHAIN") return [];
    const raw = activeAlert.evidence?.account_path ?? activeAlert.evidence?.path;
    return Array.isArray(raw) ? raw.map(String) : [];
  }, [activeAlert]);

  const { data: hopDetails } = useQuery<TransactionDetail[]>({
    queryKey: ["fraud", "hop-details", chainTxIds],
    queryFn: async () => Promise.all(chainTxIds.map((id) => api.transactionDetail(id))),
    enabled: isCompliance && chainTxIds.length > 0,
  });

  if (!isCompliance) {
    return <AccessDeniedCard requiredRoles="COMPLIANCE_OFFICER" />;
  }

  const handleScan = async () => {
    setScanning(true);
    try {
      await refetchRules();
      const res = await api.fraudScan();
      const summary = res.map((r) => `${r.rule_code}: ${r.alerts_recorded} new`).join(" · ");
      toast({
        kind: "success",
        title: "PostgreSQL fraud scan completed",
        description: summary || "No new anomalies detected.",
      });
      await queryClient.invalidateQueries({ queryKey: ["fraud"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard", "compliance"] });
    } catch (err) {
      toast({
        kind: "error",
        title: "Fraud scan failed",
        description: err instanceof ApiError ? err.message : "Scan execution error",
      });
    } finally {
      setScanning(false);
    }
  };

  const handleTriage = async (alertId: number, nextStatus: "OPEN" | "CONFIRMED" | "DISMISSED") => {
    setTriagingId(alertId);
    try {
      await api.updateAlertStatus(alertId, nextStatus);
      toast({
        kind: "success",
        title: `Alert #${alertId} marked ${nextStatus}`,
        description: "Alert status persisted to PostgreSQL.",
      });
      await queryClient.invalidateQueries({ queryKey: ["fraud"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard", "compliance"] });
    } catch (err) {
      toast({
        kind: "error",
        title: "Alert triage refused",
        description: err instanceof ApiError ? err.message : "Failed to update alert",
      });
    } finally {
      setTriagingId(null);
    }
  };

  const hopEdges: HopEdgeDetail[] = (hopDetails || []).map((tx) => {
    const debitLine = tx.journal_entries.find((j) => j.entry_type === "DEBIT");
    return {
      transaction_id: tx.transaction_id,
      amount: debitLine?.amount,
      currency_code: debitLine?.currency_code,
      created_at: tx.created_at,
      status: tx.status,
    };
  });

  const totalHistorical = alertSummary?.total_alerts ?? (alerts || []).length;
  const openCount = alertSummary?.open_alerts ?? (alerts || []).filter((a) => a.alert_status === "OPEN").length;
  const confirmedCount = alertSummary?.confirmed_alerts ?? (alerts || []).filter((a) => a.alert_status === "CONFIRMED").length;
  const dismissedCount = alertSummary?.dismissed_alerts ?? (alerts || []).filter((a) => a.alert_status === "DISMISSED").length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Risk Monitor &amp; Fraud Investigation</h1>
          <p className="text-xs text-[#929BB5]">
            Live SQL-detected alerts from VELOCITY_BURST window queries and LAYERING_CHAIN recursive CTE traversal.
          </p>
        </div>
        <Button onClick={handleScan} disabled={scanning}>
          <Play className="h-3.5 w-3.5" />
          {scanning ? "Executing fn_scan_fraud_rules()..." : "Run Fraud Scan"}
        </Button>
      </div>

      {/* Alert Summary & Active Rule Metadata */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Persisted Alert Breakdown (Historical)</CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">{totalHistorical} alerts</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5">
            <div className="flex flex-wrap gap-2">
              <Badge variant="amber">{openCount} OPEN</Badge>
              <Badge variant="green">{confirmedCount} CONFIRMED</Badge>
              <Badge variant="default">{dismissedCount} DISMISSED</Badge>
            </div>
            <p className="text-[10px] text-[#7E88A6]">
              Active queue: {(alerts || []).length} (dismissed alerts hide after {retentionSeconds}s)
            </p>
          </CardContent>
        </Card>

        {(rules || []).map((rule) => {
          const cfg = rule.rule_config;
          const isConfigurable = cfg?.rule_type === "CONFIGURABLE" && Array.isArray(cfg.conditions);
          return (
            <Card key={rule.rule_id} className={!rule.is_enabled ? "opacity-65" : undefined}>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-mono text-xs font-semibold text-[#7DA0FF]">{rule.rule_code}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant={rule.is_enabled ? "green" : "default"}>
                      {rule.is_enabled ? "ENABLED" : "DISABLED"}
                    </Badge>
                    <StatusBadge status={rule.severity} />
                  </div>
                </div>
                <CardTitle className="text-sm">{rule.rule_name}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 text-[11px] text-[#929BB5]">
                {isConfigurable ? (
                  <div className="space-y-1">
                    <div>
                      Match <strong className="text-[#45D4D9]">{cfg?.logic || "AND"}</strong> in{" "}
                      <span className="font-mono text-[#F3F5FC]">{rule.window_seconds}s</span>:
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(cfg?.conditions || []).map((c, idx) => (
                        <Badge key={idx} variant="outline" className="font-mono text-[10px]">
                          {c.field} {c.operator} {c.value}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div>
                    Threshold: ≥ {rule.min_count} {rule.rule_code === "VELOCITY_BURST" ? "transfers" : "hops"} · ≥{" "}
                    <span className="font-mono text-[#F3F5FC]">{formatMoney(rule.min_amount, "PKR")}</span> in{" "}
                    {rule.window_seconds}s
                  </div>
                )}
                <div className="flex gap-2 pt-1">
                  <Badge variant="amber">{rule.open_alerts} open</Badge>
                  <Badge variant="outline">{rule.total_alerts} total</Badge>
                </div>
              </CardContent>
            </Card>
          );
        })}
        {rulesLoading && <Skeleton className="h-28 lg:col-span-2" />}
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#647093]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search account, holder, reference, TX UUID..."
              className="pl-8"
            />
          </div>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="ALL">All Alert Statuses</option>
            <option value="OPEN">OPEN</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="DISMISSED">DISMISSED</option>
          </Select>
          <Select value={ruleFilter} onChange={(e) => setRuleFilter(e.target.value)}>
            <option value="ALL">All Rules</option>
            {(rules || []).map((r) => (
              <option key={r.rule_id} value={r.rule_code}>
                {r.rule_code} · {r.rule_name}
              </option>
            ))}
          </Select>
        </CardContent>
      </Card>

      {/* Alert Investigation Table */}
      {alertsLoading ? (
        <Skeleton className="h-64" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load alerts"} onRetry={() => refetch()} />
      ) : !alerts || alerts.length === 0 ? (
        <EmptyState
          title="No alerts match the selected filter"
          description="Click Run Fraud Scan to evaluate current transactions against enabled SQL rules."
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Alert Investigation Queue</CardTitle>
            <CardDescription>Select any alert row to inspect evidence and transfer relationships</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="px-4 py-3">Alert</th>
                    <th className="px-4 py-3">Rule</th>
                    <th className="px-4 py-3">Severity</th>
                    <th className="px-4 py-3">Account</th>
                    <th className="px-4 py-3">Transaction</th>
                    <th className="px-4 py-3">Alert Status</th>
                    <th className="px-4 py-3 text-right">Detected At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {alerts.map((a) => (
                    <tr
                      key={a.alert_id}
                      onClick={() => setSelectedAlertId(a.alert_id)}
                      className={`cursor-pointer transition-colors hover:bg-[#151B32]/70 ${
                        activeAlert?.alert_id === a.alert_id ? "bg-[#4169FF]/15" : ""
                      }`}
                    >
                      <td className="px-4 py-3 font-mono font-semibold text-[#7DA0FF]">#{a.alert_id}</td>
                      <td className="px-4 py-3 font-mono">{a.rule_code}</td>
                      <td className="px-4 py-3"><StatusBadge status={a.severity} /></td>
                      <td className="px-4 py-3">
                        <div className="font-mono text-[#F3F5FC]">{a.account_number}</div>
                        {a.customer_name && <div className="text-[11px] text-[#7E88A6]">{a.customer_name}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[#CBD3EC]">{a.reference_code || a.transaction_id.slice(0, 8)}</span>
                          <StatusBadge status={a.transaction_status} />
                        </div>
                      </td>
                      <td className="px-4 py-3"><StatusBadge status={a.alert_status} /></td>
                      <td className="px-4 py-3 text-right text-[#929BB5]">{formatDateTime(a.detected_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Selected Alert Investigation Panel */}
      {activeAlert && (
        <Card className="border-[#263259]">
          <CardHeader className="flex flex-wrap flex-row items-start justify-between gap-4 border-b border-[#1E2642]">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[#F5A623]" />
                <CardTitle>
                  Investigation · Alert #{activeAlert.alert_id} ({activeAlert.rule_code})
                </CardTitle>
                <StatusBadge status={activeAlert.severity} />
                <StatusBadge status={activeAlert.alert_status} />
              </div>
              <CardDescription className="mt-1">
                Account <span className="font-mono text-[#F3F5FC]">{activeAlert.account_number}</span> · Triggering TX{" "}
                <span className="font-mono text-[#7DA0FF]">{activeAlert.transaction_id}</span> ({activeAlert.transaction_status})
              </CardDescription>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setInspectTxId(activeAlert.transaction_id)}
              >
                <Eye className="h-3.5 w-3.5" />
                Inspect / Reverse TX
              </Button>
              <Button
                variant="success"
                size="sm"
                disabled={triagingId === activeAlert.alert_id || activeAlert.alert_status === "CONFIRMED"}
                onClick={() => handleTriage(activeAlert.alert_id, "CONFIRMED")}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Confirm Fraud
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={triagingId === activeAlert.alert_id || activeAlert.alert_status === "DISMISSED"}
                onClick={() => handleTriage(activeAlert.alert_id, "DISMISSED")}
              >
                <XCircle className="h-3.5 w-3.5" />
                Dismiss
              </Button>
              {activeAlert.alert_status !== "OPEN" && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={triagingId === activeAlert.alert_id}
                  onClick={() => handleTriage(activeAlert.alert_id, "OPEN")}
                >
                  Reopen
                </Button>
              )}
            </div>
          </CardHeader>

          <CardContent className="space-y-4 pt-5">
            {/* Layering Connected Node Visualization */}
            {activeAlert.rule_code === "LAYERING_CHAIN" && chainAccountPath.length > 0 && (
                <LayeringGraph
                  accountPath={chainAccountPath}
                  transactionIds={chainTxIds}
                  hops={Number(activeAlert.evidence.hops || chainTxIds.length)}
                  minAmount={activeAlert.evidence.min_amount as string | number | undefined}
                  currencyCode={activeAlert.currency_code || "PKR"}
                  hopEdges={hopEdges}
                />
              )}

            {/* Structured Velocity Evidence Summary */}
            {activeAlert.rule_code === "VELOCITY_BURST" && (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">Transfers in Window</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-[#45D4D9]">
                    {String(activeAlert.evidence.transfers_in_window ?? "—")}
                  </div>
                </div>
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">Configured Window</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-[#F3F5FC]">
                    {String(activeAlert.evidence.window_seconds ?? "—")}s
                  </div>
                </div>
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">Burst Amount</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-[#F5A623]">
                    {activeAlert.evidence.total_amount
                      ? formatMoney(String(activeAlert.evidence.total_amount), activeAlert.currency_code || "PKR")
                      : "—"}
                  </div>
                </div>
              </div>
            )}

            {/* Structured Configurable Rule Evidence Summary */}
            {activeAlert.evidence?.measured && typeof activeAlert.evidence.measured === "object" ? (
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">TX Amount</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[#F5A623]">
                    {formatMoney(
                      String((activeAlert.evidence.measured as Record<string, unknown>).tx_amount ?? "0"),
                      String(activeAlert.evidence.currency_code || activeAlert.currency_code || "PKR")
                    )}
                  </div>
                </div>
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">Transfers in Window</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[#45D4D9]">
                    {String((activeAlert.evidence.measured as Record<string, unknown>).tx_count ?? "—")}
                  </div>
                </div>
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">Window Total</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[#F3F5FC]">
                    {formatMoney(
                      String((activeAlert.evidence.measured as Record<string, unknown>).total_amount ?? "0"),
                      String(activeAlert.evidence.currency_code || activeAlert.currency_code || "PKR")
                    )}
                  </div>
                </div>
                <div className="rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
                  <div className="text-[11px] text-[#929BB5]">Unique Recipients</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[#876BFF]">
                    {String((activeAlert.evidence.measured as Record<string, unknown>).unique_recipients ?? "—")}
                  </div>
                </div>
              </div>
            ) : null}

            {/* Persisted JSON Evidence */}
            <div>
              <div className="mb-1.5 text-xs font-semibold text-[#CBD3EC]">
                Persisted PostgreSQL Evidence Payload (fraud_alerts.evidence_data)
              </div>
              <pre className="overflow-x-auto rounded-xl border border-[#222B4A] bg-[#080B16] p-3.5 font-mono text-[11px] text-[#CBD3EC]">
                {JSON.stringify(activeAlert.evidence, null, 2)}
              </pre>
            </div>
          </CardContent>
        </Card>
      )}

      <TransactionDetailModal
        txId={inspectTxId}
        open={Boolean(inspectTxId)}
        onClose={() => setInspectTxId(null)}
        onReversed={() => refetch()}
      />
    </div>
  );
}
