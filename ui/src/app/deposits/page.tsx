"use client";

import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Landmark, Search } from "lucide-react";
import { z } from "zod";
import { api, ApiError } from "@/lib/api";
import type { BankAccount } from "@/lib/types";
import { formatDateTime, formatMoney } from "@/lib/format";
import { isValidPositiveMoneyInput } from "@/lib/money";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { AccessDeniedCard, EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";

const depositSchema = z.object({
  account_number: z.string().trim().min(3, "Select or enter an account number"),
  amount: z.string().refine(isValidPositiveMoneyInput, "Enter a valid positive amount (<= 2 decimal places)"),
  description: z.string().trim().min(2, "Enter a brief deposit reference").max(255),
});

export default function DepositsPage() {
  const { hasAnyRole } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const canDeposit = hasAnyRole("TELLER", "ADMIN");

  const [acctSearch, setAcctSearch] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [matchedAcct, setMatchedAcct] = useState<BankAccount | null>(null);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("Teller counter cash deposit");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const { data: recentDeposits, isLoading, error, refetch } = useQuery({
    queryKey: ["deposits", "recent"],
    queryFn: () => api.recentDeposits(25),
    enabled: canDeposit,
  });

  const { data: acctHits } = useQuery({
    queryKey: ["accounts", "deposit-lookup", acctSearch],
    queryFn: () => api.accounts({ search: acctSearch }),
    enabled: canDeposit && acctSearch.trim().length >= 2,
  });

  if (!canDeposit) {
    return <AccessDeniedCard requiredRoles="TELLER or ADMIN" />;
  }

  const handleLookupAccount = async (targetNum?: string) => {
    const cleaned = (targetNum || accountNumber).trim().toUpperCase();
    if (!cleaned) return;
    try {
      const acct = await api.accountDetail(cleaned);
      setAccountNumber(acct.account_number);
      setMatchedAcct(acct);
    } catch (err) {
      setMatchedAcct(null);
      toast({
        kind: "error",
        title: "Account lookup failed",
        description: err instanceof ApiError ? err.message : "Account not found",
      });
    }
  };

  const handleReview = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = depositSchema.safeParse({
      account_number: accountNumber.trim().toUpperCase(),
      amount: amount.trim(),
      description,
    });
    if (!parsed.success) {
      toast({ kind: "error", title: "Invalid deposit input", description: parsed.error.issues[0]?.message });
      return;
    }
    setConfirmOpen(true);
  };

  const handleExecuteDeposit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await api.deposit(
        {
          account_number: accountNumber.trim().toUpperCase(),
          amount: amount.trim(),
          description: description.trim(),
        },
        idempotencyKey
      );
      toast({
        kind: "success",
        title: "Deposit posted to ledger",
        description: `TX ${res.transaction_id} · Status ${res.status}`,
      });
      setConfirmOpen(false);
      setIdempotencyKey(crypto.randomUUID());
      setAmount("");
      await queryClient.invalidateQueries({ queryKey: ["deposits"] });
      await queryClient.invalidateQueries({ queryKey: ["accounts"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      await queryClient.invalidateQueries({ queryKey: ["transactions"] });
      if (accountNumber.trim()) {
        handleLookupAccount(accountNumber.trim());
      }
    } catch (err) {
      const msg = err instanceof ApiError ? `${err.code}: ${err.message}` : "Deposit failed";
      toast({ kind: "error", title: "Deposit refused by database", description: msg });
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[#F3F5FC]">Counter Deposits</h1>
        <p className="text-xs text-[#929BB5]">
          Authorized TELLER and ADMIN deposits via sp_deposit_funds() with transactional idempotency keys.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Landmark className="h-4 w-4 text-[#45D4D9]" />
              Post Cash Deposit
            </CardTitle>
            <CardDescription>Search by customer name or verify exact account number before posting.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#CBD3EC]">Quick Customer Account Search</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#647093]" />
                <Input
                  value={acctSearch}
                  onChange={(e) => setAcctSearch(e.target.value)}
                  placeholder="Type at least 2 characters (e.g. ACC-0001 or cust1)..."
                  className="pl-8"
                />
              </div>
              {acctHits && acctHits.length > 0 && acctSearch.trim().length >= 2 && (
                <div className="max-h-36 overflow-y-auto rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-1">
                  {acctHits.slice(0, 6).map((a) => (
                    <button
                      key={a.account_id}
                      type="button"
                      onClick={() => {
                        setAccountNumber(a.account_number);
                        setMatchedAcct(a);
                        setAcctSearch("");
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs hover:bg-[#151B32] cursor-pointer"
                    >
                      <span>
                        <strong className="font-mono text-[#7DA0FF]">{a.account_number}</strong> · {a.full_name}
                      </span>
                      <StatusBadge status={a.status} />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <form onSubmit={handleReview} className="space-y-4 border-t border-[#1E2642] pt-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#CBD3EC]">Account Number</label>
                <div className="flex gap-2">
                  <Input
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value)}
                    placeholder="ACC-0001"
                    className="font-mono uppercase"
                  />
                  <Button type="button" variant="secondary" onClick={() => handleLookupAccount()}>
                    Load Account
                  </Button>
                </div>
                {matchedAcct && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#16C784]/35 bg-[#16C784]/10 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-[#16C784]" />
                      <span className="font-medium text-[#F3F5FC]">{matchedAcct.full_name}</span>
                      <span className="font-mono text-[#929BB5]">
                        Current Balance: {formatMoney(matchedAcct.balance, matchedAcct.currency_code)}
                      </span>
                    </div>
                    <StatusBadge status={matchedAcct.status} />
                  </div>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[#CBD3EC]">
                    Amount ({matchedAcct?.currency_code || "Currency of Account"})
                  </label>
                  <Input
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="1000.00"
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[#CBD3EC]">Description</label>
                  <Input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Teller deposit note"
                  />
                </div>
              </div>

              <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                Review &amp; Post Deposit
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Operational Rules</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs text-[#929BB5]">
            <p>1. Target account must be in <strong className="text-[#16C784]">ACTIVE</strong> status.</p>
            <p>2. Debits Vault Cash (<span className="font-mono text-[#F3F5FC]">1000-*</span>) and credits Customer Deposit (<span className="font-mono text-[#F3F5FC]">2000-*</span>).</p>
            <p>3. Idempotency key: <span className="font-mono text-[#CBD3EC]">{idempotencyKey}</span></p>
          </CardContent>
        </Card>
      </div>

      {/* Recent Deposits */}
      <Card>
        <CardHeader>
          <CardTitle>Recent Deposits</CardTitle>
          <CardDescription>Real-time ledger deposit log scoped to your session permissions</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-44" />
          ) : error ? (
            <ErrorState message={error instanceof Error ? error.message : "Failed to load deposits"} onRetry={() => refetch()} />
          ) : !recentDeposits || recentDeposits.length === 0 ? (
            <EmptyState title="No deposits found" description="Submitted deposits will appear here immediately." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] text-[11px] text-[#929BB5]">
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
                  {recentDeposits.map((d) => (
                    <tr key={d.transaction_id}>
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

      <Modal
        open={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Confirm Cash Deposit"
        subtitle={`Account ${accountNumber.trim().toUpperCase()}`}
        maxWidth="max-w-md"
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-2 rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-4">
            <div className="flex justify-between">
              <span className="text-[#929BB5]">Target Account</span>
              <span className="font-mono font-semibold">{accountNumber.trim().toUpperCase()}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#929BB5]">Amount</span>
              <span className="font-mono text-sm font-semibold text-[#16C784]">
                {formatMoney(amount.trim(), matchedAcct?.currency_code || "PKR")}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#929BB5]">Note</span>
              <span className="text-[#CBD3EC]">{description}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={submitting}>Cancel</Button>
            <Button onClick={handleExecuteDeposit} disabled={submitting}>
              {submitting ? "Posting Deposit..." : "Confirm Deposit"}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
