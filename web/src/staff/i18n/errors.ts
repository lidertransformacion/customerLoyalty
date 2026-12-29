import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, TICKET_MAX_COP, TICKET_MIN_COP } from "@/src/data/rules";
import type { ForbiddenReason } from "@/src/contract/errors";
import { formatPoints } from "@/src/i18n/strings";

import { weakPasswordTextKey, type ApiFailure, type ApiFailureCode } from "../../core/api";

/**
 * What the counter and the panel say for each error code: one sentence per code, in the words
 * of someone standing at the till. `staffErrorText(error)` picks it. The member's app has its
 * own, shorter list in `src/i18n/strings.ts` (`copy.errors`).
 */
export const errors = {
  byCode: {
    bad_request: "No se pudo enviar. Revisa los datos e intenta de nuevo.",
    validation_failed: "Revisa los datos: falta algo o hay un dato mal escrito.",
    token_invalid: "Ese código no es de Brújula. Pídele al cliente que abra su código en la app.",
    member_ref_invalid: "Busca al cliente de nuevo: esta búsqueda ya no sirve.",
    reset_code_invalid: "Ese código no sirve o ya venció. Pide uno nuevo a quien administra el equipo.",
    unauthenticated: "Tu sesión se cerró. Entra de nuevo.",
    invalid_credentials: "El usuario o la contraseña no coinciden.",
    forbidden: "Tu usuario no tiene permiso para esto.",
    csrf_failed: "Recarga la página e intenta de nuevo.",
    store_scope: "Tu usuario no está asignado a esa sede.",
    verification_required: "Antes del primer canje, el encargado debe ver la cédula del cliente.",
    account_suspended: "Esta cuenta está en pausa. Avísale al encargado.",
    feature_off: "Esto está apagado por ahora.",
    self_accrual_blocked: "No puedes registrar una compra a tu propia cédula. Pídele a un compañero que la registre.",
    invite_required: "Hace falta un código de invitación.",
    invite_invalid: "Ese código de invitación no sirve.",
    reversal_window_closed: "Ya pasó el tiempo para anular esta compra. Pídeselo al encargado.",
    redemptions_frozen: "Los canjes de este cliente descansan 24 horas porque cambió su contraseña en la barra.",
    password_change_required: "Antes de seguir, cambia tu contraseña.",
    store_not_pilot: "En esta sede todavía no se registran compras.",
    not_found: "No lo encontramos. Puede que ya no exista.",
    member_not_found: "No hay ninguna cuenta con esa cédula. Revisa el número o invita al cliente a registrarse.",
    cedula_taken: "Esa cédula ya tiene cuenta.",
    phone_taken: "Ese celular ya tiene cuenta.",
    email_taken: "Ese correo ya está verificado en otra cuenta.",
    login_code_invalid: "Ese código no sirve o ya venció.",
    login_code_unavailable: "No hay cómo enviar códigos por ahora.",
    login_code_expired: "Ese código ya venció o ya se usó.",
    phone_proof_invalid: "La verificación del celular venció. El cliente pide otro código.",
    reauth_required: "Para cambiar el celular, el cliente confirma primero el número actual con un código.",
    otp_country_not_allowed: "A ese país no se mandan códigos por ahora.",
    otp_number_blocked: "A ese número no se le pueden mandar códigos.",
    otp_failed: "No se pudo mandar el código. Intenta de nuevo en un momento.",
    captcha_failed: "No pasó la verificación de la casilla. Intenta de nuevo.",
    receipt_already_registered: "Ese recibo ya sumó cerezas. Un recibo suma una sola vez.",
    policy_outdated: "La política cambió. Recarga la página.",
    already_reversed: "Esa compra ya estaba anulada.",
    redemption_already_active: "El cliente ya tiene un canje esperando.",
    redemption_not_active: "Ese canje ya se entregó, se canceló o venció.",
    insufficient_cerezas: "Al cliente no le alcanzan las cerezas.",
    idempotency_key_reused: "Ese envío ya se había hecho con otros datos. Cierra el formulario y ábrelo de nuevo.",
    username_taken: "Ese usuario ya existe. Elige otro.",
    invite_code_taken: "Ese código ya existe. Elige otro.",
    store_required: "Primero elige la sede en la que estás.",
    conflict: "Alguien lo cambió mientras tanto. Actualiza e intenta de nuevo.",
    token_expired: "El código del cliente ya venció. Pídele que lo abra de nuevo.",
    member_ref_expired: "Pasaron más de diez minutos. Busca al cliente de nuevo.",
    payload_too_large: "Es demasiada información para un solo envío.",
    unsupported_media_type: "No se pudo enviar. Recarga la página e intenta de nuevo.",
    weak_password: "Esa contraseña no sirve. Prueba con otra.",
    consent_required: "Falta la autorización del cliente.",
    amount_out_of_range: `El valor debe estar entre $${formatPoints(TICKET_MIN_COP)} y $${formatPoints(TICKET_MAX_COP)}.`,
    receipt_format_invalid: "Ese no es un número de orden. Escríbelo completo, como sale en el recibo: 00367-033-0118.",
    grain_exceeds_total: "El valor del café en grano no puede ser mayor que el total.",
    cedula_mismatch: "Ese número no coincide con la cuenta. Revisa la cédula que tienes en la mano.",
    checks_incomplete: "Marca las tres verificaciones antes de seguir.",
    reason_required: "Escribe el motivo.",
    client_outdated: "Hay una versión nueva. Recarga la página.",
    rate_limited: "Fueron muchos intentos seguidos. Espera un momento e intenta de nuevo.",
    member_daily_limit: "Este cliente ya tiene tres compras registradas hoy. Es el tope del día.",
    presence_invalid: "Lee de nuevo el código del cliente.",
    self_redemption_blocked: "No puedes canjear, entregar ni anular en tu propia cuenta. Pídele a un compañero.",
    void_window_closed: "Solo se anula el mismo día. Pídele al administrador que lo anule desde el panel.",
    presence_used:
      "Ese código ya se usó para un canje. Espera a que cambie en el celular del cliente (menos de un minuto) y léelo de nuevo.",
    already_voided: "Ese canje ya estaba anulado.",
    presence_expired: "Pasaron más de tres minutos. Lee de nuevo el código del cliente.",
    presence_mismatch: "Ese código es de otra persona. Pídele al cliente que muestre el suyo.",
    card_code_not_for_redeem:
      "La tarjeta del Wallet sirve para identificar y sumar, no para canjear. Pídele al cliente que abra el QR de la app.",
    redemption_daily_limit: "Este cliente ya canjeó hoy. Es el tope del día.",
    reward_already_claimed: "Este cliente ya recibió su experiencia de bienvenida. Es una por persona.",
    identity_already_verified: "La identidad de este cliente ya está verificada.",
    identity_attempts_exhausted: "El cliente ya usó los intentos de verificación de hoy.",
    internal: "Algo falló de nuestro lado. Intenta de nuevo; si sigue, avísale a quien administra el equipo.",
    not_implemented: "Esto todavía no está disponible.",
    maintenance: "Brújula está en mantenimiento: por ahora no se puede registrar ni cambiar nada.",
    unavailable: "El sistema está ocupado. Intenta de nuevo en unos segundos.",
    network: "No hay conexión. Revisa el internet de este equipo e intenta de nuevo.",
    timeout: "Está tardando demasiado. Revisa la conexión e intenta de nuevo.",
    aborted: "Se canceló.",
    bad_response: "No pudimos hablar con el sistema. Intenta de nuevo en unos segundos.",
    unknown: "No se pudo. Recarga la página e intenta de nuevo.",
  } satisfies Record<ApiFailureCode, string>,

  password: {
    tooShort: `Muy corta: usa al menos ${PASSWORD_MIN_LENGTH} caracteres.`,
    tooLong: `Muy larga: usa menos de ${PASSWORD_MAX_LENGTH} caracteres.`,
    common: "Esa contraseña es muy fácil de adivinar. Prueba con otra.",
    containsCedula: "No uses tu cédula dentro de la contraseña.",
  },

  /** `403 forbidden` told apart by `details.reason` (schema 3). */
  forbiddenBecause: {
    staff_cedula_required: "Tu usuario no tiene cédula registrada: pídele al administrador que la agregue.",
    reversal_shortfall: "El cliente ya gastó parte de esas cerezas: esta compra la anula el encargado o el administrador.",
    own_cedula: "No puedes cambiar ni borrar tu propia cédula. Pídeselo a otro administrador.",
    phone_is_door: "El celular es la puerta de esa cuenta: se cambia, no se quita.",
  } satisfies Record<ForbiddenReason, string>,

  wait: (seconds: number) =>
    seconds <= 60
      ? "Fueron muchos intentos seguidos. Espera un minuto e intenta de nuevo."
      : `Fueron muchos intentos seguidos. Espera unos ${Math.ceil(seconds / 60)} minutos e intenta de nuevo.`,
} as const;

/** The sentence a cashier, a lead or an admin reads for a failed call. */
export function staffErrorText(error: Pick<ApiFailure, "code" | "fields" | "retryAfter"> & { details?: ApiFailure["details"] }): string {
  const reason = error.code === "forbidden" ? error.details?.reason : undefined;
  if (reason && Object.prototype.hasOwnProperty.call(errors.forbiddenBecause, reason)) return errors.forbiddenBecause[reason];
  if (error.code === "weak_password") {
    const key = weakPasswordTextKey(error.fields.password);
    if (key) return errors.password[key];
  }
  if (error.code === "rate_limited" && error.retryAfter && error.retryAfter > 0) return errors.wait(error.retryAfter);
  return errors.byCode[error.code];
}
