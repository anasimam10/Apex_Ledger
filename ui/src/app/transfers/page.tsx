"use client";

import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Search, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { api, ApiError } from "@/lib/api";
import type { MaskedRecipient } from "@/lib/types";
import { formatMoney } from "@/lib/format";
import { compareMoneyStrings, isValidPositiveMoneyInput, parseMinorUnits } from "@/lib/money";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { AccessDeniedCard, ErrorState, Skeleton } from "@/components/ui/feedback";

const transferFormSchema = z.object({
  sender_account: z.string().min(3, "Select a sender account"),
  receiver_account: z.string().trim().min(3, "Enter a destination account number"),
  amount: z.string().refine(isValidPositiveMoneyInput, "Enter a valid positive amount (up to 2 decimal places)"),
  description: z.string().max(255),
});

export default function TransfersPage() {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const isCustomer = hasRole("CUSTOMER");

  const { data: accounts, isLoading, error, refetch } = useQuery({
    queryKey: ["accounts", "owned-for-transfer"],
    queryFn: () => api.accounts(),
    enabled: isCustomer,
  });

  const activeAccounts = useMemo(
    () => (accounts || []).filter((a) => a.status === "ACTIVE"),
    [accounts]
  );

  const [senderAccount, setSenderAccount] = useState("");
  const [receiverAccount, setReceiverAccount] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const [recipient, setRecipient] = useState<MaskedRecipient | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ transaction_id: string; status: string } | null>(null);

  if (!isCustomer) {
    return <AccessDeniedCard requiredRoles="CUSTOMER" />;
  }

  const effectiveSender =
    activeAccounts.find((a) => a.account_number === senderAccount)?.account_number ||
    activeAccounts[0]?.account_number ||
    "";
  const senderObj = activeAccounts.find((a) => a.account_number === effectiveSender);

  const handleLookup = async () => {
    const cleaned = receiverAccount.trim().toUpperCase();
    if (!cleaned) return;
    setLookingUp(true);
    setLookupError(null);
    setRecipient(null);
    try {
      const r = await api.lookupRecipient(cleaned);
      setRecipient(r);
    } catch (err) {
      setLookupError(err instanceof ApiError ? err.message : "Account not found");
    } finally {
      setLookingUp(false);
    }
  };

  const handleReview = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = transferFormSchema.safeParse({
      sender_account: effectiveSender,
      receiver_account: receiverAccount.trim().toUpperCase(),
      amount: amount.trim(),
      description: description.trim(),
    });
    if (!parsed.success) {
      toast({
        kind: "error",
        title: "Validation error",
        description: parsed.error.issues[0]?.message,
      });
      return;
    }
    if (parsed.data.sender_account === parsed.data.receiver_account) {
      toast({ kind: "error", title: "Self transfer refused", description: "Choose a different recipient account." });
      return;
    }
    if (senderObj && compareMoneyStrings(parsed.data.amount, senderObj.balance) > 0) {
      toast({
        kind: "error",
        title: "Insufficient funds",
        description: `Available balance is ${formatMoney(senderObj.balance, senderObj.currency_code)}.`,
      });
      return;
    }
    if (recipient && senderObj && recipient.currency_code !== senderObj.currency_code) {
      toast({
        kind: "error",
        title: "Currency mismatch",
        description: `Sender (${senderObj.currency_code}) must match recipient (${recipient.currency_code}).`,
      });
      return;
    }
    setConfirmOpen(true);
  };

  const handleExecuteTransfer = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await api.transfer(
        {
          sender_account: effectiveSender,
          receiver_account: receiverAccount.trim().toUpperCase(),
          amount: amount.trim(),
          description: description.trim(),
        },
        idempotencyKey
      );
      setResult(res);
      setConfirmOpen(false);
      setIdempotencyKey(crypto.randomUUID());
      setAmount("");
      setDescription("");
      toast({
        kind: "success",
        title: "Transfer posted atomically",
        description: `TX ${res.transaction_id} posted via sp_execute_transfer.`,
      });
      await queryClient.invalidateQueries({ queryKey: ["accounts"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      await queryClient.invalidateQueries({ queryKey: ["transactions"] });
    } catch (err) {
      const msg = err instanceof ApiError ? `${err.code}: ${err.message}` : "Transfer failed";
      toast({ kind: "error", title: "Transfer refused by database", description: msg });
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Customer Transfers</h1>
        <p className="text-xs text-[#929BB5]">
          Ordered account row locking, SHA-256 idempotency protection, and PostgreSQL double-entry settlement.
        </p>
      </div>

      {isLoading ? (
        <Skeleton className="h-72" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load owned accounts"} onRetry={() => refetch()} />
      ) : (
        <div className="space-y-4">
          {senderObj && parseMinorUnits(senderObj.balance) === BigInt(0) && (
            <div
              role="status"
              className="rounded-2xl border border-[#F5A623]/40 bg-[#F5A623]/10 px-4 py-3 text-xs text-[#CBD3EC]"
            >
              <div className="font-semibold text-[#F9C25B]">Account requires an initial deposit</div>
              <p className="mt-1">
                Account <span className="font-mono font-semibold text-[#F3F5FC]">{senderObj.account_number}</span> currently has a derived balance of{" "}
                <span className="font-mono text-[#F3F5FC]">{formatMoney(senderObj.balance, senderObj.currency_code)}</span>. A{" "}
                <strong className="text-[#F3F5FC]">Teller or Administrator</strong> must deposit funds into your account before you can make transfers.
              </p>
            </div>
          )}

          <div className="grid gap-5 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Transfer Initiation</CardTitle>
              <CardDescription>
                Money is validated with exact minor-unit decimal checks and executed inside sp_execute_transfer().
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleReview} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[#CBD3EC]">From Owned Account</label>
                  <Select
                    value={effectiveSender}
                    onChange={(e) => setSenderAccount(e.target.value)}
                    disabled={activeAccounts.length === 0}
                  >
                    {activeAccounts.length === 0 ? (
                      <option value="">No active owned accounts available</option>
                    ) : (
                      activeAccounts.map((a) => (
                        <option key={a.account_id} value={a.account_number}>
                          {a.account_number} · {a.currency_code} · Balance {formatMoney(a.balance, a.currency_code)}
                        </option>
                      ))
                    )}
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[#CBD3EC]">Destination Account Number</label>
                  <div className="flex gap-2">
                    <Input
                      value={receiverAccount}
                      onChange={(e) => {
                        setReceiverAccount(e.target.value);
                        setRecipient(null);
                        setLookupError(null);
                      }}
                      placeholder="e.g. ACC-0002"
                      className="font-mono uppercase"
                    />
                    <Button type="button" variant="secondary" onClick={handleLookup} disabled={lookingUp}>
                      <Search className="h-3.5 w-3.5" />
                      {lookingUp ? "Checking..." : "Verify Recipient"}
                    </Button>
                  </div>
                  {lookupError && <p className="text-[11px] text-[#F48791]">{lookupError}</p>}
                  {recipient && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#16C784]/35 bg-[#16C784]/10 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-[#16C784]" />
                        <span className="font-medium text-[#F3F5FC]">
                          Holder: {recipient.masked_owner_name}
                        </span>
                        <span className="font-mono text-[#929BB5]">({recipient.currency_code})</span>
                      </div>
                      <StatusBadge status={recipient.status} />
                    </div>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#CBD3EC]">
                      Amount ({senderObj?.currency_code || "PKR"})
                    </label>
                    <Input
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="0.00"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#CBD3EC]">Reference / Description</label>
                    <Input
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Optional payment note"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-[#1E2642] bg-[#0B0F1F] px-3 py-2 text-[11px] text-[#929BB5]">
                  <span>Session Idempotency-Key:</span>
                  <span className="font-mono text-[#CBD3EC]">{idempotencyKey}</span>
                </div>

                <Button type="submit" size="lg" className="w-full" disabled={!effectiveSender || submitting}>
                  Review &amp; Confirm Transfer
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </form>
            </CardContent>
          </Card>

          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#16C784]" />
                  Sender Guardrails
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                {senderObj ? (
                  <>
                    <div className="flex justify-between border-b border-[#1E2642] pb-2">
                      <span className="text-[#929BB5]">Available Balance</span>
                      <span className="font-mono font-semibold text-[#45D4D9]">
                        {formatMoney(senderObj.balance, senderObj.currency_code)}
                      </span>
                    </div>
                    <div className="flex justify-between border-b border-[#1E2642] pb-2">
                      <span className="text-[#929BB5]">Single Limit</span>
                      <span className="font-mono">{formatMoney(senderObj.single_transfer_limit, senderObj.currency_code)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#929BB5]">Daily Limit</span>
                      <span className="font-mono">{formatMoney(senderObj.daily_transfer_limit, senderObj.currency_code)}</span>
                    </div>
                  </>
                ) : (
                  <p className="text-[#929BB5]">No active account selected.</p>
                )}
              </CardContent>
            </Card>

            {result && (
              <Card className="border-[#16C784]/40 bg-[#16C784]/10">
                <CardHeader>
                  <CardTitle className="text-[#16C784]">Latest Settlement Receipt</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-xs">
                  <div className="text-[#929BB5]">Transaction UUID:</div>
                  <div className="font-mono break-all text-[#F3F5FC]">{result.transaction_id}</div>
                  <div className="pt-1"><StatusBadge status={result.status} /></div>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
        </div>
      )}

      <Modal
        open={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Confirm Transfer Submission"
        subtitle={`Idempotency-Key: ${idempotencyKey}`}
        maxWidth="max-w-md"
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-2 rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-4">
            <div className="flex justify-between">
              <span className="text-[#929BB5]">From</span>
              <span className="font-mono font-semibold">{effectiveSender}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#929BB5]">To</span>
              <span className="font-mono font-semibold">
                {receiverAccount.trim().toUpperCase()} {recipient ? `(${recipient.masked_owner_name})` : ""}
              </span>
            </div>
            <div className="flex justify-between border-t border-[#1E2642] pt-2">
              <span className="text-[#929BB5]">Amount</span>
              <span className="font-mono text-sm font-semibold text-[#45D4D9]">
                {formatMoney(amount.trim(), senderObj?.currency_code || "PKR")}
              </span>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={submitting}>
              Back
            </Button>
            <Button onClick={handleExecuteTransfer} disabled={submitting}>
              {submitting ? "Posting to PostgreSQL..." : "Confirm & Post Transfer"}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
