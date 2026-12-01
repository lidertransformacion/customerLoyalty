import "./admin.css";

import { Navigate, Route, Routes } from "react-router";

import { useStaffCopy } from "../staff/i18n/es";
import { AlertsCountProvider, useAlertsCount } from "./ui/alerts-count";
import { AdminShell, type AdminNavItem } from "./ui/shell";
import Manage from "./manage";
import { DemographicsSection } from "./sections/demographics";
import { InsightsSection } from "./sections/insights";
import { LoyaltySection } from "./sections/loyalty";
import { MemberProfile } from "./sections/member-profile";
import { MembersSection } from "./sections/members";
import { OperationsSection } from "./sections/operations";
import { PointsSection } from "./sections/points";
import { StoresSection } from "./sections/stores";
import { SummarySection } from "./sections/summary";
import { TopUpsSection } from "./sections/top-ups";

/**
 * The panel at `/admin/*`, behind the staff gate (always a signed-in admin here).
 * Nine sections in the order of design D 5.1, and Insights (schema 6); Gestión (`/admin/gestion/*`) belongs to track d2.
 * The frame is the panel's own (`ui/shell.tsx`): a side panel with the sections, the content beside it.
 */
export default function AdminEntry() {
  return (
    <AlertsCountProvider>
      <AdminPanel />
    </AlertsCountProvider>
  );
}

function AdminPanel() {
  const copy = useStaffCopy().admin;
  // schema 6: open «¿Cómo estuvo?» alerts, on Operación and Insights
  const alerts = useAlertsCount().open;
  const nav: AdminNavItem[] = [
    { id: "summary", label: copy.nav.summary, to: "/admin", end: true, icon: "summary" },
    { id: "members", label: copy.nav.members, to: "/admin/clientes", icon: "members" },
    { id: "loyalty", label: copy.nav.loyalty, to: "/admin/fidelidad", icon: "loyalty" },
    { id: "points", label: copy.nav.points, to: "/admin/cerezas", icon: "points" },
    { id: "stores", label: copy.nav.stores, to: "/admin/sedes", icon: "stores" },
    { id: "demographics", label: copy.nav.demographics, to: "/admin/demografia", icon: "demographics" },
    { id: "top-ups", label: copy.nav.topUps, to: "/admin/recargas", icon: "topUps" },
    { id: "operations", label: copy.nav.operations, to: "/admin/operacion", icon: "operations", badge: alerts },
    { id: "insights", label: copy.nav.insights, to: "/admin/insights", icon: "insights", badge: alerts },
    { id: "manage", label: copy.nav.manage, to: "/admin/gestion", icon: "manage" },
  ];
  return (
    <AdminShell nav={nav}>
      <Routes>
        <Route index element={<SummarySection />} />
        <Route path="clientes" element={<MembersSection />} />
        <Route path="clientes/:id" element={<MemberProfile />} />
        <Route path="fidelidad" element={<LoyaltySection />} />
        <Route path="cerezas" element={<PointsSection />} />
        <Route path="sedes" element={<StoresSection />} />
        <Route path="demografia" element={<DemographicsSection />} />
        <Route path="recargas" element={<TopUpsSection />} />
        <Route path="operacion" element={<OperationsSection />} />
        <Route path="insights" element={<InsightsSection />} />
        <Route path="gestion/*" element={<Manage />} />
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Routes>
    </AdminShell>
  );
}
