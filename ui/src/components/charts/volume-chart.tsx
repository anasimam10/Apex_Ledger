"use client";

import React, { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DashboardOverview } from "@/lib/types";
import { formatMoney, formatShortDate } from "@/lib/format";
import { toChartPlotValue } from "@/lib/money";

export interface SeriesConfig {
  key: string;
  label: string;
  color: string;
}

export function VolumeChart({ data }: { data: DashboardOverview["daily_activity"] }) {
  const currencies = useMemo(
    () => Array.from(new Set(data.map((d) => d.currency_code))),
    [data]
  );
  const [selectedCcy, setSelectedCcy] = useState<string>(currencies[0] || "PKR");
  const activeCcy = currencies.includes(selectedCcy) ? selectedCcy : currencies[0] || "PKR";

  const chartData = useMemo(
    () =>
      data
        .filter((d) => d.currency_code === activeCcy)
        .map((d) => ({
          day: d.day,
          label: formatShortDate(d.day),
          volumeRaw: d.volume,
          depositRaw: d.deposit_volume,
          transferRaw: d.transfer_volume,
          volume: toChartPlotValue(d.volume),
          deposit_volume: toChartPlotValue(d.deposit_volume),
          transfer_volume: toChartPlotValue(d.transfer_volume),
        })),
    [data, activeCcy]
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#929BB5]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#4169FF]" />
            Total Volume
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#16C784]" />
            Deposits
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#876BFF]" />
            Transfers
          </span>
        </div>
        {currencies.length > 1 && (
          <div className="inline-flex rounded-xl border border-[#222B4A] bg-[#0B0F1F] p-0.5">
            {currencies.map((ccy) => (
              <button
                key={ccy}
                type="button"
                onClick={() => setSelectedCcy(ccy)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  activeCcy === ccy
                    ? "bg-[#4169FF] text-white"
                    : "text-[#929BB5] hover:text-[#F3F5FC]"
                }`}
              >
                {ccy}
              </button>
            ))}
          </div>
        )}
      </div>

      {chartData.length === 0 ? (
        <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-[#232D4E] text-xs text-[#647093]">
          No journal activity in the selected date window.
        </div>
      ) : (
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="apexVolBlue" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#4169FF" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#4169FF" stopOpacity={0.01} />
                </linearGradient>
                <linearGradient id="apexDepGreen" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#16C784" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#16C784" stopOpacity={0.01} />
                </linearGradient>
                <linearGradient id="apexTransferViolet" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#876BFF" stopOpacity={0.22} />
                  <stop offset="95%" stopColor="#876BFF" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E2642" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: "#7E88A6" }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fontSize: 11, fill: "#7E88A6" }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v: number) =>
                  v >= 1_000_000
                    ? `${(v / 1_000_000).toFixed(1)}M`
                    : v >= 1_000
                    ? `${(v / 1_000).toFixed(0)}k`
                    : String(v)
                }
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#151B32",
                  borderRadius: 12,
                  border: "1px solid #2A355B",
                  fontSize: 12,
                  color: "#F3F5FC",
                  boxShadow: "0 12px 28px rgba(0,0,0,0.5)",
                }}
                formatter={(_value: number, name: string, item) => {
                  const payload = item?.payload as {
                    volumeRaw?: string;
                    depositRaw?: string;
                    transferRaw?: string;
                  };
                  const exact =
                    name === "volume"
                      ? payload?.volumeRaw
                      : name === "deposit_volume"
                      ? payload?.depositRaw
                      : payload?.transferRaw;
                  return [
                    formatMoney(exact, activeCcy),
                    name === "volume"
                      ? "Total Volume"
                      : name === "deposit_volume"
                      ? "Deposits"
                      : "Transfers",
                  ];
                }}
              />
              <Area
                type="monotone"
                dataKey="volume"
                stroke="#4169FF"
                strokeWidth={2.2}
                fill="url(#apexVolBlue)"
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="deposit_volume"
                stroke="#16C784"
                strokeWidth={1.75}
                fill="url(#apexDepGreen)"
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="transfer_volume"
                stroke="#876BFF"
                strokeWidth={1.75}
                fill="url(#apexTransferViolet)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
