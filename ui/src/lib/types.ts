export type RoleName =
  | "CUSTOMER"
  | "TELLER"
  | "ADMIN"
  | "COMPLIANCE_OFFICER"
  | "AUDITOR";

export interface AuthUser {
  user_id: string;
  email: string;
  full_name: string | null;
  roles: RoleName[];
}

export interface RegisterPayload {
  email: string;
  password: string;
  full_name: string;
  national_id: string;
  currency_code: "PKR" | "USD";
  account_type: "CHECKING" | "SAVINGS";
}

export interface RegisterResult {
  user_id: string;
  email: string;
  full_name: string;
  account_number: string;
  currency_code: string;
  account_status: string;
}

export interface HealthStatus {
  status: string;
}

export interface UserAccount {
  user_id: string;
  email: string;
  is_active: boolean;
  roles: RoleName[];
  full_name: string | null;
  created_at: string;
}

export interface BankAccount {
  account_id: string;
  account_number: string;
  full_name: string;
  owner_email: string | null;
  account_type: "CHECKING" | "SAVINGS";
  currency_code: string;
  status: "ACTIVE" | "FROZEN" | "CLOSED";
  balance: string;
  single_transfer_limit: string;
  daily_transfer_limit: string;
  kyc_status: "PENDING" | "VERIFIED" | "REJECTED";
  risk_score: string | null;
  created_at: string;
}

export interface MaskedRecipient {
  account_number: string;
  currency_code: string;
  status: "ACTIVE" | "FROZEN" | "CLOSED";
  masked_owner_name: string;
}

export interface StatementLine {
  entry_id: number;
  created_at: string;
  entry_type: "DEBIT" | "CREDIT";
  amount: string;
  transaction_type: "DEPOSIT" | "TRANSFER" | "REVERSAL";
  transaction_status: "POSTED" | "REVERSED";
  reference_code: string;
  description: string;
  transaction_id: string;
}

export interface AccountStatement {
  account_number: string;
  currency_code: string;
  status: "ACTIVE" | "FROZEN" | "CLOSED";
  balance: string;
  lines: StatementLine[];
}

export interface RecentDeposit {
  transaction_id: string;
  reference_code: string;
  status: "POSTED" | "REVERSED";
  description: string;
  created_at: string;
  created_by_email: string;
  account_number: string;
  customer_name: string;
  currency_code: string;
  amount: string;
}

export interface TransactionListItem {
  transaction_id: string;
  reference_code: string;
  transaction_type: "DEPOSIT" | "TRANSFER" | "REVERSAL";
  status: "POSTED" | "REVERSED";
  description: string;
  created_at: string;
  created_by_email: string | null;
  amount: string;
  currency_code: string | null;
  from_account: string | null;
  to_account: string | null;
  alert_count: number;
  alert_severity: "LOW" | "MEDIUM" | "HIGH" | null;
  customer_risk_score: string | null;
}

export interface PaginatedTransactions {
  total: number;
  page: number;
  page_size: number;
  items: TransactionListItem[];
}

export interface JournalEntryLine {
  entry_id: number;
  entry_type: "DEBIT" | "CREDIT";
  amount: string;
  currency_code: string;
  ledger_account_code: string;
  ledger_account_name: string;
  classification: string;
  account_number: string | null;
  customer_name: string | null;
  created_at: string;
}

export interface FraudAlert {
  alert_id: number;
  rule_code: string;
  rule_name: string;
  severity: "LOW" | "MEDIUM" | "HIGH";
  account_number: string;
  customer_name?: string;
  transaction_id: string;
  reference_code?: string;
  transaction_status: "POSTED" | "REVERSED";
  transaction_amount?: string;
  currency_code?: string;
  alert_status: "OPEN" | "DISMISSED" | "CONFIRMED";
  dismissed_at?: string | null;
  evidence: Record<string, unknown>;
  detected_at: string;
}

export interface FraudAlertSummary {
  total_alerts: number;
  open_alerts: number;
  confirmed_alerts: number;
  dismissed_alerts: number;
  dismissed_retention_seconds: number;
}

