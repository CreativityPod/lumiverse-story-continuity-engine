// The browser talks only to the ComfyUI instance on this device. Never forward
// Lumiverse credentials, arbitrary graph JSON, chat text or names to the renderer.
export const FLOAT_EMOTIONS = ['none', 'angry', 'disgust', 'fear', 'happy', 'neutral', 'sad', 'surprise'];
export const LIVING_FPS = [10, 12, 15, 20, 25];

// TTS can return MP3, WAV or another browser-decodable format. Use the same
// samples as the Web Audio player, mixed down to mono, signed little-endian PCM.
export function livingCastWav(buffer) {
  const { length, sampleRate, numberOfChannels } = buffer;
  const samples = Array.from({ length: numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const bytes = new DataView(new ArrayBuffer(44 + length * 2));
  const tag = (at, text) => [...text].forEach((c, i) => bytes.setUint8(at + i, c.charCodeAt(0)));
  const u32 = (at, n) => bytes.setUint32(at, n, true);
  const u16 = (at, n) => bytes.setUint16(at, n, true);
  tag(0, 'RIFF'); u32(4, 36 + length * 2); tag(8, 'WAVEfmt '); u32(16, 16);
  u16(20, 1); u16(22, 1); u32(24, sampleRate); u32(28, sampleRate * 2);
  u16(32, 2); u16(34, 16); tag(36, 'data'); u32(40, length * 2);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const channel of samples) sum += channel[i];
    bytes.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(sum * 32768 / numberOfChannels))), true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

async function floatDigest(data) {
  if (!globalThis.crypto?.subtle) throw new Error('Open Lumiverse over HTTPS or localhost to enable portrait caching.');
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export function floatWait(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function floatOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use a local ComfyUI address such as http://127.0.0.1:8188');
  }
  return url.origin;
}

const floatPortrait = /^[a-f0-9]{64}(?: \(\d+\))?\.(png|jpe?g|webp)$/;
// Save the output-relative path so replay does not depend on the job registry.
const livingVideoPath = /^LivingCast\/dialogue\/(livingcast_(?:[0-9a-f]{32}_)?\d+\.mp4)$/;
// Earlier saved timelines refer to files in the old workflow's output directory.
const floatOutput = /^[a-f0-9]{64}_\d+\.mp4$/;
const livingJobId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function livingJobPath(id) {
  if (typeof id !== 'string' || !livingJobId.test(id)) throw new Error('Invalid Living Cast job ID.');
  return '/livingcast/jobs/' + id;
}

