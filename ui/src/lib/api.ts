import type {
  AccountStatement,
  AuditEvent,
  AuditVerificationResult,
  AuditorDashboard,
  AuthUser,
  BankAccount,
  ComplianceDashboard,
  CustomerDashboard,
  DashboardOverview,
  FraudAlert,
  FraudAlertSummary,
  FraudRule,
  HealthStatus,
  MaskedRecipient,
  PaginatedTransactions,
  RecentDeposit,
  RegisterPayload,
  RegisterResult,
  ReportsSummary,
  TellerDashboard,
  TransactionDetail,
  UserAccount,
} from "./types";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let onUnauthorizedHandler: (() => void) | null = null;

export function registerUnauthorizedHandler(cb: (() => void) | null) {
  onUnauthorizedHandler = cb;
}

async function request<T>(path: string, init?: RequestInit, skipAuthRedirect = false): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(isMutation ? { "X-Requested-With": "ApexLedger" } : {}),
    ...((init?.headers as Record<string, string>) || {}),
  };

  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers,
  });

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { detail: text };
  }

  if (!res.ok) {
    if (res.status === 401 && !skipAuthRedirect && onUnauthorizedHandler) {
      onUnauthorizedHandler();
    }
    const detail = (parsed as { detail?: unknown })?.detail;
    if (detail && typeof detail === "object" && "code" in detail) {
      const d = detail as { code: string; message?: string };
      throw new ApiError(res.status, d.code, d.message || d.code);
    }
    throw new ApiError(
      res.status,
      `HTTP_${res.status}`,
      typeof detail === "string" ? detail : `Request failed with status ${res.status}`
    );
  }

  return parsed as T;
}

function buildRangeQuery(params: { days?: number; start_date?: string; end_date?: string }) {
  const q = new URLSearchParams();
  if (params.days) q.set("days", String(params.days));
  if (params.start_date) q.set("start_date", params.start_date);
  if (params.end_date) q.set("end_date", params.end_date);
  return q.toString();
}