export interface TransactionDetail {
  transaction_id: string;
  reference_code: string;
  transaction_type: "DEPOSIT" | "TRANSFER" | "REVERSAL";
  status: "POSTED" | "REVERSED";
  description: string;
  created_at: string;
  created_by_email: string | null;
  journal_entries: JournalEntryLine[];
  reversal: {
    reversal_id: number;
    original_transaction_id: string;
    reversal_transaction_id: string;
    reason: string;
    authorized_by_email: string;
    reversed_at: string;
  } | null;
  fraud_alerts: Array<{
    alert_id: number;
    rule_code: string;
    rule_name: string;
    severity: "LOW" | "MEDIUM" | "HIGH";
    account_number: string;
    alert_status: "OPEN" | "DISMISSED" | "CONFIRMED";
    evidence: Record<string, unknown>;
    detected_at: string;
  }>;
}

export interface CustomerDashboard {
  range: { start: string; end: string; days: number };
  owned_accounts_count: number;
  balances_by_currency: Array<{
    currency_code: string;
    account_count: number;
    total_balance: string;
  }>;
  accounts: Array<{
    account_id: string;
    account_number: string;
    account_type: "CHECKING" | "SAVINGS";
    currency_code: string;
    status: "ACTIVE" | "FROZEN" | "CLOSED";
    balance: string;
    single_transfer_limit: string;
    daily_transfer_limit: string;
  }>;
  period_cashflow: Array<{
    currency_code: string;
    sent_total: string;
    received_total: string;
    tx_count: number;
  }>;
  daily_cashflow: Array<{
    day: string;
    currency_code: string;
    sent_amount: string;
    received_amount: string;
    tx_count: number;
  }>;
  recent_activity: Array<{
    transaction_id: string;
    reference_code: string;
    transaction_type: "DEPOSIT" | "TRANSFER" | "REVERSAL";
    status: "POSTED" | "REVERSED";
    description: string;
    created_at: string;
    account_number: string;
    entry_type: "DEBIT" | "CREDIT";
    amount: string;
    currency_code: string;
  }>;
}

export interface TellerDashboard {
  range: { start: string; end: string; days: number };
  accounts: {
    total_accounts: number;
    active_accounts: number;
    frozen_accounts: number;
  };
  deposit_summary_by_currency: Array<{
    currency_code: string;
    deposit_count: number;
    deposit_volume: string;
  }>;
  daily_deposits: Array<{
    day: string;
    currency_code: string;
    deposit_count: number;
    deposit_volume: string;
  }>;
  recent_deposits: Array<{
    transaction_id: string;
    reference_code: string;
    status: "POSTED" | "REVERSED";
    description: string;
    created_at: string;
    account_number: string;
    customer_name: string;
    currency_code: string;
    amount: string;
  }>;
}

export interface DashboardOverview {
  range: {
    start: string;
    end: string;
    days: number;
  };
  kpis: {
    total_transactions: number;
    posted_transactions: number;
    reversed_transactions: number;
    success_rate_pct: string;
    volume_by_currency: Array<{
      currency_code: string;
      volume: string;
      tx_count: number;
    }>;
    accounts: {
      total_accounts: number;
      active_accounts: number;
      frozen_accounts: number;
      closed_accounts: number;
    };
    open_alerts: number;
    recent_reversals: number;
    ledger_integrity: {
      is_valid: boolean;
      chain_valid: boolean;
      ledger_problems: number;
      audit_records: number;
    };
  };
  daily_activity: Array<{
    day: string;
    currency_code: string;
    tx_count: number;
    volume: string;
    transfer_volume: string;
    deposit_volume: string;
  }>;
  distributions: {
    by_status: Array<{ status: string; count: number }>;
    by_type: Array<{ transaction_type: string; count: number }>;
    by_entry_type: Array<{
      entry_type: string;
      currency_code: string;
      count: number;
      total: string;
    }>;
  };
}

