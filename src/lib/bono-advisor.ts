/**
 * Bono de advisors (Gestión Advisors › Detalle Advisors). Client-safe.
 * Se marca en un mes y se paga el SIGUIENTE: suma al valor del corte (y a lo que debe
 * traer la factura), nunca a las horas. En Colombia va en la 1ra quincena. Los montos
 * son fijos (no editables) y dependen del país de pago del advisor.
 */
export const BONO_ADVISOR = {
  Chile: { monto: 40000, moneda: 'CLP' },
  Colombia: { monto: 100000, moneda: 'COP' },
  Ecuador: { monto: 30, moneda: 'USD' },
} as const

/** 'YYYY-MM' desplazado `delta` meses. */
export function periodoConDelta(periodo: string, delta: number): string {
  const [y, m] = periodo.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7)
}
