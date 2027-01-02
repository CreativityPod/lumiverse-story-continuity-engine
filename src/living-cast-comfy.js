import { castVoiceWav } from './cast-voice-audio.js';

// The browser talks directly to the selected local or LAN ComfyUI. Never forward
// Lumiverse credentials, arbitrary graph JSON, chat text or names to the renderer.
export const FLOAT_EMOTIONS = ['none', 'angry', 'disgust', 'fear', 'happy', 'neutral', 'sad', 'surprise'];
export const LIVING_FPS = [10, 12, 15, 20, 25];
export const livingCastWav = castVoiceWav;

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

const floatLoopback = new Set(['localhost', '127.0.0.1', '[::1]']);

// HTTP(S) URL parsing normalizes IPv4 literals to four decimal octets.
// Check the full hostname so a domain beginning with a private IP cannot pass.
function privateFloatIPv4(hostname) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false;
  const [first, second] = hostname.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

export function floatOrigin(value) {
  let url;
  try { url = new URL(value); } catch { /* Show the same guidance for malformed addresses. */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)
    || (!floatLoopback.has(url.hostname) && !privateFloatIPv4(url.hostname))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter an HTTP or HTTPS URL for localhost or a private LAN IP address, with an optional port and no path.');
  }
  return url.origin;
}

const comfyApi = '/api';
const livingApi = comfyApi + '/livingcast';
const floatPortrait = /^[a-f0-9]{64}(?: \(\d+\))?\.(png|jpe?g|webp)$/;
// Save the output-relative path so replay does not depend on the job registry.
const livingVideoPath = /^LivingCast\/dialogue\/(livingcast_(?:[0-9a-f]{32}_)?\d+\.mp4)$/;
// Earlier saved timelines refer to files in the old workflow's output directory.
const floatOutput = /^[a-f0-9]{64}_\d+\.mp4$/;
const livingJobId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
// Accept job video references saved before ComfyUI deprecated unprefixed URLs.
const livingJobVideo = /^(?:\/api)?\/livingcast\/jobs\/([^/]+)\/video$/;
function livingJobPath(id) {
  if (typeof id !== 'string' || !livingJobId.test(id)) throw new Error('Invalid Living Cast job ID.');
  return livingApi + '/jobs/' + id;
}

