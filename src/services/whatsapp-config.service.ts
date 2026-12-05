import 'server-only';
import { AppConfigRepository } from '@/repositories/config.repository';
import { ValidationError } from '@/lib/errors';

/**
 * Contingencia de canales de WhatsApp (Whapi) — selección de canal POR TIPO DE
 * MENSAJE.
 *
 * La plataforma tiene DOS canales/números en Whapi. Si uno se cae (sesión en
 * estado "QR" = deslogueado), lo que sale por ese número falla. Desde
 * Mantenimiento › Contingencia se elige, **por cada tipo de mensaje**, por cuál
 * canal sale. Se guarda un mapa `tipo → 'A'|'B'` en APP_CONFIG (`whatsapp_canales`,
 * JSON), togglable sin deploy (efecto ≤60s por cache).
 *
 * Defaults = el reparto histórico (antes de la caída del 2026-08-29): los flujos
 * críticos por A (+56 9 5770 3724) y bienvenida/reagendar por B (+56 9 4267 9066).
 */

export type CanalId = 'A' | 'B';

/** Los 2 canales. Los tokens ya viven en git (fallbacks históricos). */
export const WHATSAPP_CANALES: Record<CanalId, {
  token: string; numero: string; channelId: string; nombre: string;
}> = {
  A: { token: 'VSyDX4j7ooAJ7UGOhz8lGplUVDDs2EYj', numero: '+56 9 5770 3724', channelId: 'SPDRMN-67FL6', nombre: 'Coordinador Servicio al usuario' },
  B: { token: 'I1s8u9FihgMttIDRvRDoMpOJB1LzPgtx', numero: '+56 9 4267 9066', channelId: 'DEADPL-QSNG2', nombre: "Let's Go Speak" },
};

export type MessageTipo =
  | 'firma' | 'contrato_pdf' | 'solicitar_firma' | 'password'
  | 'bienvenida_aprobar' | 'masivo' | 'exam_intern' | 'bienvenida' | 'reagendar' | 'kids' | 'recordatorio';

/** Catálogo de tipos de mensaje configurables + su canal por defecto. */
export const MESSAGE_TIPOS: { key: MessageTipo; label: string; descripcion: string; default: CanalId }[] = [
  { key: 'firma',              label: 'OTP de firma del contrato', descripcion: 'Código para firmar el consentimiento', default: 'A' },
  { key: 'contrato_pdf',       label: 'PDF del contrato',          descripcion: 'Envío del contrato en PDF',            default: 'A' },
  { key: 'solicitar_firma',    label: 'Solicitar firma',           descripcion: 'Aviso "tu contrato ya está listo"',    default: 'A' },
  { key: 'password',           label: 'OTP recuperar contraseña',  descripcion: 'Código para restablecer la clave',     default: 'A' },
  { key: 'bienvenida_aprobar', label: 'Bienvenida al aprobar',     descripcion: 'Link de registro al aprobar beneficiario', default: 'B' },
  { key: 'masivo',             label: 'Envío masivo',              descripcion: 'Mensajería masiva por plantilla',      default: 'B' },
  { key: 'exam_intern',        label: 'Exam. Internacional',       descripcion: 'Confirmación de examen internacional', default: 'B' },
  { key: 'bienvenida',         label: 'Mensaje de Bienvenida',     descripcion: 'Bienvenida / crear solo perfil',       default: 'B' },
  { key: 'reagendar',          label: 'Reagendar',                 descripcion: 'Reagendar clase',                      default: 'B' },
  { key: 'recordatorio',       label: 'Recordatorio Welcome',      descripcion: 'Aviso automático 2 h antes de la Sesión de Bienvenida', default: 'A' },
  { key: 'kids',              label: 'Mensajes de KIDS',          descripcion: 'Todo lo que envía la plataforma KIDS2026 (enlaces de perfil, claves, avisos)', default: 'B' },
];

const KEY = 'whatsapp_canales';
/** Tipos APAGADOS (JSON array de keys). Ausente = todos encendidos. */
const KEY_OFF = 'whatsapp_tipos_desactivados';
const DEFAULT_MAP = Object.fromEntries(MESSAGE_TIPOS.map(t => [t.key, t.default])) as Record<MessageTipo, CanalId>;
const TTL_MS = 60_000;
let cache: { value: Record<MessageTipo, CanalId>; expires: number } | null = null;
let cacheOff: { value: Set<MessageTipo>; expires: number } | null = null;

/** Error al intentar enviar un tipo de mensaje apagado en Contingencia. */
export class MensajeDesactivadoError extends ValidationError {
  constructor(tipo: MessageTipo) {
    const label = MESSAGE_TIPOS.find(t => t.key === tipo)?.label || tipo;
    super(`El envío de WhatsApp «${label}» está desactivado (Mantenimiento › Contingencia WhatsApp).`);
  }
}

async function readOff(): Promise<Set<MessageTipo>> {
  const now = Date.now();
  if (cacheOff && cacheOff.expires > now) return cacheOff.value;
  const off = new Set<MessageTipo>();
  try {
    const row = await AppConfigRepository.get(KEY_OFF);
    const parsed = row?.value ? JSON.parse(row.value) : [];
    if (Array.isArray(parsed)) {
      for (const k of parsed) if (MESSAGE_TIPOS.some(t => t.key === k)) off.add(k);
    }
  } catch { /* ante error de BD/parseo: todos encendidos */ }
  cacheOff = { value: off, expires: now + TTL_MS };
  return off;
}

