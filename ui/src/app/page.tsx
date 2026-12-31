"use client";

import React from "react";
import { useAuth } from "@/components/layout/auth-context";
import { CustomerDashboardView } from "@/components/dashboards/customer-dashboard";
import { TellerDashboardView } from "@/components/dashboards/teller-dashboard";
import { AdminDashboardView } from "@/components/dashboards/admin-dashboard";
import { ComplianceDashboardView } from "@/components/dashboards/compliance-dashboard";
import { AuditorDashboardView } from "@/components/dashboards/auditor-dashboard";
import { AccessDeniedCard } from "@/components/ui/feedback";

export default function DashboardHomePage() {
  const { primaryRole } = useAuth();

  if (primaryRole === "ADMIN") return <AdminDashboardView />;
  if (primaryRole === "COMPLIANCE_OFFICER") return <ComplianceDashboardView />;
  if (primaryRole === "AUDITOR") return <AuditorDashboardView />;
  if (primaryRole === "TELLER") return <TellerDashboardView />;
  if (primaryRole === "CUSTOMER") return <CustomerDashboardView />;

  return <AccessDeniedCard requiredRoles="CUSTOMER, TELLER, ADMIN, COMPLIANCE_OFFICER, or AUDITOR" />;
}