export function floatClient(address) {
  const origin = floatOrigin(address);
  function mediaUrl(name, portrait = false) {
    if (typeof name !== 'string') throw new Error('Invalid Living Cast media reference.');
    const jobVideo = !portrait && livingJobVideo.exec(name);
    if (jobVideo) return origin + livingJobPath(jobVideo[1]) + '/video';
    const output = !portrait && livingVideoPath.exec(name);
    if (!output && !(portrait ? floatPortrait : floatOutput).test(name)) {
      throw new Error('Invalid Living Cast filename.');
    }
    return origin + comfyApi + '/view?' + new URLSearchParams({ filename: output ? output[1] : name,
      subfolder: portrait ? 'LivingCast/portraits' : 'LivingCast/dialogue', type: portrait ? 'input' : 'output' });
  }

  async function request(path, signal, options = {}) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(origin + path, { ...options, credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, timeout]) });
    if (!response.ok) {
      const details = await response.json().catch(() => null);
      if (response.status === 404 && (path === livingApi + '/info' || path === livingApi + '/portraits')) {
        throw new Error('Install or update ComfyUI-LivingCast in ComfyUI Manager and restart ComfyUI.');
      }
      const reason = typeof details?.error === 'string' ? details.error : '';
      throw new Error(('ComfyUI HTTP ' + response.status + ' ' + reason).trim());
    }
    return response.json();
  }

  async function savedPortraits(signal) {
    const result = await request(livingApi + '/portraits', signal, { cache: 'no-store' });
    if (!Array.isArray(result?.portraits) || !result.portraits.every(name => typeof name === 'string' && floatPortrait.test(name))) {
      throw new Error('Unexpected ComfyUI portrait list.');
    }
    return result.portraits;
  }

  async function expressionPresets(signal) {
    const info = await check(signal);
    if (info.expression !== true) throw new Error('Update ComfyUI-LivingCast and restart ComfyUI to use expressions.');
    const catalog = await request(livingApi + '/expressions', signal, { cache: 'no-store' });
    const file = catalog?.default_preset_file;
    const names = catalog?.presets?.[file];
    if (typeof file !== 'string' || !/^[^/\\]+\.json$/.test(file) || !Array.isArray(names) || !names.length ||
        !names.every(name => typeof name === 'string' && name.trim())) {
      throw new Error('Unexpected Living Cast expression presets.');
    }
    return { file, names };
  }

  // Accept only a default-library still belonging to this exact source. Rebuild
  // the view URL here, including when restoring settings from browser storage.
  function expressionUrl(image, still) {
    const folder = 'LivingCast/expressions/' + image.slice(0, image.lastIndexOf('.'));
    const filename = typeof still?.path === 'string' && still.path.split('/').at(-1);
    if (!floatPortrait.test(image) || still?.source !== image || !filename ||
        still.path !== folder + '/' + filename || !/^[a-z0-9]+(?:-[a-z0-9]+)*-100\.jpg$/.test(filename) ||
        typeof still.version !== 'string' || !/^[a-f0-9]{64}$/.test(still.version)) {
      throw new Error('Unexpected Living Cast expression path.');
    }
    return origin + comfyApi + '/view?' + new URLSearchParams({ type: 'output', subfolder: folder,
      filename, v: still.version });
  }

  async function expression(image, presets, name, signal, onProgress) {
    if (!floatPortrait.test(image) || !presets.names.includes(name)) throw new Error('Invalid expression selection.');
    const body = JSON.stringify({ portrait: 'LivingCast/portraits/' + image, preset_file: presets.file,
      expression: name, intensity: 1, overwrite: false });
    const job = await request(livingApi + '/expression', signal, { method: 'POST', body,
      headers: { 'Content-Type': 'application/json' } });
    const result = await monitor(livingJobPath(job?.job_id), signal, onProgress);
    if (result.expression !== name || result.preset_file !== presets.file || result.intensity !== 1 ||
        result.output_png !== false || typeof result.image_url !== 'string' || !result.image_url.startsWith('/api/view?')) {
      throw new Error('Unexpected Living Cast expression result.');
    }
    const url = new URL(result.image_url, origin);
    const still = { source: image, file: presets.file, name, intensity: 1, path: result.image_path,
      version: url.searchParams.get('v') };
    const expected = new URL(expressionUrl(image, still));
    url.searchParams.sort();
    expected.searchParams.sort();
    if (url.href !== expected.href) throw new Error('Unexpected Living Cast expression URL.');
    return still;
  }

  async function portrait(file, signal) {
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
    if (!ext || !file.size || file.size > 16 * 1024 * 1024) throw new Error('Choose a PNG, JPEG or WebP up to 16 MB.');
    const hash = await floatDigest(await file.arrayBuffer());
    const form = new FormData();
    form.append('image', file, hash + '.' + ext);
    form.append('type', 'input');
    form.append('subfolder', 'LivingCast/portraits');
    const ref = await request(comfyApi + '/upload/image', signal, { method: 'POST', body: form });
    if (ref.type !== 'input' || ref.subfolder !== 'LivingCast/portraits' || !floatPortrait.test(ref.name)
      || !ref.name.startsWith(hash) || !ref.name.endsWith('.' + ext)) throw new Error('Unexpected ComfyUI portrait path.');
    return ref.name;
  }

  let ready = false;
  async function check(signal) {
    ready = false;
    if (!globalThis.crypto?.subtle) throw new Error('Open Lumiverse over HTTPS or localhost.');
    const info = await request(livingApi + '/info', signal, { cache: 'no-store' });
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
    if (cached && (livingVideoPath.test(cached) || livingJobVideo.test(cached))) {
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
    const job = await request(livingApi + '/render', signal, { method: 'POST', body });
    const path = livingJobPath(job?.job_id);
    const result = monitor(path, signal, onProgress).then(result => {
      const videoUrl = path + '/video';
      if (result.video_url !== videoUrl && result.video_url !== videoUrl.slice(comfyApi.length)) {
        throw new Error('Unexpected Living Cast video URL.');
      }
      if (result.video_path !== undefined &&
          (typeof result.video_path !== 'string' || !livingVideoPath.test(result.video_path))) {
        throw new Error('Unexpected Living Cast video path.');
      }
      const clip = result.video_path ?? videoUrl;
      try { window.localStorage.setItem(index, clip); } catch { /* Optional cache. */ }
      return clip;
    });
    inFlight.set(index, { signal, result });
    try {
      onSubmitted?.();
      return await result;
    } finally {
      if (inFlight.get(index)?.result === result) inFlight.delete(index);
    }
  }

  async function monitor(path, signal, onProgress) {
    let terminal = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        const result = await request(path, signal, { cache: 'no-store' });
        if (result?.status === 'completed') {
          terminal = true;
          return result;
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
  return { check, portrait, savedPortraits, render, mediaUrl, expressionPresets, expression, expressionUrl,
    origin, loopback: floatLoopback.has(new URL(origin).hostname) };
}
