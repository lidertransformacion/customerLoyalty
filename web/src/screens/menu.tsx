import { useCallback } from "react";
import { useNavigate } from "react-router";

import type { MenuItem } from "@/src/data/menu";

import type { Group } from "../core/chile";
import { menuOnly } from "../core/mode";
import { useCopy, useLocale } from "../i18n";
import { OrderActions } from "../menu/order-actions";
import "../sheets/chile.css";
import { ChileDefs } from "../sheets/effects";
import { MinimalMenu } from "../sheets/minimal";
import "../sheets/minimal.css";
import { useAccount } from "../state/account";
import { useCatalog, useMenuPaper } from "../state/catalog";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { GuestFlyer } from "./welcome-sheet";

/**
 * The menu, the same as the Colombian menu site (`menuColombia`): a cover that turns by itself,
 * the chapters as cards, one chapter per sheet with its photograph alive, search and favourites;
 * on a wide window, a shop. The house account adds what each product earns, the order from the
 * product page (`item.tsx`) or the shop's panel, and the tab bar under it.
 */
export function MenuScreen() {
  const copy = useCopy();
  const { money, lang, setLang } = useLocale();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const { status, account } = useAccount();
  const inOrder = account?.order.reduce((sum, line) => sum + line.quantity, 0) ?? 0;
  useMenuPaper();

  const onItem = useCallback((item: MenuItem) => navigate(`/item/${item.id}`), [navigate]);
  const panelFoot = useCallback((group: Group) => <OrderActions group={group} />, []);

  return (
    <Screen testId="menu" className="full">
      <ChileDefs />
      <MinimalMenu
        catalog={catalog}
        copy={copy}
        money={money}
        lang={lang}
        setLang={setLang}
        onItem={onItem}
        points={!menuOnly}
        withTabs={!menuOnly}
        {...(menuOnly ? {} : { panelFoot })}
      />
      {/* no tab bar (27-Dec): at the foot, back to the start and, once something is in the order, on to it */}
      {!menuOnly && account ? (
        <div className="menu-dock" data-testid="menu-dock">
          <Press className="ghost-button" style={{ width: "auto", padding: "0 16px", minHeight: 44 }} onClick={() => navigate("/home")} data-testid="menu-home">
            ‹ {copy.menu.dockHome}
          </Press>
          {inOrder > 0 ? (
            <Press className="ink-button" style={{ flex: 1, minHeight: 44 }} onClick={() => navigate("/table")} data-testid="menu-continue">
              {copy.menu.dockContinue(inOrder)}
            </Press>
          ) : null}
        </div>
      ) : null}
      {/* a guest only looking: the first premium experience is one account away */}
      {__APP_FULL__ && !menuOnly ? <GuestFlyer enabled={status === "guest"} /> : null}
    </Screen>
  );
}