async function readMap(): Promise<Record<MessageTipo, CanalId>> {
  const now = Date.now();
  if (cache && cache.expires > now) return cache.value;
  const map: Record<MessageTipo, CanalId> = { ...DEFAULT_MAP };
  try {
    const row = await AppConfigRepository.get(KEY);
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      for (const t of MESSAGE_TIPOS) {
        if (parsed?.[t.key] === 'A' || parsed?.[t.key] === 'B') map[t.key] = parsed[t.key];
      }
    }
  } catch { /* ante error de BD/parseo, defaults resilientes */ }
  cache = { value: map, expires: now + TTL_MS };
  return map;
}

async function checkHealth(canal: CanalId): Promise<{ conectado: boolean; estado: string; numeroDetectado: string | null }> {
  try {
    const r = await fetch('https://gate.whapi.cloud/health?wakeup=false', {
      headers: { authorization: `Bearer ${WHATSAPP_CANALES[canal].token}` },
      signal: AbortSignal.timeout(15000),
    });
    const j: any = await r.json().catch(() => ({}));
    const code = j?.status?.code;
    const text = j?.status?.text || (r.ok ? 'UNKNOWN' : `HTTP ${r.status}`);
    return { conectado: code === 4, estado: String(text), numeroDetectado: j?.user?.id ?? null };
  } catch {
    return { conectado: false, estado: 'ERROR', numeroDetectado: null };
  }
}

export interface CanalEstado {
  id: CanalId; numero: string; channelId: string; nombre: string;
  conectado: boolean; estado: string; numeroDetectado: string | null;
}

export const whatsappConfigService = {
  /** Canal configurado para un tipo de mensaje. Cache 60s. */
  async getCanalDeTipo(tipo: MessageTipo): Promise<CanalId> {
    const map = await readMap();
    return map[tipo] ?? DEFAULT_MAP[tipo] ?? 'A';
  },

  /** ¿El tipo de mensaje está encendido? Cache 60s. */
  async isTipoActivo(tipo: MessageTipo): Promise<boolean> {
    return !(await readOff()).has(tipo);
  },

  /**
   * Token del canal del tipo indicado — lo usan TODOS los puntos de envío. Si el tipo
   * está apagado lanza MensajeDesactivadoError: así el interruptor aplica en todos lados.
   */
  async getActiveToken(tipo?: MessageTipo): Promise<string> {
    if (tipo && !(await this.isTipoActivo(tipo))) throw new MensajeDesactivadoError(tipo);
    const canal: CanalId = tipo ? await this.getCanalDeTipo(tipo) : 'A';
    return WHATSAPP_CANALES[canal].token;
  },

  /** Enciende o apaga UN tipo de mensaje (admin). Invalida cache. */
  async setTipoActivo(tipo: string, activo: boolean, actor: string): Promise<MessageTipo[]> {
    if (!MESSAGE_TIPOS.some(t => t.key === tipo)) throw new ValidationError(`Tipo de mensaje inválido: ${tipo}`);
    cacheOff = null;
    const off = new Set(await readOff());
    if (activo) off.delete(tipo as MessageTipo); else off.add(tipo as MessageTipo);
    const lista = [...off];
    await AppConfigRepository.set(KEY_OFF, JSON.stringify(lista), '#ffffff', actor);
    cacheOff = null;
    return lista;
  },

  /** Cambia el canal de UN tipo (admin). Invalida cache. Devuelve el mapa nuevo. */
  async setCanalDeTipo(tipo: string, canal: string, actor: string): Promise<Record<MessageTipo, CanalId>> {
    if (!MESSAGE_TIPOS.some(t => t.key === tipo)) throw new ValidationError(`Tipo de mensaje inválido: ${tipo}`);
    if (canal !== 'A' && canal !== 'B') throw new ValidationError(`Canal inválido: ${canal} (debe ser 'A' o 'B')`);
    const map = await readMap();
    const next = { ...map, [tipo as MessageTipo]: canal as CanalId };
    await AppConfigRepository.set(KEY, JSON.stringify(next), '#ffffff', actor);
    cache = null;
    return next;
  },

  /**
   * El canal por el que sale lo de KIDS2026 (tipo 'kids'), con su estado en vivo y el
   * token: KIDS lo pide con la clave de servicio para enviar por el número que
   * Contingencia le haya asignado. NO se expone fuera de /api/kids-sync.
   */
  async getCanalKids(): Promise<{
    canal: CanalId; numero: string; nombre: string; token: string;
    conectado: boolean; estado: string;
  }> {
    if (!(await this.isTipoActivo('kids'))) throw new MensajeDesactivadoError('kids');
    const canal = await this.getCanalDeTipo('kids');
    const h = await checkHealth(canal);
    const c = WHATSAPP_CANALES[canal];
    return { canal, numero: c.numero, nombre: c.nombre, token: c.token, conectado: h.conectado, estado: h.estado };
  },

  /** Estado en vivo de ambos canales + el canal asignado a cada tipo. Sin tokens. */
  async getEstado(): Promise<{
    canales: CanalEstado[];
    tipos: { key: MessageTipo; label: string; descripcion: string; canal: CanalId; activo: boolean }[];
  }> {
    cacheOff = null;
    const [map, off, hA, hB] = await Promise.all([readMap(), readOff(), checkHealth('A'), checkHealth('B')]);
    const canales: CanalEstado[] = (['A', 'B'] as CanalId[]).map(id => ({
      id, numero: WHATSAPP_CANALES[id].numero, channelId: WHATSAPP_CANALES[id].channelId,
      nombre: WHATSAPP_CANALES[id].nombre, ...(id === 'A' ? hA : hB),
    }));
    const tipos = MESSAGE_TIPOS.map(t => ({ key: t.key, label: t.label, descripcion: t.descripcion, canal: map[t.key], activo: !off.has(t.key) }));
    return { canales, tipos };
  },
};
