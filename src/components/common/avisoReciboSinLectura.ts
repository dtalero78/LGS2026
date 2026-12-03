'use client'

import toast from 'react-hot-toast'

/**
 * Aviso único cuando la lectura del recibo con IA falla (p. ej. OpenAI sin saldo):
 * el comprobante queda subido SIN leer y el operador debe verificar el valor a mano.
 *   - 'inscripcion' → contra el valor de inscripción ingresado (proceso de contrato)
 *   - 'pago'        → contra el valor del pago ingresado (Recaudos)
 */
export function avisoSinLectura(tipo: 'inscripcion' | 'pago', valor?: number | null) {
  const v = valor != null && Number(valor) > 0 ? ` ($${Math.round(Number(valor)).toLocaleString('es-CO')})` : ''
  const contra = tipo === 'inscripcion' ? `el valor de inscripción ingresado${v}` : `el valor del pago ingresado${v}`
  toast(
    `No se pudo leer el recibo automáticamente; quedó subido sin leer.\nVerifique el valor del comprobante contra ${contra}.`,
    { icon: '⚠️', duration: 10000, style: { maxWidth: 460, whiteSpace: 'pre-line' } },
  )
}
