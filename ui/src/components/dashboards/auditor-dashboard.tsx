"use client";

import React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertOctagon, CheckCircle2, FileCheck2, Hash, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber, truncateId } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, Skeleton } from "@/components/ui/feedback";

export function AuditorDashboardView() {
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["dashboard", "auditor"],
    queryFn: api.auditorDashboard,
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (error || !data) {
    return <ErrorState message={error instanceof Error ? error.message : "Failed to load auditor dashboard"} onRetry={() => refetch()} />;
  }

  const isIntact = data.chain.is_valid && data.ledger_problems.length === 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Audit &amp; Hash-Chain Verification</h1>
          <p className="text-xs text-[#929BB5]">Independent cryptographic verification of ledger_audit_log links and journal parity.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/audit-trail"><Button variant="secondary" size="sm">Full Audit Log</Button></Link>
          <Button size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {isFetching ? "Verifying Chain..." : "Re-Verify Integrity"}
          </Button>
        </div>
      </div>

      {/* Verification Result Banner */}
      <div
        className={`rounded-2xl border p-5 ${
          isIntact
            ? "border-[#16C784]/40 bg-[#16C784]/10"
            : "border-[#E45B68]/50 bg-[#E45B68]/15"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            {isIntact ? (
              <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-[#16C784]" />
            ) : (
              <AlertOctagon className="mt-0.5 h-6 w-6 shrink-0 text-[#E45B68]" />
            )}
            <div>
              <h2 className="text-sm font-semibold text-[#F3F5FC]">
                {isIntact
                  ? "SHA-256 Hash Chain & Ledger Parity Verified"
                  : "INTEGRITY FAILURE DETECTED"}
              </h2>
              <p className="mt-1 text-xs text-[#CBD3EC]">
                {data.chain.error_message ||
                  (isIntact
                    ? "All chained records match SHA-256 predecessor links and double-entry journal rows."
                    : "Tampering or broken linkage detected in audit trail.")}
              </p>
              {!data.chain.is_valid && data.chain.broken_log_id !== null && (
                <p className="mt-1 font-mono text-xs text-[#F48791]">
                  First broken log_id: #{data.chain.broken_log_id}
                </p>
              )}
            </div>
          </div>
          <Badge variant={isIntact ? "green" : "red"}>
            {isIntact ? "CHAIN INTACT" : "CHAIN BROKEN"}
          </Badge>
        </div>
      </div>

      {/* KPI Metrics */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Records Checked</span>
              <FileCheck2 className="h-4 w-4 text-[#4169FF]" />
            </CardDescription>
            <CardTitle className="font-mono text-xl tabular-nums">
              {formatNumber(data.chain.total_records)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">Chained entries verified</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Ledger-vs-Audit Issues</span>
              <AlertOctagon className="h-4 w-4 text-[#16C784]" />
            </CardDescription>
            <CardTitle className={`font-mono text-xl tabular-nums ${data.ledger_problems.length === 0 ? "text-[#16C784]" : "text-[#E45B68]"}`}>
              {data.ledger_problems.length}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">
            fn_verify_ledger_against_audit() discrepancy count
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              <span>Current Head Hash</span>
              <Hash className="h-4 w-4 text-[#45D4D9]" />
            </CardDescription>
            <CardTitle className="font-mono text-xs break-all text-[#45D4D9]">
              {data.chain.head_hash || "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-[#7E88A6]">External tamper-detection checkpoint</CardContent>
        </Card>
      </div>

      {/* Recent Audit Events */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Recent Hash-Chained Audit Events</CardTitle>
            <CardDescription>Served via SECURITY DEFINER fn_recent_audit_events()</CardDescription>
          </div>
          <Link href="/audit-trail" className="text-xs font-medium text-[#7DA0FF] hover:underline">
            Browse Audit Trail
          </Link>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1E2642] text-[11px] text-[#929BB5]">
                <tr>
                  <th className="py-2 pr-3">Log ID</th>
                  <th className="py-2 pr-3">Entity</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Executed By</th>
                  <th className="py-2 pr-3">Current Hash</th>
                  <th className="py-2 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A213A]">
                {data.recent_events.map((ev) => (
                  <tr key={ev.log_id} className="hover:bg-[#151B32]/50">
                    <td className="py-2 pr-3 font-mono text-[#7DA0FF]">#{ev.log_id}</td>
                    <td className="py-2 pr-3 font-mono">{ev.entity_name}</td>
                    <td className="py-2 pr-3"><Badge variant="blue">{ev.action_type}</Badge></td>
                    <td className="py-2 pr-3 font-mono text-[#929BB5]">{ev.executed_by}</td>
                    <td className="py-2 pr-3 font-mono text-[#45D4D9]" title={ev.current_hash}>
                      {truncateId(ev.current_hash, 12, 8)}
                    </td>
                    <td className="py-2 text-right text-[#929BB5]">{formatDateTime(ev.recorded_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
