"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, ChevronDown, ChevronUp, Eye, EyeOff, Landmark, Lock, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/components/layout/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

const DEMO_IDENTITIES = [
  { role: "ADMIN", email: "admin@apex.test", desc: "Accounts, freeze/activate, reversals, users" },
  { role: "COMPLIANCE_OFFICER", email: "compliance@apex.test", desc: "Fraud scans, alerts, layering investigation" },
  { role: "AUDITOR", email: "auditor@apex.test", desc: "SHA-256 hash chain verification & audit log" },
  { role: "TELLER", email: "teller@apex.test", desc: "Customer lookup & teller window deposits" },
  { role: "CUSTOMER", email: "cust1@apex.test", desc: "Own accounts, statements & transfers" },
]; 

export default function LoginPage() {
  const router = useRouter();
  const { user, login } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockoutMsg, setLockoutMsg] = useState<string | null>(null);
  const [registrationSuccess, setRegistrationSuccess] = useState(false);
  const [showDemo, setShowDemo] = useState(false);

  const isDev = process.env.NODE_ENV !== "production";

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("registered") === "1") {
      setRegistrationSuccess(true);
    }
  }, []);

  useEffect(() => {
    if (user) {
      router.replace("/");
    }
  }, [router, user]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setLockoutMsg(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setErrorMsg(parsed.error.issues[0]?.message || "Please check your credentials.");
      return;
    }

    setSubmitting(true);
    try {
      await login(parsed.data.email, parsed.data.password);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429 || err.code === "RATE_LIMITED") {
          setLockoutMsg(err.message);
        } else {
          setErrorMsg(err.message);
        }
      } else {
        setErrorMsg("Unable to reach authentication service.");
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
            ApexLedger Operations
          </h1>
          <p className="mt-1 text-xs text-[#929BB5]">
            Every Transaction Accounted For. Every Risk Under Watch.
          </p>
        </div>

        <Card className="border-[#232D4E] bg-[#101426]/95">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Lock className="h-4 w-4 text-[#4169FF]" />
              Sign in to your workspace
            </CardTitle>
            <CardDescription>
              Where financial confidence meets intelligent banking.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {registrationSuccess && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-xl border border-[#16C784]/45 bg-[#16C784]/15 px-3.5 py-3 text-xs font-medium text-[#3CE09F]"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#16C784]" />
                  <span>Account created successfully! You can now sign in to your ApexLedger account.</span>
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#E45B68]/40 bg-[#E45B68]/10 px-3.5 py-2.5 text-xs text-[#F48791]"
                >
                  {errorMsg}
                </div>
              )}

              {lockoutMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/10 px-3.5 py-2.5 text-xs text-[#F9C25B]"
                >
                  {lockoutMsg}
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="login-email" className="text-xs font-medium text-[#CBD3EC]">
                  Email address
                </label>
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  placeholder="name@apex.test"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={submitting}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="login-password" className="text-xs font-medium text-[#CBD3EC]">
                  Password
                </label>
                <div className="relative">
                  <Input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder="Enter password"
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

              <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                {submitting ? "Authenticating..." : "Sign in"}
              </Button>

              <div className="pt-1 text-center text-xs text-[#929BB5]">
                New customer?{" "}
                <Link href="/register" className="font-medium text-[#7DA0FF] hover:underline">
                  Create an account
                </Link>
              </div>
            </form>

            {isDev && (
              <div className="mt-5 border-t border-[#1E2642] pt-4">
                <button
                  type="button"
                  onClick={() => setShowDemo((v) => !v)}
                  className="flex w-full items-center justify-between text-left text-[11px] font-medium text-[#929BB5] hover:text-[#F3F5FC] cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-[#45D4D9]" />
                    Authorized Access Profiles (emails only)
                  </span>
                  {showDemo ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {showDemo && (
                  <div className="mt-2.5 space-y-1.5">
                    {DEMO_IDENTITIES.map((d) => (
                      <button
                        key={d.email}
                        type="button"
                        onClick={() => setEmail(d.email)}
                        className="flex w-full items-center justify-between rounded-xl border border-[#1E2642] bg-[#0B0F1E] px-3 py-2 text-left transition-colors hover:border-[#4169FF]/45 hover:bg-[#151B32] cursor-pointer"
                      >
                        <div>
                          <div className="font-mono text-[11px] text-[#F3F5FC]">{d.email}</div>
                          <div className="text-[10px] text-[#7E88A6]">{d.desc}</div>
                        </div>
                        <Badge variant="blue">{d.role}</Badge>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
