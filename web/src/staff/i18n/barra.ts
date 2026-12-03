import type { Level, RewardId, Tier } from "@/src/data/rules";
import type { RedemptionVoidReason, ReversalReason, VerificationLevel, VoidBlockedReason } from "@/src/contract/api";
import { LEAD_VOIDS_PER_DAY, RESETS_PER_STAFF_PER_DAY } from "@/src/data/rules";
import { formatPoints } from "@/src/i18n/strings";

/**
 * The counter page (`/barra`): what the cashier and the lead read, in the words of a Colombian
 * barista in a hurry. Nothing is written inside a screen; every sentence lives here.
 * The shared ones (sign-in, the frame, the generic sentence per error) are in `./common` and
 * `./errors`; where the counter has a more precise sentence for a refusal, it is here and wins.
 */

const n = (value: number) => formatPoints(value);

/** A sentence that ends in a clock time (`3:42 p. m.`) gets no second full stop. */
const stop = (text: string) => (text.endsWith(".") ? text : `${text}.`);

/** `hoy a las 3:42 p. m.` / `mañana a las 9:05 a. m.` */
const when = (day: "today" | "tomorrow", time: string) => `${day === "today" ? "hoy" : "mañana"} a las ${time}`;

export const barra = {
  title: "Barra",
  here: (store: string) => `Estás en ${store}`,
  offline: "Sin conexión. Lo que hagas ahora no llega a la casa hasta que vuelva el internet.",

  /** A cashier or lead without their own cedula on file: the server refuses every counter route. */
  noCedula: {
    kicker: "Barra",
    title: "Falta tu cédula",
    line: "Tu usuario no tiene cédula registrada: pídele al administrador que la agregue.",
    why: "La barra la necesita para que nadie sume ni canjee en su propia cuenta. Cuando el administrador la agregue, recarga esta página.",
    reload: "Ya la agregaron: recargar",
  },

  links: {
    today: "Hoy",
    more: "Más",
    search: "Buscar cliente",
  },

  rewards: {
    welcome: { name: "Experiencia de bienvenida", one: "la experiencia de bienvenida" },
    cappuccino: { name: "Cappuccino", one: "un Cappuccino" },
    invite: { name: "Cappuccino de invitación", one: "un Cappuccino de invitación" },
    bagPaz: { name: "Bolsa PAZ 340 g", one: "una Bolsa PAZ 340 g" },
  } satisfies Record<RewardId, { name: string; one: string }>,

  levels: { rumbo: "Rumbo", travesia: "Travesía", origen: "Origen" } satisfies Record<Level, string>,
  /** Schema 7: the card the member holds, what the barra shows instead of the level. */
  tiers: { cafe: "Tarjeta Café", plata: "Tarjeta Plata", oro: "Tarjeta Oro", negra: "Tarjeta Negra" } satisfies Record<Tier, string>,

  verification: {
    0: "Cédula sin ver",
    1: "Cédula vista",
    2: "Verificada",
  } satisfies Record<VerificationLevel, string>,

  /* ---------- 1. Buscar ---------- */
  search: {
    camera: "Lee el código del cliente",
    field: "Nombre y apellido, cédula o correo",
    submit: "Buscar",
    busy: "Buscando…",
    clear: "Borrar lo escrito",
    resultsTitle: "¿Quién es?",
    resultsLead: "Toca a la persona y lee el código que tiene en la app.",
    hit: (name: string, last4: string) => `${name} · •••• ${last4}`,
    noPhone: "No tiene el celular",
    noPhoneHint: "Pídele la cédula y escríbela. Con la cédula suma cerezas; para canjear hace falta el código.",
    reading: "Leyendo el código…",
  },

  /* ---------- the camera ---------- */
  camera: {
    starting: "Abriendo la cámara…",
    refused: "Este equipo no dio permiso para la cámara. Actívalo en el candado de la dirección y recarga.",
    missing: "No encontramos una cámara en este equipo.",
    busy: "Otra aplicación está usando la cámara. Ciérrala e intenta de nuevo.",
    failed: "La cámara no arrancó. Intenta de nuevo.",
    retry: "Intentar de nuevo",
    fallback: "Sin cámara: pídele al cliente que canjee desde su app y entrégale el premio aquí.",
    usb: "Si tienes lector de códigos, apunta al celular del cliente: el código se escribe solo.",
    codeField: "Código del cliente",
  },

  /* ---------- 2. the scanner for one person ---------- */
  scan: {
    kicker: "Leer código",
    askCandidate: (name: string) => `Pídele a ${name} que abra su código en la app`,
    askRedeem: (name: string) => `Lee el código de ${name} para canjear`,
    askAgain: (name: string) => `Lee de nuevo el código de ${name} para canjear`,
    cancel: "Cancelar",
  },

  /* ---------- 3. Cliente ---------- */
  member: {
    kicker: "Cliente",
    last4: (last4: string) => `•••• ${last4}`,
    cerezas: "cerezas",
    redeemedToday: (done: number, cap: number) => `Canjes hoy: ${done} de ${cap}`,
    purchasesToday: (count: number) => (count === 1 ? "1 compra hoy" : `${count} compras hoy`),
    isNew: "Primera compra",
    suspended: "Cuenta en pausa",
    waiting: "Pidió un canje desde su app",
    deliverHeld: (reward: string) => `Entregar ${reward}`,
    rewardsTitle: "Canjear",
    reward: (name: string, points: number) => (points === 0 ? `${name} · gratis` : `${name} · ${n(points)}`),
    readToRedeem: "Leer código para canjear",
    readToRedeemHint: "La cédula sirve para sumar cerezas. Para canjear hace falta el código del cliente en su celular.",
    blocked: {
      insufficient: (missing: number) => `Le faltan ${n(missing)}`,
      verification1: "Primer canje: falta ver la cédula",
      verification2: "Todavía no se puede canjear",
      frozen: "Canjes en pausa por cambio de contraseña",
      holdActive: "Tiene un canje esperando",
      featureOff: "Canjes apagados por ahora",
      daily: "Ya canjeó hoy",
      suspended: "Cuenta en pausa",
    },
    more: "Más acciones",
    registerPurchase: "Registrar compra",
    markIdSeen: "Marcar cédula vista",
    idSeenCashier: "Es su primer canje: llama al encargado para que vea la cédula.",
    close: "Siguiente cliente",
    expired: "Pasaron diez minutos. Busca al cliente de nuevo.",
  },

  /* ---------- 4. Confirmar ---------- */
  confirm: {
    kicker: "Canje",
    title: "¿Entregar?",
    line: (reward: string, name: string, cost: number) =>
      cost === 0 ? `Entregar ${reward} a ${name} · es gratis, una por persona.` : `Entregar ${reward} a ${name} · se descuentan ${n(cost)} cerezas.`,
    deliver: "Entregar",
    cancel: "Cancelar",
    confirming: "Confirmando… no entregues todavía.",
    retrying: "La conexión está lenta. Seguimos intentando… no entregues todavía.",
    unconfirmed: "No pudimos confirmar el canje. No lo entregues. Mira en «Hoy» si quedó registrado antes de intentarlo otra vez.",
    toToday: "Ver «Hoy»",
  },

  /* ---------- 5. Listo ---------- */
  done: {
    kicker: "Listo",
    title: "Entregado",
    line: (reward: string, name: string, left: number) => `${reward} para ${name} · le quedan ${n(left)} cerezas.`,
    // Provisional (owner, 30-Nov-2026): the Odoo step after a redemption is still to be confirmed.
    odoo: "Regístralo en la caja como cortesía Brújula.",
    next: "Siguiente cliente",
    void: "Anular",
    cashierVoid: "¿Te equivocaste? Llama al encargado o al administrador: se puede anular hoy.",
    leadVoid: "¿Te equivocaste? Otro encargado o el administrador puede anularlo hoy.",
    /** Why the person who just handed it over cannot void it (`voidBlockedReason`), and who can. */
    blocked: {
      role: "¿Te equivocaste? Llama al encargado o al administrador: se puede anular hoy.",
      own_handover: "¿Te equivocaste? Lo entregaste tú: otro encargado o el administrador puede anularlo hoy.",
      own_account: "Es tu propia cuenta: otro encargado o el administrador puede anularlo.",
      lead_daily_limit: `¿Te equivocaste? Ya hiciste ${LEAD_VOIDS_PER_DAY} anulaciones hoy: pídele al administrador que lo anule desde el panel.`,
      window_closed: "¿Te equivocaste? El administrador puede anularlo desde el panel.",
      already_voided: "Este canje ya está anulado.",
    } satisfies Record<VoidBlockedReason, string>,
    heldLine: (reward: string, name: string) => `${reward} para ${name}. El canje lo pidió desde su app.`,
  },

  /* ---------- Registrar compra ---------- */
  purchase: {
    kicker: "Registrar compra",
    title: "Compra",
    receipt: "Número de orden",
    receiptPlaceholder: "00367-033-0118",
    receiptHint: "Como sale en el recibo después de «Orden»: cinco, tres y cuatro dígitos. Los guiones se ponen solos.",
    amount: "Total del recibo",
    amountHint: "Con impuesto, sin propina.",
    review: "Seguir",
    confirmKicker: "Revisa antes de registrar",
    confirmTitle: "¿Todo bien?",
    who: "Cliente",
    total: "Total",
    order: "Orden",
    send: "Registrar",
    sending: "Registrando…",
    edit: "Corregir",
    retry: "Intentar de nuevo",
    earned: (cerezas: number) => `+${n(cerezas)} cerezas`,
    newStamp: (store: string) => `sello nuevo: ${store}`,
    levelUp: (level: string) => `Subió a ${level}`,
    tierBonus: (cerezas: number, tier: string) => `incluye +${n(cerezas)} de bono ${tier}`,
    back: "Volver al cliente",
    problems: {
      receiptRequired: "Escribe el número de la orden.",
      receiptInvalid: "Ese no es un número de orden. Escríbelo completo, como sale en el recibo: 00367-033-0118.",
      receiptCedula: "Ese número es la cédula del cliente, no la orden. Escribe el número de la orden del recibo: 00367-033-0118.",
      receiptTaken: "Ese recibo ya sumó cerezas. Un recibo suma una sola vez.",
      amountRequired: "Escribe el total del recibo.",
      amountLow: (min: number) => `El total debe ser de al menos $${n(min)}.`,
      amountHigh: (max: number) => `El total no puede pasar de $${n(max)}.`,
    },
  },

  /* ---------- Marcar cédula vista (lead) ---------- */
  idSeen: {
    kicker: "Primer canje",
    title: "Marcar cédula vista",
    lead: (name: string) => `Pídele a ${name} la cédula física, mírala y escribe el número tal como aparece.`,
    field: "Número de cédula",
    invalid: "Revisa el número: una cédula tiene entre 6 y 10 dígitos.",
    submit: "Marcar cédula vista",
    busy: "Marcando…",
    done: (name: string) => `Listo: la cédula de ${name} quedó vista.`,
  },

  /* ---------- Anular ---------- */
  void: {
    redemptionTitle: "Anular canje",
    purchaseTitle: "Anular compra",
    redemptionLead: (reward: string, name: string, cost: number) => `${reward} de ${name}. Le vuelven ${n(cost)} cerezas.`,
    purchaseLead: (name: string, amount: number, cerezas: number) => `Compra de $${n(amount)} de ${name}. Se le quitan ${n(cerezas)} cerezas.`,
    reason: "¿Por qué?",
    redemptionReasons: {
      wrong_reward: "Era otro premio",
      wrong_member: "Era otra persona",
      not_delivered: "No se entregó",
      other: "Otro motivo",
    } satisfies Record<RedemptionVoidReason, string>,
    purchaseReasons: {
      wrong_amount: "El valor estaba mal",
      wrong_member: "Era otra persona",
      duplicate: "Quedó dos veces",
      refund: "Se devolvió el dinero",
      other: "Otro motivo",
    } satisfies Record<ReversalReason, string>,
    note: "Motivo",
    noteHint: "Sin cédulas ni datos del cliente.",
    noteMissing: "Escribe el motivo.",
    submit: "Anular",
    busy: "Anulando…",
    cancel: "Cancelar",
    redemptionDone: (name: string, cost: number) => `Anulado. Le volvieron ${n(cost)} cerezas a ${name}.`,
    purchaseDone: "Compra anulada.",
  },

  /* ---------- Hoy ---------- */
  today: {
    title: "Hoy",
    mine: "Mías",
    store: "Toda la sede",
    purchases: "Compras",
    redemptions: "Canjes",
    amount: "Valor",
    cerezas: "Cerezas",
    empty: "Todavía no hay nada registrado hoy.",
    emptyRedemptions: "Todavía no hay canjes hoy.",
    loading: "Cargando…",
    failed: "No pudimos traer lo de hoy.",
    retry: "Intentar de nuevo",
    purchaseLine: (amount: number, cerezas: number, time: string) => `$${n(amount)} · +${n(cerezas)} cerezas · ${time}`,
    redemptionLine: (reward: string, time: string) => `${reward} · ${time}`,
    byQr: "con código",
    byCedula: "con cédula",
    fromApp: "pedido en la app",
    atCounter: "en barra",
    by: (name: string) => `por ${name}`,
    reversed: "Anulada",
    voided: "Anulado",
    void: "Anular",
    /** Under a delivered redemption that this person cannot void (`voidBlockedReason`): who can. */
    voidBlocked: {
      role: "Para anularlo, llama al encargado o al administrador.",
      own_handover: "Lo entregaste tú: lo anula otro encargado o el administrador.",
      own_account: "Es tu propia cuenta: lo anula otro encargado o el administrador.",
      lead_daily_limit: `Ya hiciste ${LEAD_VOIDS_PER_DAY} anulaciones hoy; pídeselo al administrador.`,
      window_closed: "Ya no se anula en la barra: el administrador lo anula desde el panel.",
      already_voided: "Ya está anulado.",
    } satisfies Record<VoidBlockedReason, string>,
  },

  /* ---------- Más (lead, admin) ---------- */
  more: {
    title: "Más",
    resetTitle: "Código para cambiar la contraseña",
    resetLead: "Para el cliente que olvidó su contraseña. Con la cédula física en la mano.",
    cedula: "Número de cédula",
    checks: {
      originalDocument: "Tengo en la mano la cédula original, no una foto.",
      photoMatches: "La foto de la cédula es la persona que tengo enfrente.",
      nameMatches: "El nombre de la cédula es el de la cuenta.",
    },
    checksMissing: "Marca las tres antes de seguir.",
    submit: "Generar código",
    busy: "Generando…",
    codeFor: (name: string) => `Código para ${name}`,
    codeLead: "Díctaselo al cliente: lo escribe en la app con su cédula y una contraseña nueva. Sirve una sola vez.",
    until: (time: string) => `${stop(`Vence a las ${time}`)} Los canjes descansan 24 horas después del cambio.`,
    again: "Otro código",
    cashier: "Esto lo hace el encargado. Llámalo.",
  },

  /** Schema 6: the store's «¿Cómo estuvo?» alerts, for the lead. */
  alerts: {
    title: "Comentarios para atender",
    lead: "Clientes de esta sede que calificaron mal su visita. Habla con el cliente si puedes; el administrador puede darle una cortesía de reparación.",
    empty: "Nada pendiente en esta sede.",
    noComment: "Sin comentario.",
    attend: "Marcar atendido",
    attending: "Marcando…",
  },

  /* ---------- refusals: the counter's own sentence for each situation ---------- */
  refusals: {
    nobody: "No encontramos a nadie con ese dato. Revisa cómo está escrito o pide el código del cliente.",
    nameShort: "Escribe nombre y apellido.",
    nameChars: "Escribe nombre y apellido, sin números.",
    cedulaInvalid: "Revisa la cédula: tiene entre 6 y 10 dígitos.",
    emailInvalid: "Revisa el correo: parece incompleto.",
    tooMany: "Hay varias personas con ese nombre. Escribe nombre y apellido completos, o pide la cédula.",
    searchThrottle: "Fueron muchas búsquedas por nombre. Espera un rato; mientras tanto lee el código del cliente o escribe la cédula.",
    searchOff: "La búsqueda por nombre y correo está apagada. Lee el código o escribe la cédula.",
    tokenInvalid: "Ese código no es de Brújula. Pídele al cliente que abra su código en la app.",
    tokenExpired: "El código del cliente ya venció. Pídele que lo abra de nuevo.",
    presenceMismatch: (name: string) => `Ese código es de otra persona. Pídele a ${name} que muestre el suyo.`,
    presenceExpired: "Pasaron más de tres minutos. Lee de nuevo el código del cliente.",
    presenceUsed:
      "Ese código ya se usó para un canje. Espera a que cambie en el celular del cliente (menos de un minuto) y léelo de nuevo.",
    presenceInvalid: "Lee de nuevo el código del cliente.",
    noCode: "Para canjear hace falta el código del cliente en su celular.",
    verificationCashier: "Es su primer canje: llama al encargado para que vea la cédula.",
    verificationLead: "Es su primer canje: mira la cédula y márcala como vista.",
    verificationLevel2: "Este premio todavía no se puede canjear.",
    insufficient: (missing: number) => `Le faltan ${n(missing)} cerezas para este premio.`,
    alreadyActive: "El cliente ya pidió un canje desde su app. Entrégale ese.",
    dailyLimit: "Este cliente ya canjeó hoy. Es el tope del día.",
    alreadyClaimed: "Este cliente ya recibió su experiencia de bienvenida. Es una por persona.",
    selfRedemption: "No puedes canjear, entregar ni anular en tu propia cuenta. Pídele a un compañero.",
    selfIdSeen: "No puedes marcar tu propia cédula como vista. Pídeselo a otro encargado.",
    selfReset: "No puedes generar un código para tu propia cuenta. Pídeselo a otro encargado o al administrador.",
    selfPurchase: "No puedes registrar una compra en tu propia cuenta. Pídele a un compañero que la registre.",
    noStaffCedula: "Tu usuario no tiene cédula registrada: pídele al administrador que la agregue.",
    /** `429 reset_limit`, by `details.limit`; `reopens` is when it opens again (from `retryAfter`). */
    // one code per member per 24 hours, whoever issues it (the admin too): nobody else is promised
    resetMemberCooldown: (reopens: { day: "today" | "tomorrow"; time: string } | null) =>
      reopens
        ? `A este cliente ya se le dio un código en las últimas 24 horas. Puede recibir otro ${stop(when(reopens.day, reopens.time))} Mientras tanto, si recuerda su contraseña, puede seguir entrando con ella.`
        : "A este cliente ya se le dio un código en las últimas 24 horas: es uno por día. Si recuerda su contraseña, puede seguir entrando con ella.",
    resetStaffDaily: (reopens: { day: "today" | "tomorrow"; time: string } | null) =>
      reopens
        ? `Ya generaste ${RESETS_PER_STAFF_PER_DAY} códigos, el tope de tu usuario. Puedes generar otro ${stop(when(reopens.day, reopens.time))} Mientras tanto, otro encargado o el administrador puede generarlo.`
        : `Ya generaste ${RESETS_PER_STAFF_PER_DAY} códigos, el tope de tu usuario. Otro encargado o el administrador puede generarlo.`,
    resetLimit: "No se puede generar otro código por ahora. El administrador puede generarlo.",
    redeemOff: "Los canjes en barra están apagados por ahora.",
    voidWindow: "Solo se anula el mismo día. Pídele al administrador que lo anule desde el panel.",
    voidOwn: "No puedes anular un canje que entregaste tú. Pídeselo a otro encargado o al administrador.",
    voidCap: "Ya anulaste cinco canjes hoy. El siguiente lo anula el administrador.",
    alreadyVoided: "Ese canje ya estaba anulado.",
    offline: "Sin conexión. Intenta de nuevo.",
    memberGone: "Pasaron más de diez minutos. Busca al cliente de nuevo.",
  },
} as const;
