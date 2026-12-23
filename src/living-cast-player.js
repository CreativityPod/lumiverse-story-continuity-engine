function livingVideo() {
  const clip = document.createElement('video');
  clip.muted = clip.defaultMuted = clip.playsInline = true;
  clip.preload = 'auto';
  clip.crossOrigin = 'anonymous';
  clip.hidden = true;
  clip.disablePictureInPicture = true;
  clip.setAttribute('aria-hidden', 'true');
  return clip;
}

// A single muted video follows either a Web Audio source during synthesis or
// Lumiverse's <audio> element during saved playback. No independent audio timer.
export function createLivingPlayer(stage, client, notice) {
  let active, frame, owner;
  let video, ahead;
  function matches(turn, card) {
    if (!card || !(turn.videoPath || turn.filename)) return false;
    if (turn.videoPath && turn.origin !== client.origin) return false;
    return turn.image === card.dataset.image && turn.emotion === card.dataset.emotion;
  }
  function preloadSaved(turn) {
    if (turn === ahead?.turn || !turn && !ahead) return;
    if (ahead) {
      ahead.clip.removeAttribute('src');
      ahead.clip.load();
      ahead = null;
    }
    if (!turn || !matches(turn, stage.cards.get(turn.speakerId))) return;
    try {
      const clip = livingVideo();
      clip.src = client.mediaUrl(turn.videoPath ?? turn.filename);
      ahead = { turn, clip };
    } catch { /* A stale reference must not interrupt the current speaker. */ }
  }
  function attach(turn, card) {
    const next = ahead?.turn === turn;
    const clip = next ? ahead.clip : turn.preload ?? livingVideo();
    if (next) ahead = null;
    video = clip;
    clip.onerror = () => {
      if (video !== clip) return;
      clip.hidden = true;
      notice('Clip unavailable. Playing audio with the portrait.');
    };
    clip.onplaying = () => { if (video === clip && !clip.error) clip.hidden = false; };
    card.append(clip);
    if (!clip.hasAttribute('src')) clip.src = client.mediaUrl(turn.videoPath ?? turn.filename);
    if (clip.error) clip.onerror();
  }

  function clear() {
    if (!active) return;
    active.card.removeAttribute('data-speaking');
    active.card.querySelector('small').textContent = 'Idle';
    active = null;
    stage.setSpeaker?.(null);
    if (video) {
      video.onerror = video.onplaying = null;
      video.pause();
      video.hidden = true;
      video.removeAttribute('src');
      video.load();
      video.remove();
      video = null;
    }
  }
  function stop() {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = owner = undefined;
    preloadSaved(null);
    clear();
    stage.setPlaying?.(false);
  }
  function show(turn, time, paused, rate) {
    if (active?.turn !== turn) {
      clear();
      const card = stage.cards.get(turn?.speakerId);
      if (!card) return;
      active = { card, turn };
      card.dataset.speaking = '';
      card.querySelector('small').textContent = 'Speaking';
      stage.setSpeaker?.(card);
    }
    // Audio-first turns can acquire their clip after speech has already started.
    if (active && !video && matches(turn, active.card)) attach(turn, active.card);
    if (!active || !video || video.error || active.failed) return;
    if (video.readyState < 1) return;
    if (paused && !video.paused) video.pause();
    const desired = Math.min(time, Math.max(0, video.duration - 0.04));
    if (!video.seeking && Math.abs(video.currentTime - desired) > 0.085) video.currentTime = desired;
    if (!paused && video.paused && !video.ended && !active.pending) {
      const current = active;
      current.pending = true;
      video.play().catch(() => {
        if (active !== current || current.paused) return;
        current.failed = video.hidden = true;
        notice('Video playback blocked. Continuing with audio.');
      }).finally(() => { current.pending = false; });
    }
    active.paused = paused;
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }
  function follow(source, turns, readClock) {
    stop();
    owner = source;
    stage.setPlaying?.(true);
    const tick = () => {
      if (source !== owner) return;
      try {
        const clock = readClock();
        if (!clock) return stop();
        const index = turns.findIndex(item => clock.time >= item.start && clock.time < item.start + item.duration);
        const turn = turns[index];
        show(turn, clock.time - (turn?.start ?? 0), clock.paused, clock.rate);
        if (turns.length > 1) preloadSaved(stage.preloadNext && index >= 0 ? turns[index + 1] : null);
        frame = window.requestAnimationFrame(tick);
      } catch { stop(); notice('Video unavailable. Continuing with audio.'); }
    };
    tick();
    return () => { if (owner === source) stop(); };
  }
  return { follow, stop, stopReplay(messageId) {
    if (owner?.tagName === 'AUDIO' && (!messageId || owner.dataset.sceLivingMessage === messageId)) stop();
  } };
}

export function livingTimelineKey(chatId, audioId) {
  return 'sce:living:audio:' + JSON.stringify([chatId, audioId]);
}

