import { useState } from "react";

import type { FlagRow } from "@/src/contract/api";
import type { FlagKey } from "@/src/contract/flags";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { useConfig } from "../../state/config";
import { Glass } from "../../ui/glass";
import { groupFlags, needsConfirmation } from "./core/flags";
import { ConfirmSheet, LoadView, ManageHeader, Toggle, useFormatDayTime, useLoad, useManageCopy } from "./ui";

/**
 * Interruptores: each switch with its Spanish name and one line of what it does. Maintenance,
 * sign-ups, redemptions, the counter's redemption and the profile details ask in a sheet first.
 */

type Pending = { row: FlagRow; enabled: boolean };

export function FlagsScreen() {
  const copy = useManageCopy();
  const t = copy.flags;
  const { api } = useStaff();
  const { refresh } = useConfig();
  const notify = useStaffNotice();
  const formatDayTime = useFormatDayTime();
  const flags = useLoad((signal) => api.call("admin.listFlags", { signal }));
  const [busyKey, setBusyKey] = useState<FlagKey | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const nameOf = (key: FlagKey) => t.names[key] ?? key;

  const apply = async (row: FlagRow, enabled: boolean) => {
    setBusyKey(row.key);
    setConfirmError(null);
    const result = await api.call("admin.setFlag", { params: { key: row.key }, body: { enabled } });
    setBusyKey(null);
    if (!result.ok) {
      haptics.warn();
      if (pending) setConfirmError(staffErrorText(result.error));
      else notify(staffErrorText(result.error));
      return;
    }
    const updated = result.data.flag;
    flags.set((data) => ({ items: data.items.map((item) => (item.key === updated.key ? updated : item)) }));
    setPending(null);
    notify(t.done(nameOf(updated.key), updated.enabled));
    // the frame's maintenance notice and every flag the panel reads come from /config
    refresh();
  };

  const confirmText = pending ? t.confirm[pending.row.key as keyof typeof t.confirm]?.[pending.enabled ? "on" : "off"] : undefined;
  // switching maintenance on, or anything else off, is the change that stops people
  const danger = pending ? (pending.row.key === "maintenance" ? pending.enabled : !pending.enabled) : false;

  return (
    <section className="manage" data-testid="manage-flags">
      <ManageHeader title={t.title} lead={t.lead} />

      <LoadView load={flags.load} onRetry={flags.reload} testId="flags">
        {(data) => (
          <div className="manage-list single manage-narrow" data-testid="flags-list">
            {groupFlags(data.items).map((group) => (
              <div key={group.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="manage-group-title">{t.groups[group.id]}</div>
                <Glass flat className="manage-card manage-flag">
                  {group.rows.map((row, index) => (
                    <div key={row.key} style={index > 0 ? { borderTop: "1px solid var(--line-soft)" } : undefined}>
                      <Toggle
                        label={nameOf(row.key)}
                        hint={t.lines[row.key] ?? t.unknown}
                        checked={row.enabled}
                        busy={busyKey === row.key}
                        onChange={(enabled) => {
                          if (needsConfirmation(row.key)) {
                            setConfirmError(null);
                            setPending({ row, enabled });
                          } else {
                            void apply(row, enabled);
                          }
                        }}
                        testId={`flag-${row.key}`}
                      />
                      <div className="manage-flag-meta" data-testid={`flag-${row.key}-meta`}>
                        {row.enabled ? copy.common.on : copy.common.off} · {copy.common.changed(formatDayTime(row.updatedAt), row.updatedBy?.name ?? null)}
                      </div>
                    </div>
                  ))}
                </Glass>
              </div>
            ))}
          </div>
        )}
      </LoadView>

      <ConfirmSheet
        open={pending !== null}
        onClose={() => setPending(null)}
        kicker={pending ? nameOf(pending.row.key) : undefined}
        title={confirmText?.title ?? ""}
        body={confirmText?.body ?? ""}
        confirmLabel={confirmText?.confirm ?? ""}
        onConfirm={() => pending && void apply(pending.row, pending.enabled)}
        busy={busyKey !== null}
        error={confirmError}
        danger={danger}
        testId="flags-confirm"
      />
    </section>
  );
}
