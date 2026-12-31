"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, Users } from "lucide-react";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuth } from "@/components/layout/auth-context";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AccessDeniedCard, ErrorState, Skeleton } from "@/components/ui/feedback";

export default function UsersPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [search, setSearch] = useState("");

  const { data: users, isLoading, error, refetch } = useQuery({
    queryKey: ["users"],
    queryFn: api.users,
    enabled: isAdmin,
  });

  if (!isAdmin) {
    return <AccessDeniedCard requiredRoles="ADMIN" />;
  }

  const filtered = (users || []).filter((u) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      u.email.toLowerCase().includes(q) ||
      (u.full_name || "").toLowerCase().includes(q) ||
      u.roles.some((r) => r.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[#F3F5FC]">
            <Users className="h-5 w-5 text-[#4169FF]" />
            User &amp; Role Directory
          </h1>
          <p className="text-xs text-[#929BB5]">
            PostgreSQL seeded &amp; active identities (password hashes are column-restricted via SQL GRANTs).
          </p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-5">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#647093]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter users by email, name, or role..."
              className="pl-8"
            />
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <Skeleton className="h-64" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load user directory"} onRetry={() => refetch()} />
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2642] bg-[#151B32]/80 text-[11px] font-medium text-[#929BB5]">
                  <tr>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Full Name</th>
                    <th className="px-4 py-3">Assigned Roles</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A213A]">
                  {filtered.map((u) => (
                    <tr key={u.user_id} className="hover:bg-[#151B32]/60">
                      <td className="px-4 py-3 font-mono font-medium text-[#7DA0FF]">{u.email}</td>
                      <td className="px-4 py-3 text-[#F3F5FC]">{u.full_name || "Staff / System User"}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {u.roles.map((r) => (
                            <Badge key={r} variant="violet">{r}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={u.is_active ? "green" : "red"}>
                          {u.is_active ? "ACTIVE" : "INACTIVE"}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right text-[#929BB5]">{formatDateTime(u.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
