// Pre-init instrumentation for the off-CI canvas benchmark harness (never bundled into Rondo).
// Uses capture-phase event timing plus a wrapped rAF; it is not part of production.

export const CANVAS_BENCH_INSTRUMENTATION = String.raw`(() => {
  const probe = {
    actions: [],
    raf: [],
    reset() {
      this.actions = [];
      this.raf = [];
    },
  };
  Object.defineProperty(window, '__canvasBenchProbe', { value: probe, configurable: true });
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'keydown']) {
    window.addEventListener(type, (event) => {
      const start = performance.now();
      const eventType = event.type;
      setTimeout(() => {
        const end = performance.now();
        probe.actions.push({ name: eventType, start, end, js: end - start });
      }, 0);
    }, true);
  }
  const nativeRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => nativeRaf((timestamp) => {
    const start = performance.now();
    const result = callback(timestamp);
    const end = performance.now();
    probe.raf.push({ ts: timestamp, start, end, js: end - start });
    return result;
  });
})();`
