/* ============================================================================
 * Indieaner Mastering Studio — Audio Import & Decoding
 * ----------------------------------------------------------------------------
 * Importpfad:
 *   1. WAV → nativer Decoder (wav.js), liefert exakte Bit-Tiefe/Sample-Rate
 *   2. Alles andere (FLAC/MP3/OGG/M4A) → Browser-decodeAudioData, falls
 *      verfügbar. Kein externer Decoder, kein Upload, keine Cloud.
 *
 * Wichtig: decodeAudioData resampled auf die Context-Sample-Rate. Wir
 * erzeugen den Context mit der vom Browser gemeldeten Rate der Datei nicht
 * direkt — deshalb wird das Ergebnis als "decodiert (Browser)" markiert und
 * die tatsächliche Rate aus dem AudioBuffer übernommen.
 *
 * Speicher: es wird eine Float32Array-Kopie pro Kanal erzeugt (für die
 * Verarbeitung). Das Original-File-Bytes-ArrayBuffer wird NICHT behalten,
 * sobald dekodiert wurde (Freigabe für den GC).
 * ========================================================================== */

import { decodeWav, detectFormat, formatBytes } from './wav.js';

/** MIME-/Endungs-basierte Formaterkennung. */
export function extensionOf(name = '') {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}

export function browserDecoderAvailable() {
  return typeof (globalThis.AudioContext || globalThis.webkitAudioContext) === 'function';
}

/**
 * Dekodiert einen File/Blob zu { channels, sampleRate, bitDepth, format, method }.
 * `onProgress(text)` optional.
 */
export async function decodeAudioFile(file, onProgress = () => {}) {
  const name = file.name || 'audio';
  const ext = extensionOf(name);
  const size = file.size;
  onProgress('Datei wird gelesen …');
  const arrayBuffer = await file.arrayBuffer();
  const magic = String(detectFormat(arrayBuffer)).toLowerCase();

  // 1) Nativer WAV-Dekoder — exakte Bit-Tiefe, kein Resampling
  if (magic === 'wav') {
    onProgress('WAV nativ dekodieren …');
    const decoded = decodeWav(arrayBuffer);
    return {
      ...decoded,
      name,
      fileSize: size,
      format: `WAV (${decoded.bitDepth}-bit ${decoded.encoding || 'PCM'})`,
      method: 'nativ (wav.js)',
      extension: ext,
    };
  }

  // 2) Browser-Decoder für komprimierte Formate
  if (!browserDecoderAvailable()) {
    throw new Error(
      `Format „${ext || magic}“ kann in dieser Umgebung nicht dekodiert werden. ` +
      'Der Browser-Audiodecoder (decodeAudioData) ist nicht verfügbar. ' +
      'Bitte als WAV importieren.',
    );
  }
  onProgress(`„${ext || magic}“ über Browser-Decoder dekodieren …`);
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  const ctx = new Ctx();
  let buffer;
  try {
    buffer = await new Promise((resolve, reject) => {
      // decodeAudioData kann Promise oder Callback sein
      const p = ctx.decodeAudioData(arrayBuffer.slice(0), resolve, (e) => reject(e || new Error('decodeAudioData fehlgeschlagen')));
      if (p && typeof p.then === 'function') p.then(resolve).catch(reject);
    });
  } finally {
    if (ctx.close) ctx.close();
  }
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(new Float32Array(buffer.getChannelData(c)));
  return {
    channels,
    sampleRate: buffer.sampleRate,
    bitDepth: null, // aus komprimiertem Format nicht auslesbar — bewusst null statt geraten
    frameCount: buffer.length,
    encoding: 'decoded',
    name,
    fileSize: size,
    format: `${(ext || magic || 'audio').toUpperCase()} (Browser-Decoder)`,
    method: 'decodeAudioData',
    extension: ext,
    note: bitDepthNote(ext),
  };
}

function bitDepthNote(ext) {
  if (ext === 'flac') return 'FLAC ist verlustfrei, Bit-Tiefe wird vom Browser-Decoder nicht gemeldet.';
  if (['mp3', 'ogg', 'm4a', 'aac', 'opus'].includes(ext)) return 'Verlustbehaftetes Format — Bit-Tiefe ist nicht definiert (Decoder liefert Float).';
  return null;
}

/** Formatiert Import-Metadaten für die Anzeige. */
export function describeImport(decoded, file) {
  return {
    name: decoded.name ?? file?.name ?? 'audio',
    format: decoded.format,
    sampleRate: decoded.sampleRate,
    bitDepth: decoded.bitDepth,
    channels: decoded.channels.length,
    frameCount: decoded.frameCount ?? decoded.channels[0]?.length ?? 0,
    durationSec: (decoded.frameCount ?? decoded.channels[0]?.length ?? 0) / decoded.sampleRate,
    fileSize: decoded.fileSize ?? file?.size ?? null,
    fileSizeText: formatBytes(decoded.fileSize ?? file?.size ?? 0),
    method: decoded.method,
    note: decoded.note ?? null,
  };
}

/**
 * Speicherschonender Import für lange Dateien: prüft die erwartete
 * Speicherlast vor dem Dekodieren und liefert eine Warnung, wenn die
 * Datei für den verfügbaren Speicher zu groß ist.
 */
export function estimateMemory(fileSize, durationSec, channelCount) {
  const pcmBytes = durationSec * channelCount * 4; // Float32
  const workBytes = pcmBytes; // eine Arbeitskopie
  const estimate = pcmBytes + workBytes + fileSize;
  return {
    pcmBytes, workBytes, totalBytes: estimate,
    text: formatBytes(estimate),
    warning: estimate > 900 * 1024 * 1024
      ? 'Sehr große Datei: Der Arbeitsspeicher könnte knapp werden. Verarbeitung kann fehlschlagen.'
      : null,
  };
}
