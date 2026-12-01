import type { TierPerkIcon } from "@/src/data/rules";

/**
 * The pictogram of a card's perk (schema 7): coffee, coworking, meeting room, surprise (a secret),
 * gift, event. A locked secret shows a padlock. Styled by `.tier-perk-icon` (screens/tier.css) and
 * the panel's `manage.css`.
 */

const ICON_PATHS: Record<TierPerkIcon, string[]> = {
  coffee: ["M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5V9Z", "M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16", "M8.5 3.5c-.6.9.6 1.6 0 2.5M12 3.5c-.6.9.6 1.6 0 2.5"],
  coworking: ["M5 6.5h14v9H5z", "M3 18.5h18", "M10 15.5v3M14 15.5v3"],
  meeting: ["M4.5 13h15", "M7 13v6M17 13v6", "M8.5 9.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6ZM15.5 9.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z", "M6 13a2.5 2.5 0 0 1 5 0M13 13a2.5 2.5 0 0 1 5 0"],
  surprise: ["M11 4l1.6 4.6 4.6 1.6-4.6 1.6L11 16.4l-1.6-4.6L4.8 10.2l4.6-1.6Z", "M17.5 14.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7Z"],
  gift: ["M4.5 10h15v9.5h-15z", "M3.5 7h17v3h-17z", "M12 7v12.5", "M12 7c-1.5-3-5-3-4.5-.5.3 1.2 2.5.5 4.5.5Zm0 0c1.5-3 5-3 4.5-.5-.3 1.2-2.5.5-4.5.5Z"],
  event: ["M8 3.5h8l-1 6a3 3 0 0 1-6 0l-1-6Z", "M12 12.5v6", "M8.5 19.5h7"],
};

const LOCK = ["M6.5 11h11v8.5h-11z", "M9 11V8.5a3 3 0 0 1 6 0V11"];

export function PerkIcon({ icon, locked = false }: { icon: TierPerkIcon; locked?: boolean }) {
  return (
    <span className="tier-perk-icon" data-icon={icon} data-locked={locked ? "1" : "0"} aria-hidden="true">
      <svg viewBox="0 0 24 24">
        {(locked ? LOCK : ICON_PATHS[icon]).map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}
