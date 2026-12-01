import { useCallback } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { useConfig } from "../../state/config";

/** The name of a store by its slug: "Zona G". Null is "Sin sede"; an unknown slug says so. */
export function useStoreName(): (id: string | null | undefined) => string {
  const { stores } = useConfig();
  const copy = useStaffCopy().admin.state;
  return useCallback(
    (id) => {
      if (!id) return copy.noStore;
      return stores.find((s) => s.id === id)?.name ?? copy.unknownStore(id);
    },
    [stores, copy],
  );
}
