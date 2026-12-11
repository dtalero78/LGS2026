import { NextRequest } from 'next/server';
import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { requireAnyPermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { AdministracionPermission } from '@/types/permissions';
import {
  agregarAjuste, marcarHorasOk, devolverFactura, verificar, registrarPago, reabrir, marcarBono, type Actor,
} from '@/services/liq-flujo.service';

/**
 * POST /api/postgres/administracion/cortes/accion
 * Body: { accion, advisorId, programa: 'LGS'|'KIDS', periodo: 'YYYY-MM', corte: 'MES'|'Q1'|'Q2', ...datos }
 *   AJUSTE    (AJUSTAR)          { alcance, semanaInicio?, concepto, horas, motivo }
 *   HORAS_OK  (HORAS_OK)         { ok: boolean }
 *   DEVOLVER  (FACTURA_DEVOLVER) { comentario }
 *   VERIFICAR (VERIFICAR)
 *   PAGAR     (REGISTRAR_PAGO)   { fecha, referencia }
 *   REABRIR   (solo SUPER_ADMIN) { motivo }
 *   BONO      (BONO)             { dar: boolean }  (periodo = mes en que se marca; sin corte)
 */
export const POST = handlerWithStaffAuth(async (req: NextRequest, _ctx, session) => {
  const b = await req.json().catch(() => ({}));
  const u = (session?.user as any) || {};
  const actor: Actor = { email: u.email || 'desconocido', nombre: u.name || null, rol: u.role || '' };
  const base = { advisorId: String(b.advisorId || ''), programa: b.programa === 'KIDS' ? 'KIDS' as const : 'LGS' as const, periodo: String(b.periodo || ''), corte: b.corte };
  if (!base.advisorId) throw new ValidationError('Falta el advisor.');
  switch (b.accion) {
    case 'AJUSTE':
      await requireAnyPermission(session, [AdministracionPermission.AJUSTAR, AdministracionPermission.DETALLE_EDITAR]);
      return successResponse({ id: await agregarAjuste({ ...base, alcance: b.alcance, semanaInicio: b.semanaInicio, concepto: b.concepto, horas: b.horas, motivo: b.motivo }, actor) });
    case 'HORAS_OK':
      await requireAnyPermission(session, [AdministracionPermission.HORAS_OK, AdministracionPermission.DETALLE_EDITAR]);
      await marcarHorasOk({ ...base, ok: b.ok !== false }, actor);
      break;
    case 'BONO':
      await requireAnyPermission(session, [AdministracionPermission.BONO, AdministracionPermission.DETALLE_EDITAR]);
      await marcarBono({ advisorId: base.advisorId, periodo: base.periodo, dar: b.dar === true }, actor);
      break;
    case 'DEVOLVER':
      await requireAnyPermission(session, [AdministracionPermission.FACTURA_DEVOLVER, AdministracionPermission.CONSOLIDADO_EDITAR]);
      await devolverFactura({ ...base, comentario: b.comentario }, actor);
      break;
    case 'VERIFICAR':
      await requireAnyPermission(session, [AdministracionPermission.VERIFICAR, AdministracionPermission.CONSOLIDADO_EDITAR]);
      await verificar(base, actor);
      break;
    case 'PAGAR':
      await requireAnyPermission(session, [AdministracionPermission.REGISTRAR_PAGO, AdministracionPermission.CONSOLIDADO_EDITAR]);
      await registrarPago({ ...base, fecha: b.fecha, referencia: b.referencia }, actor);
      break;
    case 'REABRIR':
      await reabrir({ ...base, motivo: b.motivo }, actor); // valida SUPER_ADMIN dentro
      break;
    default:
      throw new ValidationError('Acción desconocida.');
  }
  return successResponse({ ok: true });
});
