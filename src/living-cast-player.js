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
  let video;
  function attach(turn, card) {
    const clip = turn.preload ?? livingVideo();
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
    clear();
  }
  function show(turn, time, paused, rate) {
    if (active?.turn !== turn) {
      clear();
      const card = stage.cards.get(turn?.speakerId);
      if (!card) return;
      active = { card, turn };
      const gallery = card.parentElement;
      if (gallery && gallery.scrollHeight > gallery.clientHeight) {
        const bounds = card.getBoundingClientRect(), viewport = gallery.getBoundingClientRect();
        if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) gallery.scrollTop += bounds.top - viewport.top - 3;
      }
      card.dataset.speaking = '';
      card.querySelector('small').textContent = 'Speaking';
      // Old saved timelines contain a filename. New job paths belong to one server only.
      if (turn.videoPath ? turn.origin !== client.origin : !turn.filename) return;
      if (turn.image !== card.dataset.image || turn.emotion !== card.dataset.emotion) return;
      attach(turn, card);
    }
    if (!active || !video || video.error || active.failed) return;
    if (paused && !video.paused) video.pause();
    const desired = Math.min(time, Math.max(0, video.duration - 0.04));
    if (video.readyState >= 1 && !video.seeking && Math.abs(video.currentTime - desired) > 0.085) video.currentTime = desired;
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
    const tick = () => {
      if (source !== owner) return;
      try {
        const clock = readClock();
        if (!clock) return stop();
        const turn = turns.find(item => clock.time >= item.start && clock.time < item.start + item.duration);
        show(turn, clock.time - (turn?.start ?? 0), clock.paused, clock.rate);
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

// Each message has at most one foreground and one look-ahead segment. Bound
// render latency and stop queueing for this message after a connection failure.
export function livingPerformance({ chatId, client, portraits, stage, player, signal, notice }) {
  const turns = [];
  let failed = false, elapsed = 0, pending = Promise.resolve();
  const skip = new AbortController();
  if (stage.skip) stage.skip.onclick = () => skip.abort();
  player.stop();

  function prepare(speakerId, buffer) {
    // Decode and synthesize ahead, but don't submit competing FLOAT jobs.
    pending = pending.then(() => render(speakerId, buffer));
    return pending;
  }
  async function render(speakerId, buffer) {
    const turn = { speakerId, duration: buffer.duration };
    const portrait = portraits.get(speakerId);
    if (!portrait || failed || signal.aborted || skip.signal.aborted) return turn;
    if (buffer.duration > 30) {
      notice('Passages over 30 seconds use a still portrait to limit FLOAT memory use.');
      return turn;
    }
    if (stage.skip) stage.skip.hidden = false;
    const timeout = AbortSignal.any([signal, skip.signal, AbortSignal.timeout(90000)]);
    stage.status.textContent = 'Preparing ' + portrait.name + '…';
    try {
      Object.assign(turn, { image: portrait.image, emotion: portrait.emotion });
      turn.origin = client.origin;
      turn.videoPath = await client.render(turn.image, turn.emotion, buffer, timeout, (status, progress) => {
        if (timeout.aborted) return;
        const percent = Number.isFinite(progress) ? ' ' + Math.round(progress * 100) + '%' : '';
        stage.status.textContent = status === 'queued' ? 'Queued ' + portrait.name + '…' : 'Rendering ' + portrait.name + percent;
      });
      timeout.throwIfAborted();
      const preload = turn.preload = livingVideo();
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
      stage.status.textContent = '';
    } catch (error) {
      if (skip.signal.aborted) {
        delete turn.videoPath;
        delete turn.preload;
        stage.status.textContent = 'Audio only';
      } else if (!signal.aborted) {
        failed = true;
        notice((timeout.aborted ? 'FLOAT timed out.' : error.message) + ' Continuing with audio.');
      }
    } finally {
      if (stage.skip) stage.skip.hidden = true;
    }
    return turn;
  }

  function start(turn, context, startTime) {
    if (signal.aborted) return;
    const { preload, ...metadata } = turn;
    turns.push({ ...metadata, start: elapsed });
    elapsed += turn.duration;
    return player.follow(turn, [{ ...turn, start: 0 }], () =>
      signal.aborted ? null : { time: context.currentTime - startTime, paused: context.state !== 'running', rate: 1 });
  }
  function save(message, result) {
    if (signal.aborted || !result?.audio?.id || result.swipe_id !== message.swipe_id || !turns.length) return;
    try {
      window.localStorage.setItem(livingTimelineKey(chatId, result.audio.id),
        JSON.stringify({ messageId: message.id, swipeId: message.swipe_id, turns }));
    } catch { notice('Audio saved. Browser storage is full, so portrait replay is unavailable.'); }
  }
  return { prepare, start, save };
}
