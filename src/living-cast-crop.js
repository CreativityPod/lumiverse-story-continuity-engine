// Keep coordinates in the oriented original's pixels, independent of display size.
export function portraitSquare(width, height, x, y, size) {
  const side = Math.max(1, Math.min(Math.round(size), width, height));
  return { x: Math.max(0, Math.min(Math.round(x), width - side)),
    y: Math.max(0, Math.min(Math.round(y), height - side)), side };
}

export function resizePortrait(width, height, start, corner, dx, dy, minimum) {
  const west = corner.includes('w'), north = corner.includes('n');
  const anchorX = start.x + (west ? start.side : 0);
  const anchorY = start.y + (north ? start.side : 0);
  const delta = ((west ? -dx : dx) + (north ? -dy : dy)) / 2;
  const side = Math.min(west ? anchorX : width - anchorX, north ? anchorY : height - anchorY,
    Math.max(minimum, start.side + Math.round(delta)));
  return portraitSquare(width, height, west ? anchorX - side : anchorX, north ? anchorY - side : anchorY, side);
}

export async function decodePortrait(file, signal) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 16 * 1024 * 1024) {
    throw new Error('Choose a PNG, JPEG or WebP up to 16 MB.');
  }
  let bitmap;
  try { bitmap = await window.createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('Cannot read this portrait. Try a different PNG, JPEG or WebP.'); }
  if (signal.aborted) bitmap.close();
  signal.throwIfAborted();
  signal.addEventListener('abort', () => bitmap.close(), { once: true });
  return bitmap;
}

export function portraitCrop(bitmap, { element, button, cancel, save, regenerate, signal }) {
  const { width, height } = bitmap;
  const maximum = Math.min(width, height), minimum = Math.min(maximum, Math.max(32, Math.ceil(maximum / 10)));
  const editor = element('section', 'sce-crop');
  const layout = element('div', 'sce-crop-layout');
  const area = element('div', 'sce-crop-area');
  const photo = element('div', 'sce-crop-photo');
  photo.style.width = 'min(100%, ' + (410 * width / height) + 'px, ' + (50 * width / height) + 'vh)';
  photo.style.aspectRatio = width + ' / ' + height;
  const canvas = element('canvas');
  const scale = Math.min(1, 1440 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const box = element('div', 'sce-crop-box');
  box.tabIndex = 0;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Crop square. Use arrows to move, plus or minus to resize.');
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = element('span');
    handle.dataset.corner = corner;
    box.append(handle);
  }
  photo.append(canvas, box); area.append(photo);

  const tools = element('div', 'sce-crop-tools');
  const preview = element('canvas');
  preview.width = preview.height = 512;
  preview.setAttribute('aria-label', 'Portrait preview, 512 by 512 pixels');
  const context = preview.getContext('2d');
  context.imageSmoothingQuality = 'high';
  const label = element('label', 'sce-field', 'Crop size');
  const slider = element('input');
  slider.type = 'range'; slider.min = String(minimum); slider.max = String(maximum);
  label.append(slider);
  const quality = element('div', 'sce-hint');
  tools.append(element('strong', '', 'Preview · 512 × 512'), preview, label, quality);
  layout.append(area, tools);
  const status = element('div', 'sce-hint');
  status.setAttribute('role', 'status');
  const actions = element('div', 'sce-actions');
  const reset = button(actions, 'Reset', center);
  const retry = regenerate && button(actions, 'Regenerate', async () => {
    retry.disabled = use.disabled = true;
    status.textContent = '';
    try { await regenerate(); }
    catch (error) { status.textContent = error.message; }
    finally {
      if (!signal.aborted) {
        retry.disabled = use.disabled = false;
        retry.focus();
      }
    }
  });
  button(actions, 'Cancel', cancel);
  const use = button(actions, 'Use portrait', async () => {
    if (use.disabled) return;
    use.disabled = reset.disabled = slider.disabled = true;
    if (retry) retry.disabled = true;
    status.textContent = 'Saving portrait…';
    try {
      const blob = await new Promise(resolve => preview.toBlob(resolve, 'image/png'));
      signal.throwIfAborted();
      if (!blob) throw new Error('Could not create the portrait.');
      await save(blob);
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = error.message + ' Check the ComfyUI connection and try again.';
      if (retry) retry.disabled = false;
      use.disabled = reset.disabled = slider.disabled = false;
    }
  }, true);
  const heading = element('div', 'sce-crop-heading');
  heading.append(element('div', 'sce-hint', 'Frame one face. Drag the square to move it or a corner to resize. Tap to center or use the arrow keys.'));
  const close = button(heading, '×', cancel);
  close.classList.add('sce-crop-close');
  close.setAttribute('aria-label', 'Close crop editor');
  editor.append(heading, layout, status, actions);

  let square, drag;
  function draw(next) {
    if (use.disabled || signal.aborted) return;
    square = next;
    const { x, y, side } = square;
    Object.assign(box.style, { left: x / width * 100 + '%', top: y / height * 100 + '%',
      width: side / width * 100 + '%', height: side / height * 100 + '%' });
    slider.value = String(side);
    slider.setAttribute('aria-valuetext', side + ' pixels');
    quality.textContent = side < 512 ? side + ' × ' + side + ' px · May look soft when enlarged.' : side + ' × ' + side + ' px';
    // FLOAT uses RGB. Flatten transparency so the preview matches the rendered portrait.
    context.fillStyle = '#24252b';
    context.fillRect(0, 0, 512, 512);
    context.drawImage(bitmap, x, y, side, side, 0, 0, 512, 512);
  }
  function center() {
    draw(portraitSquare(width, height, (width - maximum) / 2, (height - maximum) / 2, maximum));
  }
  function resize(size) {
    const side = Math.max(minimum, Math.min(maximum, size));
    const shift = (square.side - side) / 2;
    draw(portraitSquare(width, height, square.x + shift, square.y + shift, side));
  }
  slider.addEventListener('input', () => resize(Number(slider.value)));
  box.addEventListener('keydown', event => {
    const step = event.shiftKey ? 10 : 1;
    const { x, y, side } = square;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (move) draw(portraitSquare(width, height, x + move[0], y + move[1], side));
    else if (['+', '=', '-'].includes(event.key)) resize(side + (event.key === '-' ? -step : step));
    else return;
    event.preventDefault();
  });
  function point(event) {
    const rect = photo.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * width / rect.width, y: (event.clientY - rect.top) * height / rect.height };
  }
  photo.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0 || use.disabled) return;
    event.preventDefault();
    box.focus({ preventScroll: true });
    photo.setPointerCapture(event.pointerId);
    const { x, y } = point(event);
    if (!box.contains(event.target)) draw(portraitSquare(width, height, x - square.side / 2, y - square.side / 2, square.side));
    drag = { x, y, start: square, id: event.pointerId, corner: event.target.dataset.corner };
  });
  photo.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const { x, y } = point(event);
    const dx = x - drag.x, dy = y - drag.y;
    const { start, corner } = drag;
    draw(corner ? resizePortrait(width, height, start, corner, dx, dy, minimum)
      : portraitSquare(width, height, start.x + dx, start.y + dy, start.side));
  });
  photo.addEventListener('lostpointercapture', event => { if (drag?.id === event.pointerId) drag = null; });
  center();
  return editor;
}
