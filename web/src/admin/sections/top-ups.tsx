import { useStaffCopy } from "../../staff/i18n/es";
import { Glass } from "../../ui/glass";

/**
 * Recargas (`/admin/recargas`): under construction (design D12). No endpoint, no number, no zero.
 */
export function TopUpsSection() {
  const t = useStaffCopy().admin.topUps;
  return (
    <div className="adm-page" data-testid="admin-top-ups">
      <Glass flat className="adm-construction" data-testid="admin-top-ups-card">
        <div className="kicker">{t.kicker}</div>
        <h2 className="serif">{t.title}</h2>
        <p>{t.body}</p>
      </Glass>
    </div>
  );
}
