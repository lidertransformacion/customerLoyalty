import type { FidelityStat } from "@/src/contract/api";

import { useStaffCopy } from "../../staff/i18n/es";
import { Glass } from "../../ui/glass";
import { readRatio, xOfY } from "../core/numbers";
import { dayLabel } from "../core/range";
import { Proportion } from "./kit";

/**
 * The headline "Tasa de fidelidad" (design D 1.3, D2): the percentage with its formula, dates,
 * numerator and denominator; while there is not enough history, the all-time count of members
 * who came back on another day, and when the rate will appear.
 */
export function FidelityHeadline({ fidelity, year, testId }: { fidelity: FidelityStat; year: number; testId: string }) {
  const copy = useStaffCopy().admin;
  const f = copy.summary.fidelity;
  const reading = readRatio(fidelity.ratio, copy.of);
  const ever = xOfY(fidelity.returnedEver.numerator, fidelity.returnedEver.denominator, copy.of);
  return (
    <Glass flat className="adm-headline adm-full" data-testid={testId}>
      <div>
        <div className="kicker">{f.label}</div>
        <div className="adm-headline-value" data-testid={`${testId}-value`}>
          {reading.kind === "value" ? reading.big : ever}
        </div>
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        {reading.kind === "value" ? (
          <>
            <Proportion value={reading.value} label={`${f.label}: ${reading.big}`} />
            <div className="adm-headline-text">
              {f.explain(dayLabel(fidelity.entryFrom, copy.months, year), dayLabel(fidelity.entryTo, copy.months, year), fidelity.returnDays, reading.detail)}
            </div>
          </>
        ) : (
          <>
            <div className="adm-insufficient">{copy.state.insufficient}</div>
            <div className="adm-headline-text">{f.returnedEver(ever)}</div>
            <div className="adm-note">{f.appearsWhen}</div>
          </>
        )}
      </div>
    </Glass>
  );
}
