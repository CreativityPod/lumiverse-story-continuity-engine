// The browser talks only to the ComfyUI instance on this device. Never forward
// Lumiverse credentials, arbitrary graph JSON, chat text or names to the renderer.
export const FLOAT_EMOTIONS = ['none', 'angry', 'disgust', 'fear', 'happy', 'neutral', 'sad', 'surprise'];

export function floatWorkflow(image, audio, emotion, key) {
  return {
    '1': { class_type: 'LoadFloatModels', inputs: { model: 'float.pth' } },
    '3': { class_type: 'LoadImage', inputs: { image } },
    '4': { class_type: 'LoadAudio', inputs: { audio } },
    '12': { class_type: 'DenoResolutionSetup', inputs: {
      image: ['3', 0], mode: 'Preset Ratio', ratio_preset: '2:3', megapixels: 0.5, width: 1024, height: 1024,
      divisible_by: '16', resize_method: 'Center Crop (Fill)', interpolation: 'lanczos', crop_x: 0.5, crop_y: 0.5, crop_zoom: 1,
    } },
    '10': { class_type: 'FloatProcess', inputs: {
      ref_image: ['12', 0], ref_audio: ['4', 0], float_pipe: ['1', 0], a_cfg_scale: 2, r_cfg_scale: 1, e_cfg_scale: 5,
      fps: 25, emotion, crop: true, seed: 982045898717762,
    } },
    // Deliberately omit audio. Cast Voices owns the clock, volume and saved audio.
    '6': { class_type: 'VHS_VideoCombine', inputs: {
      images: ['10', 0], frame_rate: 25, loop_count: 0, filename_prefix: 'LivingCast/dialogue/' + key,
      format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 19, save_metadata: false, trim_to_audio: false,
      pingpong: false, save_output: true,
    } },
  };
}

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
const floatOutput = /^[a-f0-9]{64}_\d+\.mp4$/;
export function floatClient(address) {
  const origin = floatOrigin(address);
  function mediaUrl(name, portrait = false) {
    if (!(portrait ? floatPortrait : floatOutput).test(name)) throw new Error('Invalid Living Cast filename.');
    return origin + '/view?' + new URLSearchParams({ filename: name,
      subfolder: portrait ? 'LivingCast/portraits' : 'LivingCast/dialogue', type: portrait ? 'input' : 'output' });
  }

  async function request(path, signal, options = {}) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(origin + path, { ...options, credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, timeout]) });
    if (!response.ok) {
      const details = await response.json().catch(() => null);
      const node = Object.values(details?.node_errors ?? {})[0];
      const reason = node?.errors?.[0]?.message || details?.error?.message || '';
      throw new Error(('ComfyUI HTTP ' + response.status + ' ' + reason).trim());
    }
    return response.json();
  }

  async function upload(blob, subfolder, filename, signal) {
    const form = new FormData();
    form.append('image', blob, filename);
    form.append('type', 'input');
    form.append('subfolder', subfolder);
    const ref = await request('/upload/image', signal, { method: 'POST', body: form });
    if (ref.type !== 'input' || ref.subfolder !== subfolder || !/^[a-f0-9]{64}(?: \(\d+\))?\.[a-z]+$/.test(ref.name)) {
      throw new Error('Unexpected ComfyUI upload path.');
    }
    return ref.name;
  }

  async function portrait(file, signal) {
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
    if (!ext || !file.size || file.size > 16 * 1024 * 1024) throw new Error('Choose a PNG, JPEG or WebP up to 16 MB.');
    return upload(file, 'LivingCast/portraits', await floatDigest(await file.arrayBuffer()) + '.' + ext, signal);
  }

  async function check(signal) {
    if (!globalThis.crypto?.subtle) throw new Error('Open Lumiverse over HTTPS or localhost.');
    const types = Object.values(floatWorkflow('', '', 'none', '')).map(node => node.class_type);
    const missing = [];
    for (const type of types) {
      const info = await request('/object_info/' + type, signal);
      if (!info[type]) missing.push(type);
    }
    if (missing.length) throw new Error('Missing ComfyUI nodes — ' + missing.join(', '));
  }

  async function render(image, emotion, buffer, signal) {
    if (!floatPortrait.test(image) || !FLOAT_EMOTIONS.includes(emotion)) throw new Error('Invalid portrait settings.');
    const wav = livingCastWav(buffer);
    const hash = await floatDigest(await wav.arrayBuffer());
    const graph = floatWorkflow('LivingCast/portraits/' + image, 'LivingCast/audio/' + hash + '.wav', emotion, '');
    const key = await floatDigest(new TextEncoder().encode(JSON.stringify(graph)));
    const index = 'sce:float:' + origin + ':' + key;
    let filename;
    try { filename = window.localStorage.getItem(index); } catch { /* Can still render. */ }
    if (floatOutput.test(filename) && filename.startsWith(key + '_')) {
      const cached = await fetch(mediaUrl(filename), { method: 'HEAD', credentials: 'omit', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      if (cached.ok) return filename;
    }
    const audio = await upload(wav, 'LivingCast/audio', hash + '.wav', signal);
    const prompt = floatWorkflow(graph['3'].inputs.image, 'LivingCast/audio/' + audio, emotion, key);
    const job = await request('/prompt', signal, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, extra_data: { extra_pnginfo: { workflow: { extra: { VHS_MetadataImage: false } } } } }) });
    if (!job.prompt_id) throw new Error('ComfyUI did not accept the workflow.');
    for (;;) {
      const result = (await request('/history/' + encodeURIComponent(job.prompt_id), signal))[job.prompt_id];
      if (result?.status?.status_str === 'error') throw new Error('FLOAT failed. Check the ComfyUI execution log.');
      if (result?.outputs?.['6'] || result?.status?.completed) {
        const clip = result.outputs?.['6']?.gifs?.find(ref => ref.type === 'output' && ref.subfolder === 'LivingCast/dialogue'
          && floatOutput.test(ref.filename) && ref.filename.startsWith(key + '_'));
        if (!clip) throw new Error('VideoHelperSuite returned no Living Cast MP4.');
        try { window.localStorage.setItem(index, clip.filename); } catch { /* Optional index. */ }
        return clip.filename;
      }
      await floatWait(650, signal);
    }
  }
  return { check, portrait, render, mediaUrl, origin };
}
