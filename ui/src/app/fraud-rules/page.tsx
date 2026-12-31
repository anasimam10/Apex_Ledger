"use client";

import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Edit3, Plus, Power, ShieldCheck, SlidersHorizontal, Trash2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type {
  FraudRule,
  FraudRuleCondition,
  RuleConditionField,
  RuleConditionOperator,
} from "@/lib/types";
import { formatMoney } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { AccessDeniedCard, EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";

const FIELD_OPTIONS: Array<{ value: RuleConditionField; label: string }> = [
  { value: "tx_amount", label: "Transaction Amount" },
  { value: "tx_count", label: "Number of Transfers (in Window)" },
  { value: "total_amount", label: "Total Transfer Amount (in Window)" },
  { value: "unique_recipients", label: "Unique Recipients (in Window)" },
];

const OPERATOR_OPTIONS: Array<{ value: RuleConditionOperator; label: string }> = [
  { value: ">", label: "Greater than (>)" },
  { value: "<", label: "Less than (<)" },
  { value: ">=", label: "Greater than or equal (>=)" },
  { value: "<=", label: "Less than or equal (<=)" },
  { value: "=", label: "Equal to (=)" },
  { value: "!=", label: "Not equal to (!=)" },
];

const FIELD_LABELS: Record<string, string> = {
  tx_amount: "Transaction Amount",
  tx_count: "Number of Transfers",
  total_amount: "Total Transfer Amount",
  unique_recipients: "Unique Recipients",
};

function defaultCondition(): FraudRuleCondition {
  return { field: "tx_amount", operator: ">=", value: "25000" };
}

export default function FraudRulesPage() {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const isAdmin = hasRole("ADMIN");

  const { data: rules, isLoading, error, refetch } = useQuery({
    queryKey: ["fraud", "rules"],
    queryFn: api.fraudRules,
    enabled: isAdmin,
  });

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<FraudRule | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FraudRule | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Form state
  const [ruleName, setRuleName] = useState("");
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState<"LOW" | "MEDIUM" | "HIGH">("MEDIUM");
  const [windowSeconds, setWindowSeconds] = useState("300");
  const [isEnabled, setIsEnabled] = useState(true);
  const [logic, setLogic] = useState<"AND" | "OR">("AND");
  const [conditions, setConditions] = useState<FraudRuleCondition[]>([defaultCondition()]);

  // Built-in rule thresholds when editing VELOCITY_BURST / LAYERING_CHAIN
  const [builtinMinCount, setBuiltinMinCount] = useState("5");
  const [builtinMinAmount, setBuiltinMinAmount] = useState("0");

  if (!isAdmin) {
    return <AccessDeniedCard requiredRoles="ADMIN" />;
  }

  const isBuiltin = Boolean(
    editingRule && (editingRule.rule_code === "VELOCITY_BURST" || editingRule.rule_code === "LAYERING_CHAIN")
  );

  const openCreateModal = () => {
    setEditingRule(null);
    setRuleName("");
    setDescription("");
    setSeverity("MEDIUM");
    setWindowSeconds("300");
    setIsEnabled(true);
    setLogic("AND");
    setConditions([defaultCondition()]);
    setModalOpen(true);
  };

  const openEditModal = (rule: FraudRule) => {
    setEditingRule(rule);
    setRuleName(rule.rule_name);
    setDescription(rule.rule_config?.description || "");
    setSeverity(rule.severity);
    setWindowSeconds(String(rule.window_seconds));
    setIsEnabled(rule.is_enabled);
    if (rule.rule_code === "VELOCITY_BURST" || rule.rule_code === "LAYERING_CHAIN") {
      setBuiltinMinCount(String(rule.min_count));
      setBuiltinMinAmount(String(rule.min_amount));
    } else {
      setLogic(rule.rule_config?.logic || "AND");
      setConditions(
        rule.rule_config?.conditions && rule.rule_config.conditions.length > 0
          ? rule.rule_config.conditions
          : [defaultCondition()]
      );
    }
    setModalOpen(true);
  };

  const updateCondition = (idx: number, patch: Partial<FraudRuleCondition>) => {
    setConditions((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };

  const addCondition = () => {
    if (conditions.length >= 10) return;
    setConditions((prev) => [...prev, defaultCondition()]);
  };

  const removeCondition = (idx: number) => {
    if (conditions.length <= 1) return;
    setConditions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const winSec = Number(windowSeconds);
    if (!Number.isInteger(winSec) || winSec <= 0) {
      toast({ kind: "error", title: "Invalid time window", description: "Time window must be a positive integer in seconds." });
      return;
    }

    setSaving(true);
    try {
      if (!editingRule) {
        await api.createFraudRule({
          rule_name: ruleName.trim(),
          description: description.trim(),
          severity,
          window_seconds: winSec,
          is_enabled: isEnabled,
          logic,
          conditions,
        });
        toast({
          kind: "success",
          title: "Fraud rule created & synchronized",
          description: "Persisted to PostgreSQL and immediately active for Compliance fraud scans.",
        });
      } else if (isBuiltin) {
        await api.updateFraudRule(editingRule.rule_id, {
          rule_name: ruleName.trim(),
          description: description.trim(),
          severity,
          window_seconds: winSec,
          min_count: Number(builtinMinCount),
          min_amount: builtinMinAmount.trim() || "0",
          is_enabled: isEnabled,
        });
        toast({
          kind: "success",
          title: `${editingRule.rule_code} updated`,
          description: "Built-in rule parameters saved to PostgreSQL.",
        });
      } else {
        await api.updateFraudRule(editingRule.rule_id, {
          rule_name: ruleName.trim(),
          description: description.trim(),
          severity,
          window_seconds: winSec,
          is_enabled: isEnabled,
          logic,
          conditions,
        });
        toast({
          kind: "success",
          title: `Rule #${editingRule.rule_id} updated`,
          description: "Updated configuration committed to PostgreSQL.",
        });
      }
      setModalOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["fraud"] });
    } catch (err) {
      toast({
        kind: "error",
        title: "Unable to save rule",
        description: err instanceof ApiError ? err.message : "Validation or database error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (rule: FraudRule) => {
    setTogglingId(rule.rule_id);
    try {
      await api.toggleFraudRule(rule.rule_id, !rule.is_enabled);
      toast({
        kind: "success",
        title: `${rule.rule_code} ${!rule.is_enabled ? "enabled" : "disabled"}`,
        description: "Change recorded in SHA-256 ledger_audit_log.",
      });
      await queryClient.invalidateQueries({ queryKey: ["fraud"] });
    } catch (err) {
      toast({
        kind: "error",
        title: "Status change failed",
        description: err instanceof ApiError ? err.message : "Database error",
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteFraudRule(deleteTarget.rule_id);
      toast({
        kind: "success",
        title: `${deleteTarget.rule_code} removed from active monitoring`,
        description: "Soft-deleted in PostgreSQL; historical alerts and audit records remain preserved.",
      });
      setDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: ["fraud"] });
    } catch (err) {
      toast({
        kind: "error",
        title: "Delete failed",
        description: err instanceof ApiError ? err.message : "Database error",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[#F3F5FC]">
            <SlidersHorizontal className="h-5 w-5 text-[#4169FF]" />
            Fraud Rule Builder &amp; Governance
          </h1>
          <p className="text-xs text-[#929BB5]">
            Configure PostgreSQL-enforced detection rules visually. Changes sync immediately to Compliance scans and are SHA-256 audited.
          </p>
        </div>
        <Button onClick={openCreateModal}>
          <Plus className="h-3.5 w-3.5" />
          Create Fraud Rule
        </Button>
      </div>

      {isLoading ? (
        <Skeleton className="h-64" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load fraud rules"} onRetry={() => refetch()} />
      ) : !rules || rules.length === 0 ? (
        <EmptyState title="No fraud rules configured" description="Create a visual fraud rule to begin monitoring transfers." />
      ) : (
        <div className="grid gap-4">
          {rules.map((rule) => {
            const cfg = rule.rule_config;
            const isConfigurable = cfg?.rule_type === "CONFIGURABLE" && Array.isArray(cfg.conditions);
            return (
              <Card key={rule.rule_id} className={!rule.is_enabled ? "opacity-75" : undefined}>
                <CardHeader className="flex flex-wrap flex-row items-start justify-between gap-3 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#7DA0FF]">
                        #{rule.rule_id} · {rule.rule_code}
                      </span>
                      <StatusBadge status={rule.severity} />
                      <Badge variant={rule.is_enabled ? "green" : "default"}>
                        {rule.is_enabled ? "ENABLED" : "DISABLED"}
                      </Badge>
                      {rule.rule_code === "LAYERING_CHAIN" && (
                        <Badge variant="violet">Recursive CTE (Max Depth 5)</Badge>
                      )}
                      {rule.rule_code === "VELOCITY_BURST" && (
                        <Badge variant="cyan">Window Function</Badge>
                      )}
                      {isConfigurable && <Badge variant="blue">Visual Builder ({cfg?.logic || "AND"})</Badge>}
                    </div>
                    <CardTitle className="mt-1.5 text-sm">{rule.rule_name}</CardTitle>
                    {cfg?.description && (
                      <CardDescription className="mt-0.5">{cfg.description}</CardDescription>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button variant="secondary" size="sm" onClick={() => openEditModal(rule)}>
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </Button>
                    <Button
                      variant={rule.is_enabled ? "danger" : "success"}
                      size="sm"
                      disabled={togglingId === rule.rule_id}
                      onClick={() => handleToggle(rule)}
                    >
                      <Power className="h-3.5 w-3.5" />
                      {rule.is_enabled ? "Disable" : "Enable"}
                    </Button>
                    {rule.rule_code !== "VELOCITY_BURST" && rule.rule_code !== "LAYERING_CHAIN" && (
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => setDeleteTarget(rule)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="space-y-3 text-xs">
                  {isConfigurable ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#1E2642] bg-[#0B0F1F] p-3">
                      <span className="text-[11px] font-medium text-[#929BB5]">
                        Window: <strong className="font-mono text-[#F3F5FC]">{rule.window_seconds}s</strong> ·
                        Match <strong className="text-[#45D4D9]">{cfg?.logic || "AND"}</strong>:
                      </span>
                      {(cfg?.conditions || []).map((c, idx) => (
                        <Badge key={idx} variant="outline" className="font-mono">
                          {FIELD_LABELS[c.field] || c.field} {c.operator} {c.value}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-[#1E2642] bg-[#0B0F1F] p-3 text-[#929BB5]">
                      Threshold: <strong className="font-mono text-[#F3F5FC]">≥ {rule.min_count}</strong>{" "}
                      {rule.rule_code === "VELOCITY_BURST" ? "transfers" : "hops"} · Min Amount:{" "}
                      <strong className="font-mono text-[#F3F5FC]">{formatMoney(rule.min_amount, "PKR")}</strong> ·
                      Time Window: <strong className="font-mono text-[#F3F5FC]">{rule.window_seconds}s</strong>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 text-[11px] text-[#7E88A6]">
                    <span>Total Alerts: <strong className="font-mono text-[#CBD3EC]">{rule.total_alerts}</strong></span>
                    <span>· Open: <strong className="font-mono text-[#F5A623]">{rule.open_alerts}</strong></span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Visual Rule Builder Modal */}
      <Modal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={editingRule ? `Edit Rule #${editingRule.rule_id} (${editingRule.rule_code})` : "Create Visual Fraud Rule"}
        subtitle="Evaluated safely inside PostgreSQL fn_scan_fraud_rules() per currency"
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSave} className="space-y-4 text-xs">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <label className="font-medium text-[#CBD3EC]">Rule Name</label>
              <Input
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="e.g. High-Value Multi-Recipient Burst"
                minLength={3}
                maxLength={100}
                required
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label className="font-medium text-[#CBD3EC]">Description</label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Explain what suspicious pattern this rule monitors"
                maxLength={300}
              />
            </div>

            <div className="space-y-1.5">
              <label className="font-medium text-[#CBD3EC]">Alert Severity</label>
              <Select value={severity} onChange={(e) => setSeverity(e.target.value as "LOW" | "MEDIUM" | "HIGH")}>
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="font-medium text-[#CBD3EC]">Time Window (seconds)</label>
              <Input
                type="number"
                min={1}
                max={2592000}
                value={windowSeconds}
                onChange={(e) => setWindowSeconds(e.target.value)}
                className="font-mono"
                required
              />
            </div>
          </div>

          {isBuiltin ? (
            <div className="grid gap-3 rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="font-medium text-[#CBD3EC]">
                  {editingRule?.rule_code === "LAYERING_CHAIN" ? "Min Hops (2–5)" : "Min Transfer Count"}
                </label>
                <Input
                  type="number"
                  min={2}
                  max={editingRule?.rule_code === "LAYERING_CHAIN" ? 5 : 1000}
                  value={builtinMinCount}
                  onChange={(e) => setBuiltinMinCount(e.target.value)}
                  className="font-mono"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label className="font-medium text-[#CBD3EC]">Min Transfer Amount</label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={builtinMinAmount}
                  onChange={(e) => setBuiltinMinAmount(e.target.value)}
                  className="font-mono"
                  required
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[#F3F5FC]">Conditions</span>
                  <Select
                    value={logic}
                    onChange={(e) => setLogic(e.target.value as "AND" | "OR")}
                    className="h-7 w-24 text-[11px]"
                  >
                    <option value="AND">Match ALL (AND)</option>
                    <option value="OR">Match ANY (OR)</option>
                  </Select>
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={addCondition} disabled={conditions.length >= 10}>
                  <Plus className="h-3 w-3" />
                  Add Condition
                </Button>
              </div>

              <div className="space-y-2">
                {conditions.map((cond, idx) => (
                  <div key={idx} className="grid gap-2 sm:grid-cols-12">
                    <div className="sm:col-span-5">
                      <Select
                        value={cond.field}
                        onChange={(e) => updateCondition(idx, { field: e.target.value as RuleConditionField })}
                      >
                        {FIELD_OPTIONS.map((f) => (
                          <option key={f.value} value={f.value}>{f.label}</option>
                        ))}
                      </Select>
                    </div>
                    <div className="sm:col-span-4">
                      <Select
                        value={cond.operator}
                        onChange={(e) => updateCondition(idx, { operator: e.target.value as RuleConditionOperator })}
                      >
                        {OPERATOR_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </Select>
                    </div>
                    <div className="flex gap-1.5 sm:col-span-3">
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        value={cond.value}
                        onChange={(e) => updateCondition(idx, { value: e.target.value })}
                        className="font-mono"
                        required
                      />
                      {conditions.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeCondition(idx)}
                          aria-label="Remove condition"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#E45B68]" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-[#CBD3EC] cursor-pointer">
            <input
              type="checkbox"
              checked={isEnabled}
              onChange={(e) => setIsEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-[#222B4A] bg-[#0B0F1F]"
            />
            <span>Rule enabled immediately upon saving</span>
          </label>

          <div className="flex items-center justify-between border-t border-[#1E2642] pt-3">
            <span className="flex items-center gap-1.5 text-[11px] text-[#7E88A6]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#16C784]" />
              Audited in ledger_audit_log
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Saving to PostgreSQL..." : editingRule ? "Save Changes" : "Create & Enable Rule"}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Soft-Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title={`Delete Custom Rule ${deleteTarget?.rule_code || ""}`}
        subtitle={deleteTarget?.rule_name}
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/10 p-3.5 text-[#CBD3EC]">
              <div className="font-semibold text-[#F9C25B]">Soft-Deletion &amp; Audit Retention</div>
              <p className="mt-1">
                Deleting <strong className="text-[#F3F5FC]">{deleteTarget.rule_name}</strong> removes it from active Admin and Compliance monitoring and disables it from future fraud scans.
              </p>
              <p className="mt-1.5 text-[#929BB5]">
                All previously generated fraud alerts, rule evidence, and SHA-256 audit log entries remain intact in PostgreSQL.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancel
              </Button>
              <Button variant="danger" onClick={handleDelete} disabled={deleting}>
                {deleting ? "Deleting Rule..." : "Confirm Delete"}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
