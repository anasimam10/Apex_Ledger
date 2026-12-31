"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Landmark, ShieldCheck, UserPlus } from "lucide-react";
import { z } from "zod";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/components/layout/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";

const registerSchema = z.object({
  full_name: z.string().trim().min(2, "Full name must be at least 2 characters").max(150),
  national_id: z.string().trim().min(4, "National ID must be at least 4 characters").max(30),
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters").max(256),
  currency_code: z.enum(["PKR", "USD"]),
  account_type: z.enum(["CHECKING", "SAVINGS"]),
});

export default function RegisterPage() {
  const router = useRouter();
  const { user } = useAuth();

  const [fullName, setFullName] = useState("");
  const [nationalId, setNationalId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [currencyCode, setCurrencyCode] = useState<"PKR" | "USD">("PKR");
  const [accountType, setAccountType] = useState<"CHECKING" | "SAVINGS">("CHECKING");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      router.replace("/");
    }
  }, [router, user]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const parsed = registerSchema.safeParse({
      full_name: fullName,
      national_id: nationalId,
      email,
      password,
      currency_code: currencyCode,
      account_type: accountType,
    });
    if (!parsed.success) {
      setErrorMsg(parsed.error.issues[0]?.message || "Please verify all registration fields.");
      return;
    }

    setSubmitting(true);
    try {
      await api.register(parsed.data);
      router.push("/login?registered=1");
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("Unable to complete customer registration right now.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <div className="w-full max-w-md space-y-5">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4169FF] to-[#876BFF] shadow-[0_0_32px_rgba(65,105,255,0.45)]">
            <Landmark className="h-6 w-6 text-white" />
          </div>
          <h1 className="mt-3 text-xl font-semibold tracking-tight text-[#F3F5FC]">
            Open an ApexLedger Account
          </h1>
          <p className="mt-1 text-xs text-[#929BB5]">
            Register a customer profile and an active double-entry ledger account
          </p>
        </div>

        <Card className="border-[#232D4E] bg-[#101426]/95">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <UserPlus className="h-4 w-4 text-[#4169FF]" />
              Customer Registration
            </CardTitle>
            <CardDescription>
              Assigns CUSTOMER access only. Accounts open ACTIVE with a 0.00 ledger-derived balance until funded by a Teller or Administrator.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-3.5">
              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#E45B68]/40 bg-[#E45B68]/10 px-3.5 py-2.5 text-xs text-[#F48791]"
                >
                  {errorMsg}
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="reg-name" className="text-xs font-medium text-[#CBD3EC]">
                  Full Name
                </label>
                <Input
                  id="reg-name"
                  placeholder="Ayesha Siddiqui"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  disabled={submitting}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="reg-nid" className="text-xs font-medium text-[#CBD3EC]">
                  National ID
                </label>
                <Input
                  id="reg-nid"
                  placeholder="NID-42101-998877"
                  value={nationalId}
                  onChange={(e) => setNationalId(e.target.value)}
                  disabled={submitting}
                  className="font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="reg-email" className="text-xs font-medium text-[#CBD3EC]">
                  Email address
                </label>
                <Input
                  id="reg-email"
                  type="email"
                  autoComplete="email"
                  placeholder="ayesha@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={submitting}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="reg-password" className="text-xs font-medium text-[#CBD3EC]">
                  Password (minimum 8 characters)
                </label>
                <div className="relative">
                  <Input
                    id="reg-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={submitting}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#929BB5] hover:text-[#F3F5FC] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="reg-ccy" className="text-xs font-medium text-[#CBD3EC]">
                    Currency
                  </label>
                  <Select
                    id="reg-ccy"
                    value={currencyCode}
                    onChange={(e) => setCurrencyCode(e.target.value as "PKR" | "USD")}
                    disabled={submitting}
                  >
                    <option value="PKR">PKR</option>
                    <option value="USD">USD</option>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="reg-type" className="text-xs font-medium text-[#CBD3EC]">
                    Account Type
                  </label>
                  <Select
                    id="reg-type"
                    value={accountType}
                    onChange={(e) => setAccountType(e.target.value as "CHECKING" | "SAVINGS")}
                    disabled={submitting}
                  >
                    <option value="CHECKING">CHECKING</option>
                    <option value="SAVINGS">SAVINGS</option>
                  </Select>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-[#1E2642] bg-[#0B0F1E] px-3 py-2.5 text-[11px] text-[#929BB5]">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#45D4D9]" />
                <span>
                  Your account balance starts strictly at 0.00 derived from the double-entry ledger. Deposits are accepted only by authorized Teller or Admin staff.
                </span>
              </div>

              <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                {submitting ? "Creating Account..." : "Create Customer Account"}
              </Button>

              <div className="pt-1 text-center text-xs text-[#929BB5]">
                Already have an account?{" "}
                <Link href="/login" className="font-medium text-[#7DA0FF] hover:underline">
                  Sign in
                </Link>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
