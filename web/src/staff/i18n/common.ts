import type { StaffRole } from "@/src/contract/api";

/**
 * What the counter and the panel share: signing in, the first password, choosing the store,
 * the frame around every page. Spanish only: the staff pages are not translated.
 * The counter's own sentences live in `./barra`, the panel's in `./admin`, the errors in `./errors`.
 */
export const common = {
  team: "Equipo Libertario",
  areas: {
    barra: "Barra",
    admin: "Administración",
  },

  roles: {
    cashier: "Cajero",
    store_lead: "Encargado",
    admin: "Administrador",
    marketing: "Mercadeo",
    support: "Soporte",
    analyst: "Análisis",
  } satisfies Record<StaffRole, string>,

  loading: "Un momento…",
  back: "Volver",
  cancel: "Cancelar",
  close: "Cerrar",
  save: "Guardar",
  retry: "Intentar de nuevo",
  show: "Ver",
  hide: "Ocultar",

  signIn: {
    title: "Entra con tu usuario",
    lead: "El usuario y la contraseña son tuyos. No los prestes: lo que se registra queda a tu nombre.",
    username: "Usuario",
    password: "Contraseña",
    submit: "Entrar",
    busy: "Entrando…",
    haveCode: "Tengo un código de ingreso",
    forgot: "¿Olvidaste la contraseña? Pide un código nuevo a quien administra el equipo.",
    usernameMissing: "Escribe tu usuario.",
    passwordMissing: "Escribe tu contraseña.",
  },

  firstPassword: {
    title: "Crea tu contraseña",
    lead: "Escribe tu usuario, el código que te entregaron y la contraseña que vas a usar de ahora en adelante.",
    username: "Usuario",
    code: "Código de ingreso",
    codeHint: "Sirve una sola vez.",
    password: "Contraseña nueva",
    passwordHint: (min: number) => `Mínimo ${min} caracteres. Que no sea tu cédula ni algo fácil de adivinar.`,
    submit: "Guardar y entrar",
    busy: "Guardando…",
    haveAccount: "Ya tengo contraseña",
    codeMissing: "Escribe el código.",
    passwordShort: (min: number) => `Usa al menos ${min} caracteres.`,
  },

  changePassword: {
    forcedTitle: "Cambia tu contraseña",
    forcedLead: "Antes de empezar, pon una contraseña que solo tú conozcas.",
    title: "Cambiar contraseña",
    lead: "Al guardarla se cierran tus otras sesiones.",
    current: "Contraseña actual",
    next: "Contraseña nueva",
    submit: "Guardar contraseña",
    busy: "Guardando…",
    done: "Listo. Tu contraseña cambió.",
    currentMissing: "Escribe la contraseña que tienes hoy.",
    same: "La nueva tiene que ser distinta de la actual.",
  },

  store: {
    title: "¿En qué sede estás hoy?",
    lead: "Lo que registres queda en esta sede.",
    change: "Cambiar de sede",
    label: "Sede",
    none: "Sin sede",
    empty: "Tu usuario todavía no tiene una sede. Pídele a quien administra el equipo que te agregue.",
    pilot: "Piloto",
    chosen: (name: string) => `Ahora estás en ${name}.`,
  },

  noAccess: {
    title: "No tienes acceso a esta parte",
    lead: "Tu usuario no tiene permiso para entrar aquí. Si lo necesitas, pídeselo a quien administra el equipo.",
  },

  unreachable: {
    title: "No hay conexión",
    lead: "No pudimos hablar con la casa. Revisa el internet de este equipo.",
  },

  shell: {
    account: "Mi usuario",
    signedInAs: (name: string, role: string) => `${name} · ${role}`,
    signOut: "Cerrar sesión",
    signingOut: "Cerrando…",
    signOutFailed: "No se pudo cerrar la sesión porque no hay conexión. Intenta de nuevo antes de dejar este equipo.",
    sessionEnded: "Tu sesión se cerró. Entra de nuevo.",
    maintenance: "Brújula está en mantenimiento: por ahora no se puede registrar ni cambiar nada.",
    offline: "Sin conexión con la casa. Lo que ves puede estar desactualizado.",
    toAdmin: "Ir a administración",
    toCounter: "Ir a la barra",
  },
} as const;