export const api = {
  // Authentication
  register: (payload: RegisterPayload) =>
    request<RegisterResult>(
      "/auth/register",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      true
    ),
  login: (email: string, password: string) =>
    request<AuthUser>(
      "/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ email, password }),
      },
      true
    ),
  logout: () =>
    request<{ status: string }>(
      "/auth/logout",
      { method: "POST" },
      true
    ),
  me: () => request<AuthUser>("/auth/me", undefined, true),

  // Minimal health
  health: () => request<HealthStatus>("/health", undefined, true),

  // Admin directory
  users: () => request<UserAccount[]>("/users"),

  // Role dashboards
  customerDashboard: (params: { days?: number; start_date?: string; end_date?: string }) =>
    request<CustomerDashboard>(`/dashboard/customer?${buildRangeQuery(params)}`),
  tellerDashboard: (params: { days?: number; start_date?: string; end_date?: string }) =>
    request<TellerDashboard>(`/dashboard/teller?${buildRangeQuery(params)}`),
  adminDashboard: (params: { days?: number; start_date?: string; end_date?: string }) =>
    request<DashboardOverview>(`/dashboard/admin?${buildRangeQuery(params)}`),
  overview: (params: { days?: number; start_date?: string; end_date?: string }) =>
    request<DashboardOverview>(`/dashboard/admin?${buildRangeQuery(params)}`),
  complianceDashboard: (params: { days?: number; start_date?: string; end_date?: string }) =>
    request<ComplianceDashboard>(`/dashboard/compliance?${buildRangeQuery(params)}`),
  auditorDashboard: () => request<AuditorDashboard>("/dashboard/auditor"),

  // Accounts & Lookup
  accounts: (params?: { search?: string; status?: string; currency_code?: string }) => {
    const q = new URLSearchParams();
    if (params?.search) q.set("search", params.search);
    if (params?.status && params.status !== "ALL") q.set("status", params.status);
    if (params?.currency_code && params.currency_code !== "ALL") q.set("currency_code", params.currency_code);
    const qs = q.toString();
    return request<BankAccount[]>(qs ? `/accounts?${qs}` : "/accounts");
  },
  accountDetail: (number: string) =>
    request<BankAccount>(`/accounts/${encodeURIComponent(number)}`),
  statement: (number: string, params: { days?: number; start_date?: string; end_date?: string } = { days: 31 }) =>
    request<AccountStatement>(`/accounts/${encodeURIComponent(number)}/statement?${buildRangeQuery(params)}`),
  lookupRecipient: (accountNumber: string) =>
    request<MaskedRecipient>(`/recipients/lookup?account_number=${encodeURIComponent(accountNumber.trim())}`),
  setAccountStatus: (number: string, status: "ACTIVE" | "FROZEN" | "CLOSED") =>
    request<{ account_number: string; status: string; balance: string }>(
      `/accounts/${encodeURIComponent(number)}/status`,
      {
        method: "POST",
        body: JSON.stringify({ status }),
      }
    ),

  // Money Operations (session identity enforced by backend; no acting_user_email in payload)
  recentDeposits: (limit = 25) => request<RecentDeposit[]>(`/deposits/recent?limit=${limit}`),
  deposit: (
    payload: { account_number: string; amount: string; description: string },
    idempotencyKey: string
  ) =>
    request<{ transaction_id: string; status: "POSTED" | "REVERSED" }>("/deposits", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(payload),
    }),
  transfer: (
    payload: { sender_account: string; receiver_account: string; amount: string; description: string },
    idempotencyKey: string
  ) =>
    request<{ transaction_id: string; status: "POSTED" | "REVERSED" }>("/transfers", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(payload),
    }),
  reverse: (txId: string, reason: string) =>
    request<{ reversal_transaction_id: string }>(
      `/transfers/${encodeURIComponent(txId)}/reverse`,
      {
        method: "POST",
        body: JSON.stringify({ reason }),
      }
    ),

  // Transactions
  transactions: (params: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== "" && v !== "ALL") q.set(k, String(v));
    });
    return request<PaginatedTransactions>(`/transactions?${q.toString()}`);
  },
  transactionDetail: (txId: string) =>
    request<TransactionDetail>(`/transactions/${encodeURIComponent(txId)}`),

  // Fraud & Compliance
  fraudScan: () =>
    request<Array<{ rule_code: string; alerts_recorded: number }>>("/fraud/scan", {
      method: "POST",
    }),
  fraudRules: () => request<FraudRule[]>("/fraud/rules"),
  createFraudRule: (payload: {
    rule_name: string;
    description: string;
    severity: "LOW" | "MEDIUM" | "HIGH";
    window_seconds: number;
    is_enabled: boolean;
    logic: "AND" | "OR";
    conditions: Array<{ field: string; operator: string; value: string }>;
  }) =>
    request<FraudRule>("/fraud/rules", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateFraudRule: (
    ruleId: number,
    payload: {
      rule_name: string;
      description: string;
      severity: "LOW" | "MEDIUM" | "HIGH";
      window_seconds: number;
      min_count?: number;
      min_amount?: string;
      is_enabled: boolean;
      logic?: "AND" | "OR";
      conditions?: Array<{ field: string; operator: string; value: string }>;
    }
  ) =>
    request<FraudRule>(`/fraud/rules/${ruleId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  toggleFraudRule: (ruleId: number, isEnabled: boolean) =>
    request<{ rule_id: number; is_enabled: boolean }>(`/fraud/rules/${ruleId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ is_enabled: isEnabled }),
    }),
  deleteFraudRule: (ruleId: number) =>
    request<{ rule_id: number; deleted: boolean }>(`/fraud/rules/${ruleId}`, {
      method: "DELETE",
    }),
  fraudAlertSummary: () => request<FraudAlertSummary>("/fraud/alerts/summary"),
  fraudAlerts: (params?: { status?: string; rule_code?: string; search?: string }) => {
    const q = new URLSearchParams();
    if (params?.status && params.status !== "ALL") q.set("status", params.status);
    if (params?.rule_code && params.rule_code !== "ALL") q.set("rule_code", params.rule_code);
    if (params?.search) q.set("search", params.search);
    const qs = q.toString();
    return request<FraudAlert[]>(qs ? `/fraud/alerts?${qs}` : "/fraud/alerts");
  },
  updateAlertStatus: (alertId: number, alertStatus: "OPEN" | "DISMISSED" | "CONFIRMED") =>
    request<{ alert_id: number; alert_status: string }>(`/fraud/alerts/${alertId}`, {
      method: "PATCH",
      body: JSON.stringify({ alert_status: alertStatus }),
    }),

  // Audit
  auditVerify: () => request<AuditVerificationResult>("/audit/verify"),
  auditEvents: (limit = 50, entity?: string) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (entity && entity !== "ALL") q.set("entity", entity);
    return request<AuditEvent[]>(`/audit/events?${q.toString()}`);
  },

  // Reports
  reportsSummary: (days = 30) => request<ReportsSummary>(`/reports/summary?days=${days}`),
};
