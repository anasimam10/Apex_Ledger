"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, registerUnauthorizedHandler } from "@/lib/api";
import type { AuthUser, RoleName } from "@/lib/types";

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  hasRole: (role: RoleName) => boolean;
  hasAnyRole: (...roles: RoleName[]) => boolean;
  primaryRole: RoleName | null;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const ROLE_PRIORITY: RoleName[] = [
  "ADMIN",
  "COMPLIANCE_OFFICER",
  "AUDITOR",
  "TELLER",
  "CUSTOMER",
];

function AuthProviderInner({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();

  const {
    data: user,
    isLoading,
    isError,
  } = useQuery<AuthUser>({
    queryKey: ["auth", "me"],
    queryFn: api.me,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const handleUnauthorized = useCallback(() => {
    queryClient.removeQueries({ queryKey: ["auth", "me"] });
    queryClient.clear();
    if (pathname !== "/login" && pathname !== "/register") {
      router.replace("/login");
    }
  }, [pathname, queryClient, router]);

  useEffect(() => {
    registerUnauthorizedHandler(handleUnauthorized);
    return () => registerUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  useEffect(() => {
    if (!isLoading && (isError || !user) && pathname !== "/login" && pathname !== "/register") {
      queryClient.clear();
      router.replace("/login");
    }
  }, [isError, isLoading, pathname, queryClient, router, user]);

  const login = useCallback(
    async (email: string, password: string) => {
      queryClient.clear();
      const authenticated = await api.login(email, password);
      queryClient.setQueryData(["auth", "me"], authenticated);
      router.replace("/");
      return authenticated;
    },
    [queryClient, router]
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      queryClient.clear();
      queryClient.removeQueries();
      router.replace("/login");
    }
  }, [queryClient, router]);

  const resolvedUser = isError ? null : user ?? null;

  const hasRole = useCallback(
    (role: RoleName) => Boolean(resolvedUser?.roles.includes(role)),
    [resolvedUser]
  );

  const hasAnyRole = useCallback(
    (...roles: RoleName[]) => Boolean(resolvedUser && roles.some((r) => resolvedUser.roles.includes(r))),
    [resolvedUser]
  );

  const primaryRole =
    ROLE_PRIORITY.find((r) => resolvedUser?.roles.includes(r)) ??
    resolvedUser?.roles[0] ??
    null;

  return (
    <AuthContext.Provider
      value={{
        user: resolvedUser,
        isLoading,
        login,
        logout,
        hasRole,
        hasAnyRole,
        primaryRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            staleTime: 15_000,
            refetchOnWindowFocus: false,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProviderInner>{children}</AuthProviderInner>
    </QueryClientProvider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
