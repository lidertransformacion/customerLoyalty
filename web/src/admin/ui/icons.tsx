/** Quiet line icons for the side panel of the admin: 20 px, one stroke, the colour of the text. */
export type NavIconName =
  | "summary"
  | "members"
  | "loyalty"
  | "points"
  | "stores"
  | "demographics"
  | "topUps"
  | "operations"
  | "insights"
  | "manage"
  | "panel"
  | "menu"
  | "close"
  | "out";

const PATHS: Record<NavIconName, string[]> = {
  // four tiles
  summary: ["M4 4h5v6H4z", "M11 4h5v3h-5z", "M11 9h5v7h-5z", "M4 12h5v4H4z"],
  // two people
  members: ["M7.5 9.5a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5z", "M2.5 16.5c.6-2.6 2.6-4.2 5-4.2s4.4 1.6 5 4.2", "M13 4.3a2.6 2.6 0 0 1 0 5", "M14.6 12.6c1.4.5 2.4 1.9 2.9 3.9"],
  // a loop: they come back
  loyalty: ["M15.5 8A6 6 0 0 0 4.6 6.2", "M4.5 3.5v3h3", "M4.5 12a6 6 0 0 0 10.9 1.8", "M15.5 16.5v-3h-3"],
  // a cherry
  points: ["M7 16.5a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4z", "M13.5 15a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "M7 11.1C7.5 7.5 9.5 5 12.5 3.5", "M13.5 10c-.3-2.6-.6-4.7-1-6.5", "M12.5 3.5c1.6-.3 3 .2 4 1.3-1.6.5-3 .3-4-1.3z"],
  // a shop front
  stores: ["M3.5 8 5 3.5h10L16.5 8", "M3.5 8c0 1.2 1 2 2.2 2s2.1-.8 2.1-2c0 1.2 1 2 2.2 2s2.2-.8 2.2-2c0 1.2.9 2 2.1 2s2.2-.8 2.2-2", "M4.5 10v6.5h11V10", "M8.5 16.5v-4h3v4"],
  // a pie
  demographics: ["M10 3.5a6.5 6.5 0 1 0 6.5 6.5H10z", "M12.5 2.8v4.7h4.7a4.8 4.8 0 0 0-4.7-4.7z"],
  // a wallet
  topUps: ["M3.5 6.5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z", "M3.5 6.5 13 3.5v3", "M13 11.5h3.5"],
  // a pulse
  operations: ["M2.5 10.5h3.2l2-5 3.3 9 2-4h4.5"],
  // a speech bubble with a spark
  insights: ["M3.5 5a1.5 1.5 0 0 1 1.5-1.5h10A1.5 1.5 0 0 1 16.5 5v6.5A1.5 1.5 0 0 1 15 13H8l-3.5 3v-3H5a1.5 1.5 0 0 1-1.5-1.5z", "M10 5.8v4.4", "M7.8 8h4.4"],
  // sliders
  manage: ["M4 5.5h7", "M14 5.5h2", "M12.5 7.2a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4z", "M4 14.5h2", "M9 14.5h7", "M7.5 16.2a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4z", "M4 10h10"],
  // a panel with its side bar
  panel: ["M3.5 4.5h13a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z", "M8 4.5v11"],
  menu: ["M3.5 6h13", "M3.5 10h13", "M3.5 14h9"],
  close: ["M5 5l10 10", "M15 5 5 15"],
  // a door with an arrow out
  out: ["M8 3.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1H8", "M11.5 6.5 15 10l-3.5 3.5", "M15 10H7.5"],
};

export function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg className="adm-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
