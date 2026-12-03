// moinen-glwarm: the only file that touches Foundry's globals (canvas, Hooks): the canvas renderer and the after-ready warm-up start.

/** The Foundry canvas's PIXI renderer (read at call time). */
export const canvasRenderer = () => canvas.app.renderer;

/**
 * Run `fn` `ms` (3 s) after every scene is ready, in an idle callback (cancelled when the scene goes first): background pre-warms
 * start there, on every client, so a later first use finds its programs linked (moinen-maps' firing presets: blast-wire, rocket-wire).
 * Followed from canvasDraw (Hooks.callAll: never cut off) to canvas.ready, not from canvasReady: that hook is called with Hooks.call and
 * a listener of another module returning false stops every later one (moinen-pixel-vfx's parallaxInit did on scenes without its layer).
 * @returns {() => void} off: removes both listeners and cancels a pending run
 */
export function afterReadyIdle(fn, ms = 3000) {
  let t = 0, n = 0;
  const stop = () => { clearTimeout(t); t = 0; n++; };
  const draw = Hooks.on("canvasDraw", () => {
    stop();
    const my = n;
    const wait = () => {
      if ( my !== n ) return;
      if ( !canvas?.ready ) { t = setTimeout(wait, 250); return; }
      t = setTimeout(() => { t = 0; if ( my === n ) (globalThis.requestIdleCallback ?? ((f) => f()))(fn, { timeout: 4000 }); }, ms);
    };
    t = setTimeout(wait, 250);
  });
  const down = Hooks.on("canvasTearDown", stop);
  return () => { stop(); Hooks.off?.("canvasDraw", draw); Hooks.off?.("canvasTearDown", down); };
}
