import { NextRequest } from 'next/server';
import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission, hasPermission } from '@/lib/api-permissions';
import { AprobacionPermission, PersonPermission } from '@/types/permissions';
import { alcanceComercial } from '@/lib/comercial-scope';
import { libroDeVigencia, libroPapelera } from '@/services/libro-produccion.service';

/**
 * GET /api/postgres/libro-produccion?vigenciaId=
 * Libro de Producción de una vigencia comercial (sin vigenciaId = la actual).
 * Devuelve las vigencias disponibles, la elegida y un registro por contrato con sus
 * beneficiarios. Gate: staff + APROBACION.LIBRO_PRODUCCION.VER.
 * ?papelera=1 → contratos en la Papelera (todas las vigencias); exige además .PAPELERA.
 * Las notas comerciales solo viajan con PERSON.INFO.NOTA_COMERCIAL_VER.
 */
export const GET = handlerWithStaffAuth(async (req: NextRequest, _ctx, session) => {
  await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_VER);
  const sp = new URL(req.url).searchParams;
  const verNotas = await hasPermission(session, PersonPermission.NOTA_COMERCIAL_VER);
  const alcance = await alcanceComercial(session);
  let data: any;
  if (sp.get('papelera') === '1') {
    await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_PAPELERA);
    data = await libroPapelera(alcance);
  } else {
    data = await libroDeVigencia(sp.get('vigenciaId'), alcance);
  }
  if (!verNotas) for (const r of data.registros) r.notas = { total: 0, ultima: null };
  return successResponse(data);
});
