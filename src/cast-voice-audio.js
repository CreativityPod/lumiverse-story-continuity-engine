// Saved message players and portrait replay share the same Lumiverse URLs.
export function castAttachmentId(audio) {
  if (audio.tagName !== 'AUDIO' || !audio.src) return null;
  let url;
  try { url = new URL(audio.src); } catch { return null; }
  if (url.origin !== window.location.origin) return null;
  return url.pathname.match(/^\/api\/v1\/audio\/([^/]+)$/)?.[1] ?? null;
}

// Web Audio decodes all speakers at the playback context's sample rate.
// Rendering and saving share the same immutable PCM copy of each decoded clip.
const castWavs = new WeakMap();

function writeCastWavHeader(bytes, sampleRate, length) {
  const tag = (at, text) => [...text].forEach((c, i) => bytes.setUint8(at + i, c.charCodeAt(0)));
  const u32 = (at, n) => bytes.setUint32(at, n, true);
  const u16 = (at, n) => bytes.setUint16(at, n, true);
  tag(0, 'RIFF'); u32(4, 36 + length * 2); tag(8, 'WAVEfmt '); u32(16, 16);
  u16(20, 1); u16(22, 1); u32(24, sampleRate); u32(28, sampleRate * 2);
  u16(32, 2); u16(34, 16); tag(36, 'data'); u32(40, length * 2);
}

export function castVoiceWav(buffer) {
  const existing = castWavs.get(buffer);
  if (existing) return existing;
  const { length, sampleRate, numberOfChannels } = buffer;
  const samples = Array.from({ length: numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const bytes = new DataView(new ArrayBuffer(44 + length * 2));
  writeCastWavHeader(bytes, sampleRate, length);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const channel of samples) sum += channel[i];
    bytes.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(sum * 32768 / numberOfChannels))), true);
  }
  const wav = new Blob([bytes], { type: 'audio/wav' });
  castWavs.set(buffer, wav);
  return wav;
}

// Hosts without FFmpeg can store a single WAV unchanged. Only join files
// produced above, whose headers and mono sample format are known.
export function joinCastWavs(parts, sampleRate) {
  const data = parts.map(part => part.slice(44));
  const length = data.reduce((sum, part) => sum + part.size, 0) / 2;
  if (length * 2 + 36 > 0xffffffff) throw new Error('Recording too long for a single WAV.');
  const header = new DataView(new ArrayBuffer(44));
  writeCastWavHeader(header, sampleRate, length);
  return new Blob([header, ...data], { type: 'audio/wav' });
}
