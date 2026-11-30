/**
 * Filial fija por rol de quien crea el contrato (2026-11-30).
 *
 * Los contratos creados desde una cuenta de rol CONTRATO_ONLY (p. ej.
 * contratoAdmin@letsgospeak.com) van SIEMPRE a la filial "Internacional",
 * sea cual sea el país del contrato: el servidor (POST /api/postgres/contracts)
 * la impone por encima de la elegida y de la del CRM, y el paso 2 de Crear
 * Contrato la muestra fija (GET /api/postgres/filiales → `fija`).
 * Client-safe.
 */
export const FILIAL_POR_ROL: Record<string, string> = {
  CONTRATO_ONLY: 'Internacional',
};

export function filialFijaDeRol(rol: string | null | undefined): string | null {
  return FILIAL_POR_ROL[String(rol || '').trim().toUpperCase()] || null;
}
