/**
 * Comprime en el NAVEGADOR una grabación de llamada antes de subirla: decodifica el audio,
 * lo pasa a mono 48 kHz y lo codifica en Opus a 24 kbps dentro de un WebM (≈ 180 KB por minuto;
 * una llamada de 10 min queda en < 2 MB). Usa WebCodecs (Chrome / Edge); si el navegador no lo
 * soporta o algo falla, devuelve el archivo original (el servidor admite hasta 25 MB).
 * Client-only.
 */
import { Muxer, ArrayBufferTarget } from 'webm-muxer';
import { GRABACION_MAX_MB } from '@/lib/grabaciones-llamada';

const BITRATE = 24000;
const SAMPLE_RATE = 48000;
const MAX_ORIGINAL_MB = 60; // más que esto no se intenta decodificar en memoria

export interface AudioPreparado {
  file: File;
  comprimido: boolean;
  tamanoOriginal: number;
}

export async function prepararGrabacion(original: File): Promise<AudioPreparado> {
  const tamanoOriginal = original.size;
  const w: any = typeof window !== 'undefined' ? window : null;
  const puedeComprimir = !!(w && w.AudioEncoder && (w.AudioContext || w.webkitAudioContext) && w.OfflineAudioContext && original.size <= MAX_ORIGINAL_MB * 1024 * 1024);

  if (puedeComprimir) {
    try {
      const comprimido = await comprimir(original);
      // Si por algún motivo no redujo, se conserva el original.
      if (comprimido.size < original.size) return { file: comprimido, comprimido: true, tamanoOriginal };
    } catch (e) {
      console.warn('No se pudo comprimir la grabación; se sube tal cual', e);
    }
  }
  if (original.size > GRABACION_MAX_MB * 1024 * 1024) {
    throw new Error(`El audio pesa ${(original.size / 1048576).toFixed(1)} MB y este navegador no puede comprimirlo. Use Chrome o Edge, o un archivo de menos de ${GRABACION_MAX_MB} MB.`);
  }
  return { file: original, comprimido: false, tamanoOriginal };
}

async function comprimir(original: File): Promise<File> {
  const w: any = window;
  const Ctx = w.AudioContext || w.webkitAudioContext;
  const ctx = new Ctx();
  let decodificado: AudioBuffer;
  try {
    decodificado = await ctx.decodeAudioData(await original.arrayBuffer());
  } finally {
    ctx.close?.().catch(() => {});
  }

  // Mono a 48 kHz (el destino de 1 canal mezcla estéreo a mono).
  const frames = Math.ceil(decodificado.duration * SAMPLE_RATE);
  const offline = new w.OfflineAudioContext(1, frames, SAMPLE_RATE);
  const fuente = offline.createBufferSource();
  fuente.buffer = decodificado;
  fuente.connect(offline.destination);
  fuente.start();
  const mono: Float32Array = (await offline.startRendering()).getChannelData(0);

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    audio: { codec: 'A_OPUS', numberOfChannels: 1, sampleRate: SAMPLE_RATE },
  });
  let fallo: any = null;
  const encoder = new w.AudioEncoder({
    output: (chunk: any, meta: any) => { try { muxer.addAudioChunk(chunk, meta); } catch (e) { fallo = e; } },
    error: (e: any) => { fallo = e; },
  });
  encoder.configure({ codec: 'opus', numberOfChannels: 1, sampleRate: SAMPLE_RATE, bitrate: BITRATE });

  const BLOQUE = SAMPLE_RATE; // 1 s por bloque
  for (let i = 0; i < mono.length && !fallo; i += BLOQUE) {
    const datos = mono.subarray(i, Math.min(i + BLOQUE, mono.length));
    const audio = new w.AudioData({
      format: 'f32-planar', sampleRate: SAMPLE_RATE, numberOfFrames: datos.length, numberOfChannels: 1,
      timestamp: Math.round((i / SAMPLE_RATE) * 1e6), data: datos,
    });
    encoder.encode(audio);
    audio.close();
    // Evita acumular una cola enorme en llamadas largas.
    while (encoder.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 5));
  }
  await encoder.flush();
  encoder.close();
  if (fallo) throw fallo;
  muxer.finalize();

  const nombre = original.name.replace(/\.[^.]+$/, '') + '.webm';
  return new File([muxer.target.buffer], nombre, { type: 'audio/webm' });
}
