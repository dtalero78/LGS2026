import { NextRequest } from 'next/server';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission, requireAnyPermission, hasPermission } from '@/lib/api-permissions';
import { ComercialPermission, PersonPermission, Role } from '@/types/permissions';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { queryOne } from '@/lib/postgres';
import { esContratoPrueba } from '@/lib/contrato-prueba-guard';
import { errorCantidadRecibos } from '@/lib/recibos-multiples';
import { extraerReciboDesdeUrl, isLeerReciboActivo, guardarReciboInscripcionEnPeople } from '@/services/recibo-extract.service';

/**
 * Recibo de inscripción del proceso de contrato.
 *
 *   GET  /api/contracts/[id]/recibo-inscripcion  → { active, recibo, pagoInscripcion }
 *   POST /api/contracts/[id]/recibo-inscripcion  → sube+lee+guarda el recibo
 *        Body: { url, nombre?, tipo? }  (el archivo se sube antes por upload-url)
 *        Varios recibos (2 a 5): { dosRecibos: true, recibos: [{url,nombre,tipo,extraido?},…], montoManual }
 *        → lee cada recibo con IA (si no viene ya leído) y guarda todos + el monto TOTAL confirmado.
 *
 * El recibo se guarda en PEOPLE."reciboInscripcion" (INDEPENDIENTE de la
 * documentación) y los datos leídos por IA se reflejan en FINANCIEROS.recibo*.
 * Gate: COMERCIAL.CONTRATO.SUBIR_RECIBO + flag leer_recibo_activo (SUPER_ADMIN/
 * ADMIN bypass). Bloqueado en contratos de prueba (PRB-).
 */

/** Monto guardado como texto (legacy): "110000", "110000.00" o "110.000" (punto de miles). */
function montoTexto(v: string | null): number | null {
  let s = String(v ?? '').trim().replace(/[^0-9.,]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isAdminRole(session: any): boolean {
  const role = (session?.user?.role ?? '') as string;
  return role === Role.SUPER_ADMIN || role === Role.ADMIN || role === 'admin';
}

export const GET = handlerWithAuth(async (_req: NextRequest, { params }, session) => {
  // Ver el recibo: quien ve la documentación del contrato o quien puede subirlo.
  // Subir (active) sigue exigiendo SUBIR_RECIBO.
  await requireAnyPermission(session, [
    ComercialPermission.SUBIR_RECIBO_INSCRIPCION,
    PersonPermission.VER_DOCUMENTACION,
    PersonPermission.ADICION_DOCUMENTACION,
  ] as any);
  const puedeSubir = await hasPermission(session, ComercialPermission.SUBIR_RECIBO_INSCRIPCION as any);
  const row = await queryOne<{ reciboInscripcion: any; pagoInscripcion: string | null }>(
    `SELECT p."reciboInscripcion", f."pagoInscripcion"
       FROM "PEOPLE" p LEFT JOIN "FINANCIEROS" f ON f."contrato" = p."contrato"
      WHERE p."_id" = $1 LIMIT 1`, [params.id]
  );
  if (!row) throw new NotFoundError('Titular', params.id);
  const active = puedeSubir && ((await isLeerReciboActivo()) || isAdminRole(session));
  // Valor de inscripción del contrato: con dos recibos se compara con el monto digitado (solo aviso).
  const pagoInscripcion = montoTexto(row.pagoInscripcion);
  return successResponse({ active, recibo: row.reciboInscripcion || null, pagoInscripcion });
});

export const POST = handlerWithAuth(async (req: NextRequest, { params }, session) => {
  await requirePermission(session, ComercialPermission.SUBIR_RECIBO_INSCRIPCION);

  const titular = await queryOne<{ _id: string; contrato: string | null }>(
    `SELECT "_id", "contrato" FROM "PEOPLE" WHERE "_id" = $1`, [params.id]
  );
  if (!titular) throw new NotFoundError('Titular', params.id);
  if (esContratoPrueba(titular.contrato)) {
    throw new ForbiddenError('Contrato de prueba (PRB-): no se puede subir recibo de inscripción.');
  }
  if (!(await isLeerReciboActivo()) && !isAdminRole(session)) {
    throw new ForbiddenError('La lectura de recibos no está habilitada.');
  }

  const body = await req.json();
  const actor = (session?.user?.email as string) || 'desconocido';

  // Varios recibos (2 a 5): se usa lo que ya leyó el formulario o se lee aquí
  // (un fallo de lectura no impide guardar); el monto es el total confirmado.
  if (body?.dosRecibos === true) {
    const archivos = Array.isArray(body?.recibos) ? body.recibos : [];
    const errCant = errorCantidadRecibos(archivos.length);
    if (errCant) throw new ValidationError(errCant);
    if (archivos.some((r: any) => !String(r?.url || '').trim())) throw new ValidationError('Hay un recibo sin archivo.');
    const extraidos = await Promise.all(
      archivos.map((r: any) => (r?.extraido && typeof r.extraido === 'object')
        ? Promise.resolve(r.extraido)
        : extraerReciboDesdeUrl(String(r.url).trim()).catch(() => null)),
    );
    const recibos = archivos.map((r: any, i: number) => ({
      url: String(r.url).trim(), nombre: r?.nombre ?? null, tipo: r?.tipo ?? null, extraido: extraidos[i],
    }));
    const recibo = await guardarReciboInscripcionEnPeople({
      peopleId: titular._id,
      contrato: titular.contrato,
      url: recibos[0].url,
      nombre: recibos[0].nombre,
      tipo: recibos[0].tipo,
      campos: extraidos[0] || {},
      actor,
      dosRecibos: true,
      recibos,
      montoManual: Number(body?.montoManual),
    });
    return successResponse({ recibo, message: 'Recibos de inscripción guardados.' });
  }

  const url = String(body?.url || '').trim();
  if (!url) throw new ValidationError('url del recibo es requerida.');

  // Si la lectura con IA falla (p. ej. OpenAI sin saldo), el recibo se guarda igual
  // sin datos leídos: subir el comprobante nunca se interrumpe por la IA.
  let extraido: any = null;
  let errorLectura: string | null = null;
  try { extraido = await extraerReciboDesdeUrl(url); }
  catch (e: any) { errorLectura = e?.message || String(e); console.warn('[recibo-inscripcion] lectura IA falló, se guarda sin leer:', errorLectura); }
  const recibo = await guardarReciboInscripcionEnPeople({
    peopleId: titular._id,
    contrato: titular.contrato,
    url,
    nombre: body?.nombre ?? null,
    tipo: body?.tipo ?? null,
    campos: extraido || {},
    actor,
  });
  if (errorLectura) {
    return successResponse({ recibo, extraido: null, lecturaFallida: true, errorLectura, message: 'Recibo de inscripción guardado sin lectura automática.' });
  }
  return successResponse({ recibo, extraido, message: 'Recibo de inscripción leído y guardado.' });
});
