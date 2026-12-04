import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission, hasPermission } from '@/lib/api-permissions';
import { AprobacionPermission, PersonPermission } from '@/types/permissions';
import { alcanceComercial } from '@/lib/comercial-scope';
import { registroLibro } from '@/services/libro-produccion.service';

/**
 * GET /api/postgres/libro-produccion/[titularId]
 * Vista detallada de un contrato del Libro de Producción (con su vigencia y semana).
 * Gate: staff + APROBACION.LIBRO_PRODUCCION.VER. Las notas comerciales solo con PERSON.INFO.NOTA_COMERCIAL_VER.
 */
export const GET = handlerWithStaffAuth(async (_req, ctx, session) => {
  await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_VER);
  const r = await registroLibro(ctx.params.titularId, await alcanceComercial(session));
  if (!(await hasPermission(session, PersonPermission.NOTA_COMERCIAL_VER))) r.registro.notas = { total: 0, ultima: null };
  return successResponse(r);
});