// Listen in capture phase because HTMLMediaElement play events do not bubble.
// Ignore unrelated audio and bind to the actual immutable attachment returned by SCE.
export function observeLivingReplay(chatId, player, ctx) {
  const onPlay = event => {
    const audio = event.target;
    if (audio.tagName !== 'AUDIO' || !audio.src) return;
    player.stopReplay();
    const url = new URL(audio.src);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/v1/audio/')) return;
    const id = url.pathname.slice('/api/v1/audio/'.length);
    let saved;
    try { saved = JSON.parse(window.localStorage.getItem(livingTimelineKey(chatId, id))); } catch { return; }
    if (!Array.isArray(saved?.turns) || ctx.dom.getMessageId(audio) !== saved.messageId) return;
    const message = ctx.messages.getRecent(200).find(item => item.id === saved.messageId);
    if (message && (message.swipe_id ?? 0) !== saved.swipeId) return;
    const src = audio.src;
    audio.dataset.sceLivingMessage = saved.messageId;
    player.follow(audio, saved.turns, () => {
      if (!audio.isConnected || audio.src !== src || audio.ended) return null;
      return { time: audio.currentTime, rate: audio.playbackRate, paused: audio.paused || audio.seeking || audio.readyState < 3 };
    });
  };
  document.addEventListener('play', onPlay, true);
  return () => document.removeEventListener('play', onPlay, true);
}

// Serialize GPU work independently of the audio clock. Audio-first clips that
// finish after their line are useful for replay, but must never start out of turn.
export function livingPerformance({ chatId, client, portraits, stage, player, signal, notice,
  mode = 'sync', fps = 25, preloadNext = true }) {
  const turns = [];
  const progress = stage.progress ?? stage.status;
  function setProgress(text) { progress.textContent = progress.title = text; }
  let failed = false, elapsed = 0, pending = Promise.resolve();
  let attachment;
  const skip = new AbortController();
  if (stage.skip) {
    stage.skip.textContent = mode === 'audio' ? 'Skip render' : 'Audio now';
    stage.skip.title = mode === 'audio' ? 'Skip rendering' : 'Use audio now';
    stage.skip.setAttribute('aria-label', stage.skip.title);
    stage.skip.onclick = () => skip.abort();
  }
  player.stop();

  function prepare(speakerId, buffer) {
    const turn = { speakerId, duration: buffer.duration, start: 0 };
    pending = pending.then(() => render(turn, buffer));
    return mode === 'audio' ? Promise.resolve(turn) : pending;
  }
  async function render(turn, buffer) {
    const portrait = portraits.get(turn.speakerId);
    if (!portrait || failed || signal.aborted || skip.signal.aborted) return turn;
    if (buffer.duration > 30) {
      notice('Passages over 30 seconds use a still portrait to limit FLOAT memory use.');
      return turn;
    }
    if (stage.skip) stage.skip.hidden = false;
    stage.setRendering?.(true);
    const timeout = AbortSignal.any([signal, skip.signal, AbortSignal.timeout(90000)]);
    setProgress(mode === 'cached' ? '' : 'Preparing ' + portrait.name + '…');
    try {
      Object.assign(turn, { image: portrait.image, emotion: portrait.emotion });
      turn.origin = client.origin;
      const path = await client.render(turn.image, turn.emotion, buffer, timeout, (status, fraction) => {
        if (timeout.aborted) return;
        const percent = Number.isFinite(fraction) ? ' ' + Math.round(fraction * 100) + '%' : '';
        setProgress(status === 'queued' ? 'Queued ' + portrait.name + '…' : 'Rendering ' + portrait.name + percent);
      }, { fps, cachedOnly: mode === 'cached' });
      timeout.throwIfAborted();
      if (!path) return turn;
      turn.videoPath = path;
      if (attachment) persist();
      // The player picks up late clips on its next clock tick. Only preload
      // audio-first turns which have not begun yet.
      if (mode === 'audio' && turns.some(item => item.turn === turn)) return turn;
      const preload = turn.preload = livingVideo();
      if (mode === 'audio') {
        preload.src = client.mediaUrl(path);
        return turn;
      }
      await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          timeout.removeEventListener('abort', finish);
          preload.oncanplay = preload.onerror = null;
          resolve();
        };
        const timer = setTimeout(finish, 2500);
        timeout.addEventListener('abort', finish, { once: true });
        preload.oncanplay = preload.onerror = finish;
        preload.src = client.mediaUrl(turn.videoPath);
      });
      timeout.throwIfAborted();
    } catch (error) {
      if (skip.signal.aborted) {
        delete turn.videoPath;
        delete turn.preload;
        stage.status.textContent = stage.status.title = 'Audio only';
      } else if (!signal.aborted) {
        failed = true;
        notice((timeout.aborted ? 'FLOAT timed out.' : error.message) + ' Continuing with audio.');
      }
    } finally {
      if (!signal.aborted) {
        if (stage.progress || !failed && !skip.signal.aborted) setProgress('');
        if (stage.skip) stage.skip.hidden = true;
        stage.setRendering?.(false);
      }
    }
    return turn;
  }

  function start(turn, context, startTime) {
    if (signal.aborted) return;
    turns.push({ turn, start: elapsed });
    elapsed += turn.duration;
    const finish = player.follow(turn, [turn], () =>
      signal.aborted ? null : { time: context.currentTime - startTime, paused: context.state !== 'running', rate: 1 });
    delete turn.preload;
    return finish;
  }
  function save(message, result) {
    if (signal.aborted || !result?.audio?.id || result.swipe_id !== message.swipe_id || !turns.length) return;
    attachment = { id: result.audio.id, messageId: message.id, swipeId: message.swipe_id };
    persist();
  }
  function persist() {
    const { id, messageId, swipeId } = attachment;
    try {
      const timeline = turns.map(({ turn, start }) => ({ ...turn, start }));
      window.localStorage.setItem(livingTimelineKey(chatId, id),
        JSON.stringify({ messageId, swipeId, turns: timeline }));
    } catch { notice('Audio saved. Browser storage is full, so portrait replay is unavailable.'); }
  }
  return { prepare, start, save, preloadNext };
}
