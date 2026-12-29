import "./barra.css";

import { Navigate, Route, Routes } from "react-router";

import { StaffShell } from "../shell";
import { CounterPage } from "./counter";
import { MorePage } from "./more";
import { StaffCedulaGate } from "./staff-cedula";
import { TodayPage } from "./today";
import { OfflineBanner } from "./ui";

/**
 * The counter page, `/barra/*`: find the customer, read their code, hand over the reward; and,
 * second, register a purchase. Loaded as its own chunk behind the staff gate, so there is always
 * a signed-in cashier, lead or admin with a store here. The QR reader (and its WebAssembly
 * fallback) is fetched from inside this chunk only when the camera starts.
 *
 * - `/barra`: Buscar → Resultados → Cliente → Confirmar → Listo (one screen that changes; the
 *   person is never in the URL);
 * - `/barra/hoy`: what was registered today;
 * - `/barra/mas`: the store's alerts (lead and admin).
 */
export default function BarraEntry() {
  return (
    <StaffShell area="barra" testId="barra">
      <OfflineBanner />
      <StaffCedulaGate>
        <Routes>
          <Route index element={<CounterPage />} />
          <Route path="hoy" element={<TodayPage />} />
          <Route path="mas" element={<MorePage />} />
          <Route path="*" element={<Navigate to="/barra" replace />} />
        </Routes>
      </StaffCedulaGate>
    </StaffShell>
  );
}
