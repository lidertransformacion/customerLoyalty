import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";

import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { AuditScreen } from "./audit";
import { CampaignsScreen } from "./campaigns";
import { FlagsScreen } from "./flags";
import { InvitesScreen } from "./invites";
import { PoliciesScreen } from "./policies";
import { RewardsScreen } from "./rewards";
import { StoresScreen } from "./stores";
import { TeamScreen } from "./team";
import { TiersScreen } from "./tiers";
import { useManageCopy } from "./ui";
import "./manage.css";

/**
 * Gestión: mounted by `../entry.tsx` at `/admin/gestion/*`, inside the panel's frame.
 * Eight screens in the order of design D 5.4; the first five are what the pilot needs to open.
 * Each is a list plus one form in a sheet, against admin routes that already exist.
 */

const BASE = "/admin/gestion";

const SECTIONS = [
  { id: "team", path: "" },
  { id: "invites", path: "invitaciones" },
  { id: "flags", path: "interruptores" },
  { id: "stores", path: "sedes" },
  { id: "policies", path: "politicas" },
  { id: "rewards", path: "premios" },
  { id: "tiers", path: "tarjetas" },
  { id: "audit", path: "auditoria" },
  { id: "campaigns", path: "campanas" },
] as const;

function hrefOf(path: string): string {
  return path ? `${BASE}/${path}` : BASE;
}

function ManageNav() {
  const copy = useManageCopy();
  const location = useLocation();
  const navigate = useNavigate();
  const here = location.pathname.replace(/\/+$/, "");
  return (
    <Glass flat pill className="manage-nav" role="navigation" aria-label={copy.title}>
      {SECTIONS.map((section) => {
        const href = hrefOf(section.path);
        const current = section.path ? here === href || here.startsWith(`${href}/`) : here === BASE;
        return (
          <Press
            key={section.id}
            type="button"
            quiet
            className="manage-nav-item"
            aria-current={current ? "page" : undefined}
            onClick={() => {
              if (!current) navigate(href);
            }}
            data-testid={`manage-nav-${section.id}`}
          >
            {copy.nav[section.id]}
          </Press>
        );
      })}
    </Glass>
  );
}

export default function Manage() {
  return (
    <div className="manage" data-testid="manage">
      <ManageNav />
      <Routes>
        <Route index element={<TeamScreen />} />
        <Route path="invitaciones" element={<InvitesScreen />} />
        <Route path="interruptores" element={<FlagsScreen />} />
        <Route path="sedes" element={<StoresScreen />} />
        <Route path="politicas" element={<PoliciesScreen />} />
        <Route path="premios" element={<RewardsScreen />} />
        <Route path="tarjetas" element={<TiersScreen />} />
        <Route path="auditoria" element={<AuditScreen />} />
        <Route path="campanas" element={<CampaignsScreen />} />
        <Route path="*" element={<Navigate to={BASE} replace />} />
      </Routes>
    </div>
  );
}
