// Inlined before the app bundle so a restored home-screen window can fit before React starts.
(() => {
  if (!navigator.standalone && !window.matchMedia?.('(display-mode: standalone)').matches) return;
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta || !window.visualViewport) return;
  const normal = meta.content;
  // Reapplying the same initial scale can leave the previous pinch scale intact.
  const fit = normal.replace('initial-scale=1', 'initial-scale=0.999, maximum-scale=1');
  let frame, releaseTimer, settleTimer;
  let interacting = false;

  function release() {
    cancelAnimationFrame(frame);
    clearTimeout(releaseTimer);
    if (meta.content === fit) meta.content = normal;
  }

  function cancel() {
    clearTimeout(settleTimer);
    release();
  }

  function check() {
    const view = window.visualViewport;
    const width = document.documentElement.clientWidth;
    if (document.hidden || !view.width || !width) return;
    if (Math.abs(view.scale - 1) < 0.005 && Math.abs(view.width - width) < 2) return;
    release();
    meta.content = fit;
    // Allow the browser to apply the changed scale, then restore unrestricted zoom.
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(release); });
    releaseTimer = setTimeout(release, 150);
  }

  function onVisibility() {
    cancel();
    if (document.hidden) return;
    interacting = false;
    check();
    // iOS can restore the old visual viewport after the first visible frame.
    settleTimer = setTimeout(check, 350);
  }

  window.addEventListener('pagehide', cancel);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted || !interacting) onVisibility();
  });
  document.addEventListener('visibilitychange', onVisibility);
  function onInteraction() {
    interacting = true;
    cancel();
  }
  for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
    window.addEventListener(type, onInteraction, { capture: true, passive: true });
  }
  onVisibility();
})();
