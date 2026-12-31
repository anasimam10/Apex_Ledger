"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertOctagon, CheckCircle2, Hash, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber, truncateId } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { AccessDeniedCard, ErrorState, Skeleton } from "@/components/ui/feedback";

export default function AuditTrailPage() {
  const { hasRole } = useAuth();
  const isAuditor = hasRole("AUDITOR");

  const [entityFilter, setEntityFilter] = useState("ALL");
  const [limit, setLimit] = useState(50);

  const {
    data: verify,
    isLoading: verifyLoading,
    isFetching: verifying,
    error: verifyError,
    refetch: refetchVerify,
  } = useQuery({
    queryKey: ["audit", "verify"],
    queryFn: api.auditVerify,
    enabled: isAuditor,
  });

  const {
    data: events,
    isLoading: eventsLoading,
    refetch: refetchEvents,
  } = useQuery({
    queryKey: ["audit", "events", limit, entityFilter],
    queryFn: () => api.auditEvents(limit, entityFilter === "ALL" ? undefined : entityFilter),
    enabled: isAuditor,
  });

  if (!isAuditor) {
    return <AccessDeniedCard requiredRoles="AUDITOR" />;
  }

  const handleRunVerification = () => {
    refetchVerify();
    refetchEvents();
  };

  const isIntact = Boolean(verify?.chain.is_valid && verify.ledger_problems.length === 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Audit Trail &amp; SHA-256 Verification</h1>
          <p className="text-xs text-[#929BB5]">
            Advisory-locked hash chain verification via fn_verify_audit_chain() and fn_verify_ledger_against_audit().
          </p>
        </div>
        <Button onClick={handleRunVerification} disabled={verifying}>
          <RefreshCw className={`h-3.5 w-3.5 ${verifying ? "animate-spin" : ""}`} />
          {verifying ? "Verifying SHA-256 Chain..." : "Run Verification"}
        </Button>
      </div>

      {verifyLoading ? (
        <Skeleton className="h-36" />
      ) : verifyError || !verify ? (
        <ErrorState message={verifyError instanceof Error ? verifyError.message : "Failed to verify audit trail"} onRetry={() => refetchVerify()} />
      ) : (
        <Card className={isIntact ? "border-[#16C784]/40 bg-[#16C784]/10" : "border-[#E45B68]/50 bg-[#E45B68]/15"}>
          <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex items-start gap-3">
              {isIntact ? (
                <CheckCircle2 className="mt-0.5 h-6 w-6 text-[#16C784]" />
              ) : (
                <AlertOctagon className="mt-0.5 h-6 w-6 text-[#E45B68]" />
              )}
              <div>
                <div className="text-sm font-semibold text-[#F3F5FC]">
                  {isIntact ? "Verification Successful" : "Verification Failed — Integrity Violation"}
                </div>
                <div className="mt-1 text-xs text-[#CBD3EC]">
                  Records checked: <strong className="font-mono">{formatNumber(verify.chain.total_records)}</strong> · Ledger issues:{" "}
                  <strong className="font-mono">{verify.ledger_problems.length}</strong>
                  {verify.chain.broken_log_id !== null && (
                    <span className="ml-2 font-mono text-[#F48791]">
                      Broken log_id: #{verify.chain.broken_log_id} ({verify.chain.error_message})
                    </span>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-1.5 font-mono text-[11px] text-[#45D4D9]">
                  <Hash className="h-3.5 w-3.5 shrink-0" />
                  <span className="break-all">Head Hash: {verify.chain.head_hash || "—"}</span>
                </div>
              </div>
            </div>
            <Badge variant={isIntact ? "green" : "red"}>{isIntact ? "VALID" : "BROKEN"}</Badge>
          </CardContent>
        </Card>
      )}

      {verify && verify.ledger_problems.length > 0 && (
        <Card className="border-[#E45B68]/40">
          <CardHeader>
            <CardTitle className="text-[#F48791]">Ledger-vs-Audit Discrepancies</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 font-mono text-xs">
            {verify.ledger_problems.map((p, idx) => (
              <div key={idx} className="rounded-lg border border-[#E45B68]/30 bg-[#E45B68]/10 px-3 py-2">
                entry_id #{p.entry_id}: {p.problem}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3">
          <div>
            <CardTitle>Chained Audit Records</CardTitle>
            <CardDescription>Immutable triggers logging INSERT, UPDATE, and DELETE on sensitive entities</CardDescription>
          </div>
          <div className="flex gap-2">
            <Select value={entityFilter} onChange={(e) => setEntityFilter(e.target.value)} className="h-8 w-44">
              <option value="ALL">All Entities</option>
              <option value="journal_entries">journal_entries</option>
              <option value="transactions">transactions</option>
              <option value="accounts">accounts</option>
              <option value="transaction_reversals">transaction_reversals</option>
              <option value="fraud_alerts">fraud_alerts</option>
            </Select>
            <Select value={String(limit)} onChange={(e) => setLimit(Number(e.target.value))} className="h-8 w-28">
              <option value="25">25 rows</option>
              <option value="50">50 rows</option>
              <option value="100">100 rows</option>
              <option value="200">200 rows</option>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {eventsLoading ? (
            <div className="p-5"><Skeleton className="h-56" /></div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] text-[#929BB5]">
                  <tr>
                    <th className="px-4 py-3">Log ID</th>
                    <th className="px-4 py-3">Entity</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Prev → Current Hash</th>
                    <th className="px-4 py-3 text-right">Recorded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {(events || []).map((ev) => (
                    <tr key={ev.log_id} className="hover:bg-[#151B32]/60">
                      <td className="px-4 py-2.5 font-mono text-[#7DA0FF]">#{ev.log_id}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-medium text-[#F3F5FC]">{ev.entity_name}</div>
                        <div className="font-mono text-[10px] text-[#7E88A6]">{truncateId(ev.record_id, 10, 6)}</div>
                      </td>
                      <td className="px-4 py-2.5"><Badge variant="blue">{ev.action_type}</Badge></td>
                      <td className="px-4 py-2.5 font-mono text-[#CBD3EC]">{ev.executed_by}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">
                        <div className="text-[#7E88A6]" title={ev.previous_hash}>
                          prev: {truncateId(ev.previous_hash, 8, 6)}
                        </div>
                        <div className="text-[#45D4D9]" title={ev.current_hash}>
                          curr: {truncateId(ev.current_hash, 8, 6)}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right text-[#929BB5]">{formatDateTime(ev.recorded_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
