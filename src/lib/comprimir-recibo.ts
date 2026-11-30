/**
 * Recibos PDF pesados → imagen JPG, en el NAVEGADOR, antes de subirlos (2026-11-30).
 *
 * Los comprobantes de pasarelas (p. ej. DaviPay) salen como PDF de 1 página de
 * ~8 MB (una imagen sin comprimir adentro) y la lectura con IA tiene tope de 8 MB
 * (recibo-extract.service). Si el PDF pesa más de UMBRAL_BYTES y tiene hasta
 * MAX_PAGINAS páginas, se renderiza con pdf.js y se sube como un solo JPG
 * (páginas una debajo de otra), normalmente < 1 MB. Mismo contenido visible.
 *
 * Solo para RECIBOS (los documentos del contrato y el "Sí acepto" se suben tal cual).
 * Si algo falla, o el resultado no es más liviano, se sube el archivo original.
 * Client-only: importa pdfjs-dist de forma dinámica.
 */
import toast from 'react-hot-toast'

export const UMBRAL_BYTES = 4 * 1024 * 1024
const MAX_PAGINAS = 3
const ANCHO_PX = 1600
const CALIDAD_JPG = 0.85
/** Worker copiado de node_modules/pdfjs-dist (misma versión del package.json). */
const WORKER_SRC = '/pdfjs/pdf.worker-3.11.174.min.js'

const mb = (n: number) => `${(n / 1024 / 1024).toLocaleString('es-CO', { maximumFractionDigits: 1 })} MB`

function esPdf(file: File) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

/** Devuelve el archivo a subir: el JPG convertido o, si no aplica, el original. */
export async function prepararRecibo(file: File): Promise<File> {
  if (typeof window === 'undefined' || !esPdf(file) || file.size <= UMBRAL_BYTES) return file
  try {
    const pdfjs: any = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc = WORKER_SRC
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    try {
      // Con más páginas no se convierte: se perdería contenido.
      if (doc.numPages > MAX_PAGINAS) return file

      const paginas: HTMLCanvasElement[] = []
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i)
        const base = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: Math.min(ANCHO_PX / base.width, 3) })
        const c = document.createElement('canvas')
        c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height)
        const ctx = c.getContext('2d')!
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height)
        await page.render({ canvasContext: ctx, viewport }).promise
        paginas.push(c)
      }

      const out = document.createElement('canvas')
      out.width = Math.max(...paginas.map(p => p.width))
      out.height = paginas.reduce((s, p) => s + p.height, 0)
      const octx = out.getContext('2d')!
      octx.fillStyle = '#ffffff'; octx.fillRect(0, 0, out.width, out.height)
      let y = 0
      for (const p of paginas) { octx.drawImage(p, 0, y); y += p.height }

      const blob = await new Promise<Blob | null>(res => out.toBlob(res, 'image/jpeg', CALIDAD_JPG))
      if (!blob || blob.size >= file.size) return file

      toast.success(`Recibo PDF convertido a imagen (${mb(file.size)} → ${mb(blob.size)})`)
      return new File([blob], file.name.replace(/\.pdf$/i, '') + '.jpg', { type: 'image/jpeg' })
    } finally {
      doc.destroy?.()
    }
  } catch (e) {
    console.warn('[comprimir-recibo] no se pudo convertir; se sube el original', e)
    return file
  }
}
