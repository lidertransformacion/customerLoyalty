import type { StoreId } from "./rules";

/**
 * «Próximas pruebas de menú» («Crea con nosotros»): the tastings the house opens to members.
 * Written by the house; the app shows the ones still to come. Empty: the page says none is
 * scheduled. Dates are ISO-8601 with their offset (Bogotá is -05:00).
 */
export type Tasting = {
  id: string;
  storeId: StoreId;
  /** When it starts. */
  at: string;
  /** «Tres cafés de Huila», «El nuevo brunch». */
  title: string;
  /** One line: what is tasted and for whom. */
  note: string;
};

export const TASTINGS: readonly Tasting[] = [];

/** The tastings still to come, soonest first. */
export function upcomingTastings(now: Date, list: readonly Tasting[] = TASTINGS): Tasting[] {
  return list.filter((tasting) => Date.parse(tasting.at) > now.getTime()).sort((a, b) => a.at.localeCompare(b.at));
}
