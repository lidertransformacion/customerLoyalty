import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { BRAND, CLIPS } from "../core/photos";
import { LivingPhoto } from "../motion/living-photo";
import { useCopy } from "../i18n";
import { Roast } from "../motion/roast";
import { useAccount } from "../state/account";
import { Screen } from "../ui/screen";

/** The roast plays once under the logo, then the house opens: Home for a member, "sign in" for a phone that has been here, the landing for a guest. */
export function Opening() {
  const copy = useCopy();
  const navigate = useNavigate();
  const { ready, account, hadSession } = useAccount();
  const [played, setPlayed] = useState(false);

  // the roast and the answer about the session finish in either order; the house opens when both have
  useEffect(() => {
    if (!played || !ready) return;
    // a phone that has signed in before goes to Home even without an answer: Home says "no connection" and keeps trying
    navigate(account || hadSession ? "/home" : "/welcome", { replace: true });
  }, [played, ready, account, hadSession, navigate]);

  return (
    <Screen dark testId="opening">
      <LivingPhoto photo={CLIPS.roast!} radius={0} style={{ position: "absolute", inset: 0 }} interactive={false} drift={false}>
        <div style={{ position: "absolute", inset: 0, background: "radial-gradient(80% 60% at 50% 45%, rgba(27,22,18,0.25), rgba(27,22,18,0.8))" }} />
      </LivingPhoto>
      <div style={{ position: "relative", flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, paddingTop: "var(--sat)" }}>
        <motion.img
          src={BRAND.logoWhite}
          alt={copy.brand}
          initial={{ opacity: 0, y: 10, filter: "blur(6px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          style={{ width: "min(70%, 300px)", height: "auto" }}
        />
        <div className="serif-italic" style={{ color: "#c9b9a8", fontSize: 16, marginTop: 2 }}>{copy.roastLine}</div>
        <div style={{ marginTop: 18 }}>
          <Roast onDone={() => setPlayed(true)} />
        </div>
      </div>
    </Screen>
  );
}
