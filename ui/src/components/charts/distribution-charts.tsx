"use client";

import React from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DashboardOverview } from "@/lib/types";
import { formatMoney } from "@/lib/format";

const COLORS = ["#4169FF", "#876BFF", "#45D4D9", "#F5A623"];

export function DistributionCharts({
  distributions,
  volumeByCurrency,
}: {
  distributions: DashboardOverview["distributions"];
  volumeByCurrency: DashboardOverview["kpis"]["volume_by_currency"];
}) {
  const statusData = distributions.by_status.map((s) => ({
    name: s.status,
    value: s.count,
  }));

  const typeData = distributions.by_type.map((t) => ({
    name: t.transaction_type,
    count: t.count,
  }));

  const entrySummary = distributions.by_entry_type.map((e) => ({
    label: `${e.currency_code} ${e.entry_type}`,
    currency_code: e.currency_code,
    total: e.total,
    count: e.count,
  }));

  return (
    <div className="grid gap-4 md:grid-cols-3">
      {/* Status Donut */}
      <div className="rounded-xl border border-[#1E2642] bg-[#151B32]/60 p-4">
        <div className="text-xs font-semibold text-[#F3F5FC]">Transaction Statuses</div>
        <p className="text-[11px] text-[#929BB5]">POSTED vs. REVERSED headers</p>
        {statusData.length === 0 ? (
          <div className="flex h-44 items-center justify-center text-xs text-[#647093]">
            No transactions
          </div>
        ) : (
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={statusData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={38}
                  outerRadius={60}
                  paddingAngle={3}
                  stroke="#101426"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {statusData.map((entry, idx) => (
                    <Cell
                      key={entry.name}
                      fill={entry.name === "POSTED" ? "#16C784" : COLORS[idx % COLORS.length]}
                    />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#151B32",
                    borderColor: "#2A355B",
                    borderRadius: 10,
                    fontSize: 12,
                    color: "#F3F5FC",
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-3 text-[11px] text-[#929BB5]">
          {statusData.map((s) => (
            <span key={s.name} className="tabular-nums">
              <strong className="text-[#F3F5FC]">{s.name}:</strong> {s.value}
            </span>
          ))}
        </div>
      </div>

      {/* Type Bar */}
      <div className="rounded-xl border border-[#1E2642] bg-[#151B32]/60 p-4">
        <div className="text-xs font-semibold text-[#F3F5FC]">Activity by Type</div>
        <p className="text-[11px] text-[#929BB5]">DEPOSIT · TRANSFER · REVERSAL</p>
        {typeData.length === 0 ? (
          <div className="flex h-44 items-center justify-center text-xs text-[#647093]">
            No activity
          </div>
        ) : (
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={typeData} margin={{ top: 12, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E2642" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 10, fill: "#7E88A6" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: "#7E88A6" }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#151B32",
                    borderColor: "#2A355B",
                    borderRadius: 10,
                    fontSize: 12,
                    color: "#F3F5FC",
                  }}
                />
                <Bar dataKey="count" radius={[6, 6, 0, 0]} fill="#4169FF" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Debit vs Credit & Currency Parity */}
      <div className="rounded-xl border border-[#1E2642] bg-[#151B32]/60 p-4">
        <div className="text-xs font-semibold text-[#F3F5FC]">Debit / Credit &amp; Currency</div>
        <p className="text-[11px] text-[#929BB5]">Per-currency double-entry parity</p>
        <div className="mt-3 space-y-2">
          {entrySummary.length === 0 ? (
            <div className="flex h-36 items-center justify-center text-xs text-[#647093]">
              No journal entries
            </div>
          ) : (
            entrySummary.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between rounded-xl border border-[#222B4A] bg-[#0D1120] px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-medium text-[#F3F5FC]">{row.label}</div>
                  <div className="text-[10px] text-[#7E88A6]">{row.count} lines</div>
                </div>
                <div className="font-mono text-xs font-semibold text-[#45D4D9] tabular-nums">
                  {formatMoney(row.total, row.currency_code)}
                </div>
              </div>
            ))
          )}
          {volumeByCurrency.length > 0 && (
            <div className="pt-1 text-[11px] text-[#929BB5]">
              Active currencies:{" "}
              <span className="font-medium text-[#F3F5FC]">
                {volumeByCurrency.map((v) => `${v.currency_code} (${v.tx_count} tx)`).join(" · ")}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
