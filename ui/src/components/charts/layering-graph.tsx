"use client";

import React from "react";
import { ArrowRight } from "lucide-react";
import { formatDateTime, formatMoney, truncateId } from "@/lib/format";

export interface HopEdgeDetail {
  transaction_id?: string;
  amount?: string;
  currency_code?: string;
  created_at?: string;
  status?: string;
}

export function LayeringGraph({
  accountPath,
  transactionIds,
  hops,
  minAmount,
  currencyCode = "PKR",
  hopEdges,
}: {
  accountPath: string[];
  transactionIds: string[];
  hops: number;
  minAmount?: number | string;
  currencyCode?: string;
  hopEdges?: HopEdgeDetail[];
}) {
  if (!accountPath || accountPath.length === 0) return null;

  return (
    <div className="rounded-2xl border border-[#242F52] bg-[#0B0F1F]/90 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[#45D4D9]" />
          <span className="text-xs font-semibold text-[#F3F5FC]">
            Connected Layering Transfer Graph ({hops} hops)
          </span>
        </div>
        {minAmount !== undefined && (
          <span className="font-mono text-[11px] text-[#929BB5]">
            Rule threshold: ≥ {formatMoney(String(minAmount), currencyCode)} / hop
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-stretch gap-2 overflow-x-auto pb-1">
        {accountPath.map((acct, idx) => {
          const isOrigin = idx === 0;
          const isTip = idx === accountPath.length - 1;
          const txId = transactionIds[idx];
          const edge = hopEdges?.[idx];
          return (
            <React.Fragment key={`${acct}-${idx}`}>
              <div
                className={`flex min-w-[132px] flex-col justify-center rounded-xl border px-3.5 py-2.5 text-center shadow-sm ${
                  isOrigin
                    ? "border-[#F5A623]/45 bg-[#F5A623]/10"
                    : isTip
                    ? "border-[#4169FF]/50 bg-[#4169FF]/15"
                    : "border-[#876BFF]/35 bg-[#151B32]"
                }`}
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#929BB5]">
                  {isOrigin ? "Origin Node" : isTip ? "Terminal Hop" : `Hop ${idx}`}
                </span>
                <span className="mt-1 font-mono text-xs font-semibold text-[#F3F5FC]">
                  {acct}
                </span>
              </div>

              {idx < accountPath.length - 1 && (
                <div className="flex min-w-[90px] flex-col items-center justify-center rounded-xl border border-[#1E2642] bg-[#101426] px-2.5 py-1.5 text-center">
                  <div className="flex items-center gap-1 text-[#45D4D9]">
                    <span className="text-[10px] font-medium">Hop {idx + 1}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </div>
                  {edge?.amount && (
                    <span className="mt-0.5 font-mono text-[10px] font-semibold text-[#F3F5FC]">
                      {formatMoney(edge.amount, edge.currency_code || currencyCode)}
                    </span>
                  )}
                  {txId && (
                    <span className="font-mono text-[9px] text-[#7E88A6]" title={txId}>
                      {truncateId(txId, 6, 4)}
                    </span>
                  )}
                  {edge?.created_at && (
                    <span className="text-[9px] text-[#647093]">
                      {formatDateTime(edge.created_at)}
                    </span>
                  )}
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}
