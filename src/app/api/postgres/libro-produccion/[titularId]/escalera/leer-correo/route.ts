import { NextRequest } from 'next/server';
import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AprobacionPermission } from '@/types/permissions';
import { leerEscaleraCorreo } from '@/services/libro-produccion.service';
import { ValidationError } from '@/lib/errors';

/**
 * POST /api/postgres/libro-produccion/[titularId]/escalera/leer-correo  Body: { texto? , imagen? (data URL) }
 * Lee con IA la "Escala de matrícula" del correo de la matrícula y la PROPONE (no guarda nada).
 * Gate: staff + APROBACION.LIBRO_PRODUCCION.ESCALERA.
 */
/** Deshabilitado por ahora (2026-12-03); ver LEER_CORREO_ACTIVO en AjusteEscaleraModal. */
const LEER_CORREO_ACTIVO = false;

export const POST = handlerWithStaffAuth(async (req: NextRequest, ctx, session) => {
  await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_ESCALERA);
  if (!LEER_CORREO_ACTIVO) throw new ValidationError('«Leer correo» está deshabilitado por ahora.');
  const body = await req.json().catch(() => ({}));
  return successResponse(await leerEscaleraCorreo(ctx.params.titularId, { texto: body?.texto, imagen: body?.imagen }));
});