export function floatClient(address) {
  const origin = floatOrigin(address);
  function mediaUrl(name, portrait = false) {
    if (typeof name !== 'string') throw new Error('Invalid Living Cast media reference.');
    if (!portrait && name.startsWith('/livingcast/jobs/')) {
      const path = livingJobPath(name.split('/')[3]) + '/video';
      if (name !== path) throw new Error('Invalid Living Cast video URL.');
      return origin + path;
    }
    const output = !portrait && livingVideoPath.exec(name);
    if (!output && !(portrait ? floatPortrait : floatOutput).test(name)) {
      throw new Error('Invalid Living Cast filename.');
    }
    return origin + '/view?' + new URLSearchParams({ filename: output ? output[1] : name,
      subfolder: portrait ? 'LivingCast/portraits' : 'LivingCast/dialogue', type: portrait ? 'input' : 'output' });
  }

  async function request(path, signal, options = {}) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(origin + path, { ...options, credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, timeout]) });
    if (!response.ok) {
      const details = await response.json().catch(() => null);
      if (response.status === 404 && path === '/livingcast/info') {
        throw new Error('Install or update ComfyUI-LivingCast and restart ComfyUI.');
      }
      const reason = typeof details?.error === 'string' ? details.error : '';
      throw new Error(('ComfyUI HTTP ' + response.status + ' ' + reason).trim());
    }
    return response.json();
  }

  async function portrait(file, signal) {
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
    if (!ext || !file.size || file.size > 16 * 1024 * 1024) throw new Error('Choose a PNG, JPEG or WebP up to 16 MB.');
    const hash = await floatDigest(await file.arrayBuffer());
    const form = new FormData();
    form.append('image', file, hash + '.' + ext);
    form.append('type', 'input');
    form.append('subfolder', 'LivingCast/portraits');
    const ref = await request('/upload/image', signal, { method: 'POST', body: form });
    if (ref.type !== 'input' || ref.subfolder !== 'LivingCast/portraits' || !floatPortrait.test(ref.name)
      || !ref.name.startsWith(hash) || !ref.name.endsWith('.' + ext)) throw new Error('Unexpected ComfyUI portrait path.');
    return ref.name;
  }

  let ready = false;
  async function check(signal) {
    ready = false;
    if (!globalThis.crypto?.subtle) throw new Error('Open Lumiverse over HTTPS or localhost.');
    const info = await request('/livingcast/info', signal, { cache: 'no-store' });
    if (info?.render !== true || info.version !== 1) {
      throw new Error('Living Cast needs ComfyUI-LivingCast render API v1.');
    }
    ready = true;
    return info;
  }

  const inFlight = new Map();
  async function render(image, emotion, buffer, signal, onProgress, { fps = 25, cachedOnly = false, onSubmitted } = {}) {
    if (!LIVING_FPS.includes(fps)) throw new Error('Invalid Living Cast frame rate.');
    if (!floatPortrait.test(image) || !FLOAT_EMOTIONS.includes(emotion)) throw new Error('Invalid portrait settings.');
    signal.throwIfAborted();
    const wav = livingCastWav(buffer);
    const hash = await floatDigest(await wav.arrayBuffer());
    const index = 'sce:living:render:v1:' + origin + ':' + JSON.stringify([image, emotion, fps, hash]);
    signal.throwIfAborted();
    const existing = inFlight.get(index);
    if (!cachedOnly && existing && !existing.signal.aborted) return existing.result;
    let cached;
    try { cached = window.localStorage.getItem(index); } catch { /* Optional cache. */ }
    if (cached && (livingVideoPath.test(cached) || cached.startsWith('/livingcast/jobs/'))) {
      // An output may have been removed. Older API versions only return short-lived job URLs.
      try {
        const response = await fetch(mediaUrl(cached), { method: 'HEAD', credentials: 'omit', cache: 'no-store',
          redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
        if (response.ok) return cached;
      } catch { signal.throwIfAborted(); }
      if (!cachedOnly) {
        try { window.localStorage.removeItem(index); } catch { /* Optional cache. */ }
      }
    }

    if (cachedOnly) return null;
    if (!ready) await check(signal);
    signal.throwIfAborted();
    const body = new FormData();
    body.append('portrait', 'LivingCast/portraits/' + image);
    body.append('audio', wav, 'dialogue.wav');
    body.append('emotion', emotion);
    body.append('fps', String(fps));
    // Cast Voices owns the playback clock, volume and saved audio.
    body.append('embed_audio', 'false');
    body.append('keep_uploaded_audio', 'false');
    const job = await request('/livingcast/render', signal, { method: 'POST', body });
    const path = livingJobPath(job?.job_id);
    const result = monitor(path, index, signal, onProgress);
    inFlight.set(index, { signal, result });
    try {
      onSubmitted?.();
      return await result;
    } finally {
      if (inFlight.get(index)?.result === result) inFlight.delete(index);
    }
  }

  async function monitor(path, index, signal, onProgress) {
    let terminal = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        const result = await request(path, signal, { cache: 'no-store' });
        if (result?.status === 'completed') {
          terminal = true;
          if (result.video_url !== path + '/video') throw new Error('Unexpected Living Cast video URL.');
          if (result.video_path !== undefined &&
              (typeof result.video_path !== 'string' || !livingVideoPath.test(result.video_path))) {
            throw new Error('Unexpected Living Cast video path.');
          }
          const clip = result.video_path ?? result.video_url;
          try { window.localStorage.setItem(index, clip); } catch { /* Optional cache. */ }
          return clip;
        }
        if (result?.status === 'failed' || result?.status === 'cancelled') {
          terminal = true;
          throw new Error(result.error || 'Living Cast render ' + result.status + '.');
        }
        if (!['queued', 'running'].includes(result?.status)) throw new Error('Unexpected Living Cast job status.');
        signal.throwIfAborted();
        onProgress?.(result.status, result.progress);
        await floatWait(result.status === 'queued' ? 400 : 200, signal);
      }
    } finally {
      // Stopping playback must not wait for cancellation, or interrupt unrelated ComfyUI jobs.
      if (!terminal) void request(path, AbortSignal.timeout(5000), { method: 'DELETE' }).catch(() => {});
    }
  }
  return { check, portrait, render, mediaUrl, origin };
}
