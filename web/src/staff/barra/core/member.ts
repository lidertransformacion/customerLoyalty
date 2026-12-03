import type { CounterMemberView, RewardView } from "@/src/contract/api";
import { MEMBER_DAILY_REDEMPTIONS, REWARDS, isOncePerMember, requiredLevelForReward, type RewardId } from "@/src/data/rules";

/**
 * What the member card offers: each reward as a large button, enabled, or disabled with the
 * reason a cashier can act on. Pure.
 */
export type RewardBlockReason =
  | { kind: "suspended" }
  | { kind: "daily" }
  | { kind: "insufficient"; missing: number }
  | { kind: "verification"; level: number }
  | { kind: "frozen" }
  | { kind: "hold" }
  | { kind: "off" };

export type RewardChoice = { id: RewardId; cost: number; requiredLevel: number; block: RewardBlockReason | null };

/** A server before schema 0002 sends no `rewards`: the same answer, worked out from the rules. */
function rewardsOf(member: CounterMemberView): RewardView[] {
  if (member.rewards) return member.rewards;
  // the welcome (schema 12) only when the server says the member still has it
  return REWARDS.filter((reward) => !isOncePerMember(reward) || member.welcomeAvailable === true).map((reward) => {
    const requiredLevel = requiredLevelForReward(reward);
    const blockedBy =
      member.verificationLevel < requiredLevel
        ? ("verification_required" as const)
        : member.redemptionsFrozenUntil
          ? ("redemptions_frozen" as const)
          : member.activeRedemption
            ? ("hold_active" as const)
            : member.cerezas < reward.points
              ? ("insufficient" as const)
              : null;
    return { id: reward.id, cost: reward.points, requiredLevel, available: blockedBy === null, blockedBy };
  });
}

/**
 * One reason per reward, the one the cashier can do something with first (review N7): a paused
 * account, then the first-redemption cedula (the lead can mark it now), the freeze, the reward
 * already waiting, the switch, the day's cap, the cerezas missing; and only last a verification
 * the counter cannot give (level 2), so the Bolsa PAZ says "Le faltan 740" rather than only
 * "Todavía no se puede canjear".
 */
export function rewardChoices(member: CounterMemberView): RewardChoice[] {
  const reachedCap = (member.redeemedToday ?? 0) >= MEMBER_DAILY_REDEMPTIONS;
  return rewardsOf(member).map((reward) => {
    const base = { id: reward.id, cost: reward.cost, requiredLevel: reward.requiredLevel };
    if (member.status === "suspended") return { ...base, block: { kind: "suspended" } };
    switch (reward.blockedBy) {
      case "verification_required":
        if (reward.requiredLevel >= 2 && member.verificationLevel < reward.requiredLevel) {
          if (reachedCap) return { ...base, block: { kind: "daily" } };
          if (member.cerezas < reward.cost) return { ...base, block: { kind: "insufficient", missing: reward.cost - member.cerezas } };
        }
        return { ...base, block: { kind: "verification", level: reward.requiredLevel } };
      case "redemptions_frozen":
        return { ...base, block: { kind: "frozen" } };
      case "hold_active":
        return { ...base, block: { kind: "hold" } };
      case "feature_off":
        return { ...base, block: { kind: "off" } };
      default:
        break;
    }
    if (reachedCap) return { ...base, block: { kind: "daily" } };
    if (reward.blockedBy === "insufficient" || member.cerezas < reward.cost) {
      return { ...base, block: { kind: "insufficient", missing: Math.max(0, reward.cost - member.cerezas) } };
    }
    return { ...base, block: reward.available ? null : { kind: "off" } };
  });
}

/** Whether anything on the card can be redeemed right now (else the card leads with "Registrar compra"). */
export function canRedeemSomething(member: CounterMemberView): boolean {
  return rewardChoices(member).some((choice) => choice.block === null);
}

/** "Laura G.": first name and the surname's initial. */
export function displayName(member: { firstName: string; lastInitial: string }): string {
  const first = member.firstName.trim();
  const initial = member.lastInitial.trim().replace(/\.$/, "");
  return initial ? `${first} ${initial}.` : first;
}

/** The first word of the first name: "Pídele a Laura…". */
export function firstNameOf(member: { firstName: string }): string {
  return member.firstName.trim().split(/\s+/)[0] ?? member.firstName;
}

/**
 * The clock time of an instant at the store, the way a Colombian till reads it: `3:42 p. m.`.
 * Times are never shown as a countdown. Its spaces do not break (review N5), so "p. m." never
 * starts a line on its own.
 */
export function clockTime(iso: string, timeZone = "America/Bogota"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-CO", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(date).replace(/\s/g, "\u00a0");
}
