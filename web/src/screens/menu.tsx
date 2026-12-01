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
import { useCatalog, useMenuPaper } from "../state/catalog";
import { Screen } from "../ui/screen";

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
    </Screen>
  );
}
