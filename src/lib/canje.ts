/**
 * Subtipos del contrato de CANJE (client-safe). Se guardan en PEOPLE.tipoCanje:
 *  - SERVICIOS: pagado con compromisos publicitarios (valor del programa y
 *    condiciones escritas a mano).
 *  - EMPLEADO: cortesía de la empresa a un empleado (valor 0, condición fija).
 */
export type TipoCanje = 'SERVICIOS' | 'EMPLEADO'

export const CONDICION_CANJE_EMPLEADO = 'Cortesía de la empresa'

export const ETIQUETA_TIPO_CANJE: Record<TipoCanje, string> = {
  SERVICIOS: 'Canje Servicios',
  EMPLEADO: 'Canje Empleado',
}

/** Un canje sin subtipo guardado (anterior a esta opción) es de Servicios. */
export const normalizarTipoCanje = (v: unknown): TipoCanje =>
  String(v ?? '').toUpperCase() === 'EMPLEADO' ? 'EMPLEADO' : 'SERVICIOS'
