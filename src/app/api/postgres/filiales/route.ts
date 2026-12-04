import { NextRequest } from 'next/server';
import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { queryMany, queryOne } from '@/lib/postgres';
import { filialFijaDeRol } from '@/lib/filial-fija';

/**
 * GET /api/postgres/filiales?plataforma=Chile&asesor=correo@x.com
 * Para Crear Contrato (paso 2): filiales ACTIVAS del país del contrato y la filial
 * registrada del asesor (EQUIPO_COMERCIAL.filial por su correo), si tiene.
 * Solo lectura; el catálogo se administra en Mantenimiento › Filiales.
 * Gate: staff.
 */
export const GET = handlerWithStaffAuth(async (req: NextRequest, _ctx, session) => {
  // ?todas=1 → catálogo completo (Gestión Usuarios: filial de los usuarios comerciales).
  if (new URL(req.url).searchParams.get('todas') === '1') {
    const catalogo = await queryMany<{ nombre: string; plataforma: string }>(
      `SELECT "nombre", "plataforma" FROM "FILIALES" WHERE "activo" = true ORDER BY "plataforma", "nombre"`);
    return successResponse({ catalogo });
  }
  // Cuentas con filial fija por rol (CONTRATO_ONLY → Internacional): sin elección.
  const fija = filialFijaDeRol((session?.user as any)?.role);
  if (fija) return successResponse({ filiales: [fija], filialAsesor: fija, fija });

  const sp = new URL(req.url).searchParams;
  const plataforma = (sp.get('plataforma') || '').trim();
  const asesor = (sp.get('asesor') || '').trim().toLowerCase();

  const filiales = plataforma
    ? (await queryMany<{ nombre: string }>(
        `SELECT "nombre" FROM "FILIALES"
          WHERE "activo" = true AND LOWER(TRIM("plataforma")) = LOWER(TRIM($1))
          ORDER BY "nombre"`, [plataforma])).map((f) => f.nombre)
    : [];
  const eq = asesor
    ? await queryOne<{ filial: string | null; plataforma: string | null }>(
        `SELECT "filial", "plataforma" FROM "EQUIPO_COMERCIAL"
          WHERE LOWER(TRIM("correo")) = $1 AND COALESCE(TRIM("filial"),'') <> '' LIMIT 1`, [asesor])
    : null;

  return successResponse({
    filiales,
    filialAsesor: eq?.filial?.trim() || null,
  });
});
