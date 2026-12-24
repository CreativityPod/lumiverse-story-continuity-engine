// The picker is optional. Older Image Browser versions only serve QuickGen.
export function livingImageBrowser(ctx, onChange) {
  const requester = 'story_continuity_engine';
  const prefix = 'image_browser:picker:';
  const missing = 'Install or enable the Image Browser extension.';
  let pending, reason = missing;
  const emit = (name, data) => ctx.events.emit?.(prefix + name, { version: 1, requester, ...data });
  function finish(result) {
    if (!pending) return;
    const { resolve, timer, signal, cancel } = pending;
    pending = null;
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    resolve(result);
  }
  function availability(message) {
    if (message?.provider !== 'image_browser' || message.version !== 1) return;
    if (message.reason === 'unloaded') reason = missing;
    else if (!Array.isArray(message.requesters) || !message.requesters.includes(requester)) {
      reason = 'Update Image Browser to 0.1.10 or later for Living Cast.';
    } else if (message.reason === 'permission') reason = 'Grant Image Browser the Images permission.';
    else reason = message.available === true ? '' : 'Waiting for Image Browser.';
    if (reason) finish(null);
    onChange(reason);
  }
  const off = [
    ctx.events.on(prefix + 'availability', availability),
    ctx.events.on('SPINDLE_EXTENSION_UNLOADED', message => {
      if (message?.identifier === 'image_browser') availability({ provider: 'image_browser', version: 1, reason: 'unloaded' });
    }),
    ctx.events.on(prefix + 'result', message => {
      if (!pending || message?.provider !== 'image_browser' || message.version !== 1
        || message.requester !== requester || message.requestId !== pending.requestId) return;
      if (message.status === 'opened') clearTimeout(pending.timer);
      else finish(message);
    }),
  ];
  onChange(reason);
  emit('probe');
  return {
    async pick(signal) {
      if (reason || pending) return null;
      const requestId = ctx.uuid?.v4?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
      const result = await new Promise(resolve => {
        const cancel = () => {
          finish(null);
          try { emit('cancel', { requestId }); } catch { /* Host already unloaded. */ }
        };
        const timer = setTimeout(() => {
          finish({ status: 'error', error: 'Image Browser did not open. Try reopening Manage Living Cast.' });
          emit('cancel', { requestId });
          reason = missing;
          onChange(reason);
        }, 3000);
        pending = { requestId, resolve, timer, signal, cancel };
        signal.addEventListener('abort', cancel, { once: true });
        try { emit('request', { requestId }); }
        catch { finish({ status: 'error', error: 'Cannot open Image Browser.' }); }
      });
      signal.throwIfAborted();
      if (!result || result.status === 'cancelled') return null;
      if (result.status === 'error') throw new Error(result.error || 'Image Browser could not open.');
      // Only fetch the authenticated original for this selection, never a thumbnail or external URL.
      const { imageId, url } = result;
      if (result.status !== 'selected' || typeof imageId !== 'string' || !/^[\w-]{1,256}$/.test(imageId)
        || url !== '/api/v1/images/' + imageId) throw new Error('Invalid Image Browser selection.');
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
      if (!response.ok) throw new Error('This image is unavailable. Choose another image.');
      if (Number(response.headers.get('content-length')) > 16 * 1024 * 1024) {
        await response.body?.cancel();
        throw new Error('Choose an image up to 16 MB.');
      }
      return response.blob();
    },
    destroy() {
      pending?.cancel();
      for (const unsubscribe of off) unsubscribe?.();
    },
  };
}
