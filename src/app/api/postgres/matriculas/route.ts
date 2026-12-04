import 'server-only';
import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ComercialPermission } from '@/types/permissions';
import { query } from '@/lib/postgres';
import { alcanceComercial, enAlcance } from '@/lib/comercial-scope';

/**
 * GET /api/postgres/matriculas
 *
 * Lista TODOS los contratos (titulares) para el módulo Matrículas, con un campo
 * calculado `categoria` (estado de aprobación) para filtrar en el cliente:
 *   Aprobados / Rechazado / Pendiente / En revisión / Firmado sin aprobar / Sin firmar.
 * Incluye `asesorAsignado` (nombre del asesor), `jefeGrupo` (el Líder; hoy solo
 * viene en los contratos cargados del Libro de Producción) y `numBeneficiarios` (para el modal
 * de borrado). Excluye PRB-. Gateado por COMERCIAL.MATRICULAS.VER.
 */
export const GET = handlerWithStaffAuth(async (_req, _ctx, session) => {
  await requirePermission(session, ComercialPermission.MATRICULAS_VER);

  const result = await query(
    `SELECT p."_id", p."primerNombre", p."segundoNombre", p."primerApellido", p."segundoApellido",
            p."numeroId", p."contrato", p."celular", p."email", p."plataforma",
            p."aprobacion", p."estado", p."estadoInactivo", p."hashConsentimiento",
            p."asesorAsignado", p."asesor", p."_createdDate", p."fechaIngreso", p."jefeGrupo",
            p."filial", p."asesorCreadorContrato", p."fullExecutive", p."gerente", p."gerenteDivision",
            p."salesManager", p."directorZona", p."directorInternacional",
            COALESCE(bc."n", 0) AS "numBeneficiarios",
            CASE
              WHEN p."aprobacion" = 'Aprobado'      THEN 'Aprobados'
              WHEN p."aprobacion" = 'Rechazado'     THEN 'Rechazado'
              WHEN p."aprobacion" = 'Pendiente'     THEN 'Pendiente'
              WHEN p."aprobacion" = 'En revisión'   THEN 'En revisión'
              WHEN COALESCE(p."hashConsentimiento",'') <> '' AND COALESCE(p."aprobacion",'') = '' THEN 'Firmado sin aprobar'
              WHEN COALESCE(p."hashConsentimiento",'') =  '' AND COALESCE(p."aprobacion",'') = '' THEN 'Sin firmar'
              ELSE COALESCE(NULLIF(p."aprobacion",''), 'Otro')
            END AS "categoria"
     FROM "PEOPLE" p
     LEFT JOIN (
       SELECT "contrato", COUNT(*) FILTER (WHERE "tipoUsuario" <> 'TITULAR')::int AS "n"
       FROM "PEOPLE" WHERE COALESCE("contrato",'') <> '' GROUP BY "contrato"
     ) bc ON bc."contrato" = p."contrato"
     WHERE p."tipoUsuario" = 'TITULAR'
       AND COALESCE(p."contrato",'') NOT LIKE 'PRB-%'
     ORDER BY p."_createdDate" DESC`
  );

  // COMERCIAL_LIDER: solo su filial y su escala (lib/comercial-scope).
  const alcance = await alcanceComercial(session);
  const rows = alcance ? result.rows.filter((r: any) => enAlcance(alcance, r)) : result.rows;
  return successResponse({
    matriculas: rows, count: rows.length,
    ...(alcance ? { alcance: { filiales: alcance.filiales } } : {}),
  });
});
