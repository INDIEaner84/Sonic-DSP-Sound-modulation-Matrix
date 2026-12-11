/* ============================================================================
 * Indieaner Mastering Studio — WAV Codec
 * ----------------------------------------------------------------------------
 * - Encode: WAV 16-bit PCM, 24-bit PCM, 32-bit Float (mit TPDF-Dither
 *   nur bei tatsächlicher Bit-Tiefenreduktion)
 * - Decode: eigener WAV-Parser (PCM 8/16/24/32 + IEEE Float 32/64) —
 *   erhält Sample-Rate und Bit-Depth exakt, ohne Browser-Resampling.
 *   Für MP3/FLAC/OGG wird der Browser-Decoder (decodeAudioData) genutzt
 *   (siehe import.js) — dort kann die Sample-Rate browserabhängig sein.
 * ========================================================================== */

import { quantize, clamp } from './dsp-core.js';

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}
function readString(view, offset, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

/**
 * Kodiert Kanäle als WAV. `bitDepth`: 16 | 24 | 32 (Float).
 * `dither`: TPDF-Dither vor der Quantisierung (nur PCM, nur bei Reduktion).
 * Gibt ein ArrayBuffer zurück.
 */
export function encodeWav(channels, sampleRate, bitDepth = 24, options = {}) {
  const numChannels = channels.length;
  const numSamples = channels[0].length;
  const bytesPerSample = bitDepth === 32 ? 4 : bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 1=PCM, 3=IEEE Float
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  // Arbeitskopien (Dither/Quantisierung verändern die Daten nicht original)
  const work = channels.map((ch) => new Float32Array(ch));
  if (bitDepth === 16 || bitDepth === 24) {
    for (const ch of work) quantize(ch, bitDepth, { dither: options.dither !== false, random: options.random });
  }

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      const v = clamp(work[c][i], -1, 1);
      if (bitDepth === 32) {
        view.setFloat32(offset, v, true);
        offset += 4;
      } else if (bitDepth === 24) {
        const s = Math.round(v * 8388607);
        view.setUint8(offset, s & 0xff);
        view.setUint8(offset + 1, (s >> 8) & 0xff);
        view.setUint8(offset + 2, (s >> 16) & 0xff);
        offset += 3;
      } else {
        view.setInt16(offset, Math.round(v * 32767), true);
        offset += 2;
      }
    }
  }
  return buffer;
}

/**
 * Dekodiert eine WAV-Datei (ArrayBuffer) nativ.
 * Unterstützt PCM 8/16/24/32 und IEEE Float 32/64, Mono/Stereo/Multichannel.
 * Gibt { channels: Float32Array[], sampleRate, bitDepth, format, frameCount }
 * zurück. Wirft bei nicht unterstützten Formaten einen Fehler.
 */
export function decodeWav(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 44) throw new Error('WAV-Datei zu kurz / beschädigt');
  if (readString(view, 0, 4) !== 'RIFF' || readString(view, 8, 4) !== 'WAVE') {
    throw new Error('Kein RIFF/WAVE-Format erkannt');
  }
  let fmt = null;
  let dataOffset = -1, dataSize = 0;
  let offset = 12;
  while (offset + 8 <= arrayBuffer.byteLength) {
    const id = readString(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      const audioFormat = view.getUint16(offset + 8, true);
      const numChannels = view.getUint16(offset + 10, true);
      const sampleRate = view.getUint32(offset + 12, true);
      const bitsPerSample = view.getUint16(offset + 22, true);
      fmt = { audioFormat, numChannels, sampleRate, bitsPerSample };
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2); // Chunks sind wortausgerichtet
  }
  if (!fmt) throw new Error('WAV fmt-Chunk fehlt');
  if (dataOffset < 0) throw new Error('WAV data-Chunk fehlt');

  const { audioFormat, numChannels, sampleRate, bitsPerSample } = fmt;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const frameCount = Math.floor(dataSize / blockAlign);
  const channels = [];
  for (let c = 0; c < numChannels; c++) channels.push(new Float32Array(frameCount));

  const isFloat = audioFormat === 3;
  const isPcm = audioFormat === 1;
  if (!isFloat && !isPcm) {
    throw new Error(`WAV-Audioformat ${audioFormat} nicht unterstützt (nur PCM/Float)`);
  }

  for (let i = 0; i < frameCount; i++) {
    for (let c = 0; c < numChannels; c++) {
      const pos = dataOffset + i * blockAlign + c * bytesPerSample;
      let v;
      if (isFloat) {
        v = bitsPerSample === 64 ? view.getFloat64(pos, true) : view.getFloat32(pos, true);
      } else if (bitsPerSample === 8) {
        v = (view.getUint8(pos) - 128) / 128;
      } else if (bitsPerSample === 16) {
        v = view.getInt16(pos, true) / 32768;
      } else if (bitsPerSample === 24) {
        let s = view.getUint8(pos) | (view.getUint8(pos + 1) << 8) | (view.getUint8(pos + 2) << 16);
        if (s & 0x800000) s -= 0x1000000;
        v = s / 8388608;
      } else if (bitsPerSample === 32) {
        v = view.getInt32(pos, true) / 2147483648;
      } else {
        throw new Error(`Bit-Depth ${bitsPerSample} nicht unterstützt`);
      }
      channels[c][i] = Number.isFinite(v) ? v : 0;
    }
  }

  return {
    channels,
    sampleRate,
    bitDepth: bitsPerSample,
    format: isFloat ? 'WAV Float' : 'WAV PCM',
    frameCount,
  };
}

/** Erkennt das Dateiformat anhand der Magic Bytes. */
export function detectFormat(arrayBuffer) {
  const b = new Uint8Array(arrayBuffer, 0, Math.min(16, arrayBuffer.byteLength));
  const str = (from, len) => String.fromCharCode(...b.subarray(from, from + len));
  if (str(0, 4) === 'RIFF' && str(8, 4) === 'WAVE') return 'WAV';
  if (str(0, 4) === 'fLaC') return 'FLAC';
  if (str(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'MP3';
  if (str(0, 4) === 'OggS') return 'OGG';
  if (str(0, 4) === 'RIFF' && str(8, 4) === 'WEBP') return 'WEBP';
  return 'Unbekannt';
}

/** Dateigröße in lesbarer Form. */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
