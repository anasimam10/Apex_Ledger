import { formatMinorUnits, parseMinorUnits } from "./money";

export function formatMoney(
  amount: string | null | undefined,
  currency: string = "PKR"
): string {
  if (amount === null || amount === undefined || amount === "") {
    return `${currency} 0.00`;
  }
  return formatMinorUnits(parseMinorUnits(amount), currency);
}

export function formatNumber(val: number | string | null | undefined): string {
  if (val === null || val === undefined) return "0";
  const str = String(val).trim();
  if (/^-?\d+$/.test(str)) {
    return str.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const num = Number(str);
  return Number.isNaN(num) ? "0" : new Intl.NumberFormat("en-US").format(num);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(d);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "2-digit",
  }).format(d);
}

export function truncateId(id: string | null | undefined, head = 8, tail = 4): string {
  if (!id) return "—";
  if (id.length <= head + tail + 3) return id;
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

export function downloadCsv(filename: string, rows: Record<string, unknown>[]): void {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const escape = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = [headers.join(","), ...rows.map((r) => headers.map((h) => escape(r[h])).join(","))].join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
