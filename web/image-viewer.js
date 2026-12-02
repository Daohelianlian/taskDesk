export function openImageViewer(trigger, name, preview, getOriginal) {
  const dialog = document.createElement('dialog');
  dialog.className = 'photo-viewer';
  dialog.setAttribute('aria-label', '图片预览');
  dialog.innerHTML = `<header class="photo-head"><p></p><button type="button" class="secondary" data-zoom="out" aria-label="缩小">−</button>
    <button type="button" class="secondary" data-zoom="reset" aria-label="恢复适合屏幕">适合屏幕</button>
    <button type="button" class="secondary" data-zoom="in" aria-label="放大">＋</button>
    <button type="button" class="secondary" data-close autofocus>关闭</button></header>
    <div class="photo-stage" tabindex="0" aria-label="拖动或双指缩放图片"><div><img draggable="false"></div></div>`;
  const caption = dialog.querySelector('p');
  const stage = dialog.querySelector('.photo-stage');
  const image = stage.querySelector('img');
  caption.textContent = name || '图片';
  image.alt = name || '任务图片';
  const pointers = new Map();
  let scale = 1;
  let width = 0;
  let originalUrl;
  let lastTap = 0;
  let moved = false;

  function zoom(value, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
    if (!width) return;
    const left = (stage.scrollLeft + x - image.offsetLeft) / scale;
    const top = (stage.scrollTop + y - image.offsetTop) / scale;
    scale = Math.min(6, Math.max(1, value));
    image.style.width = width * scale + 'px';
    stage.scrollLeft = image.offsetLeft + left * scale - x;
    stage.scrollTop = image.offsetTop + top * scale - y;
  }

  function fit() {
    if (!image.naturalWidth) return;
    width = Math.max(1, Math.min(image.naturalWidth, stage.clientWidth - 12,
      (stage.clientHeight - 12) * image.naturalWidth / image.naturalHeight));
    zoom(scale);
  }

  const resize = new ResizeObserver(fit);
  resize.observe(stage);
  image.addEventListener('load', fit);
  image.addEventListener('error', () => { caption.textContent = '图片暂时无法显示'; });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button?.hasAttribute('data-close')) dialog.close();
    if (button?.dataset.zoom === 'in') zoom(scale * 1.4);
    if (button?.dataset.zoom === 'out') zoom(scale / 1.4);
    if (button?.dataset.zoom === 'reset') zoom(1);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === '+' || event.key === '=') zoom(scale * 1.4);
    if (event.key === '-') zoom(scale / 1.4);
    if (event.key === '0') zoom(1);
  });
  stage.addEventListener('dblclick', event => {
    if (event.pointerType === 'touch' || event.sourceCapabilities?.firesTouchEvents || Date.now() - lastTap < 350) return;
    const rect = stage.getBoundingClientRect();
    zoom(scale === 1 ? 2.5 : 1, event.clientX - rect.left, event.clientY - rect.top);
  });
  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (!pointers.size) moved = false;
    else moved = true;
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  stage.addEventListener('pointermove', event => {
    const old = pointers.get(event.pointerId);
    if (!old) return;
    const x = event.clientX;
    const y = event.clientY;
    if (Math.hypot(old.x - x, old.y - y) > 2) moved = true;
    if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== event.pointerId)[1];
      const before = Math.hypot(old.x - other.x, old.y - other.y);
      const after = Math.hypot(x - other.x, y - other.y);
      const rect = stage.getBoundingClientRect();
      if (before > 4) zoom(scale * after / before, (x + other.x) / 2 - rect.left, (y + other.y) / 2 - rect.top);
    } else if (pointers.size === 1) {
      stage.scrollLeft += old.x - x;
      stage.scrollTop += old.y - y;
    }
    pointers.set(event.pointerId, { x, y });
  });
  stage.addEventListener('pointerup', event => {
    pointers.delete(event.pointerId);
    if (event.pointerType !== 'touch' || pointers.size || moved) return;
    const now = Date.now();
    if (now - lastTap < 300) {
      const rect = stage.getBoundingClientRect();
      zoom(scale === 1 ? 2.5 : 1, event.clientX - rect.left, event.clientY - rect.top);
    }
    lastTap = now;
  });
  stage.addEventListener('pointercancel', event => pointers.delete(event.pointerId));
  dialog.addEventListener('close', () => {
    resize.disconnect();
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    dialog.remove();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  });
  trigger.focus({ preventScroll: true });
  document.querySelector('.photo-viewer')?.close();
  document.body.append(dialog);
  dialog.showModal();
  if (preview) image.src = preview;
  void getOriginal().then(response => {
    if (!dialog.open) return;
    if (response instanceof Blob) originalUrl = URL.createObjectURL(response);
    image.src = originalUrl || response.url;
  }).catch(() => { if (dialog.open) caption.textContent = preview ? '原图加载失败，正在显示预览' : '原图加载失败'; });
}