export interface ComplianceDashboard {
  range: { start: string; end: string; days: number };
  summary: {
    total_alerts: number;
    open_alerts: number;
    dismissed_alerts: number;
    confirmed_alerts: number;
    accounts_requiring_investigation: number;
    last_detected_at: string | null;
  };
  alerts_by_rule: Array<{
    rule_code: string;
    rule_name: string;
    severity: "LOW" | "MEDIUM" | "HIGH";
    is_enabled: boolean;
    total_alerts: number;
    open_alerts: number;
    confirmed_alerts: number;
    dismissed_alerts: number;
  }>;
  flagged_accounts: Array<{
    account_number: string;
    full_name: string;
    currency_code: string;
    account_status: string;
    risk_score: string;
    total_alerts: number;
    open_alerts: number;
    latest_alert_at: string;
  }>;
  recent_detections: Array<{
    alert_id: number;
    rule_code: string;
    rule_name: string;
    severity: "LOW" | "MEDIUM" | "HIGH";
    account_number: string;
    customer_name: string;
    transaction_id: string;
    reference_code: string;
    transaction_status: "POSTED" | "REVERSED";
    alert_status: "OPEN" | "DISMISSED" | "CONFIRMED";
    detected_at: string;
  }>;
  daily_detections: Array<{
    day: string;
    total_alerts: number;
    velocity_alerts: number;
    layering_alerts: number;
  }>;
}

export interface AuditorDashboard {
  chain: {
    is_valid: boolean;
    total_records: number;
    broken_log_id: number | null;
    error_message: string;
    head_hash: string | null;
  };
  ledger_problems: Array<{
    entry_id: number;
    problem: string;
  }>;
  recent_events: AuditEvent[];
}

export type RuleConditionField =
  | "tx_amount"
  | "tx_count"
  | "total_amount"
  | "unique_recipients";

export type RuleConditionOperator = ">" | "<" | ">=" | "<=" | "=" | "!=";

export interface FraudRuleCondition {
  field: RuleConditionField;
  operator: RuleConditionOperator;
  value: string;
}

export interface FraudRuleConfig {
  rule_type: "CONFIGURABLE" | "BUILTIN";
  description?: string;
  logic?: "AND" | "OR";
  conditions?: FraudRuleCondition[];
  updated_by?: string;
}

export interface FraudRule {
  rule_id: number;
  rule_code: string;
  rule_name: string;
  min_count: number;
  min_amount: string;
  window_seconds: number;
  severity: "LOW" | "MEDIUM" | "HIGH";
  is_enabled: boolean;
  rule_config?: FraudRuleConfig | null;
  total_alerts: number;
  open_alerts: number;
  confirmed_alerts?: number;
  dismissed_alerts?: number;
}

export interface AuditVerificationResult {
  chain: {
    is_valid: boolean;
    total_records: number;
    broken_log_id: number | null;
    error_message: string;
    head_hash: string | null;
  };
  ledger_problems: Array<{
    entry_id: number;
    problem: string;
  }>;
}

export interface AuditEvent {
  log_id: number;
  entity_name: string;
  record_id: string;
  action_type: "INSERT" | "UPDATE" | "DELETE";
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  executed_by: string;
  recorded_at: string;
  previous_hash: string;
  current_hash: string;
}

export interface ReportsSummary {
  days: number;
  reconciliation: Array<{
    currency_code: string;
    account_count: number;
    customer_liabilities: string;
    vault_cash_assets: string;
    variance: string;
    balanced: boolean;
  }>;
  transaction_breakdown: Array<{
    transaction_type: string;
    status: string;
    currency_code: string;
    tx_count: number;
    total_amount: string;
  }>;
  top_accounts: Array<{
    account_number: string;
    full_name: string;
    currency_code: string;
    status: "ACTIVE" | "FROZEN" | "CLOSED";
    balance: string;
    single_transfer_limit: string;
    daily_transfer_limit: string;
  }>;
  alert_breakdown: Array<{
    rule_code: string;
    severity: "LOW" | "MEDIUM" | "HIGH";
    alert_status: "OPEN" | "DISMISSED" | "CONFIRMED";
    count: number;
  }>;
}
