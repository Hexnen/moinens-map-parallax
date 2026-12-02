// One Worker client for the module's off-thread jobs (cleanup AIG-11, 2026-12-02). Before, three copies of the same plumbing
// (parallax/parallax-load.mjs depth decode, parallax/token-depth.mjs token conditioning, upscale/upscale-flow.mjs tiles/stitch)
// each kept a worker, a job id counter and a pending map; map-parallax keeps a fourth (MPX-2: it vendors this file through its
// dev/sync-aigen-img.mjs, so this file stays free of Foundry: only the Worker global and timers).
//
//   const c = workerClient(url, {name, guard, sticky, idleMs, answer, onCrash, onCreateError})
//     url            the worker module's URL (new URL("./x-worker.mjs", import.meta.url)); always {type: "module"}
//     name           the Worker's name option (shown in the browser's tools); none when omitted
//     guard          true: no Worker in this browser -> worker() answers null; a constructor that throws -> the client is "broken"
//                    and worker() answers null (callers fall back to the main thread); onCreateError(e) is told. false: the constructor's error is
//                    thrown to the caller of call() (upscale: there is no fallback)
//     sticky         true: a crashed worker (onerror) breaks the client for good (no new worker; callers fall back). false: the
//                    next call starts a fresh worker
//     idleMs         > 0: the worker is ended that long after its last answer while nothing is pending (a call clears the timer)
//     answer(data)   the worker's message (with a known id) -> {progress} (the job goes on: onProgress(progress)) |
//                    {ok: true, value} | {ok: false, error}. Default: the {id, ok, r, error} envelope
//     onCrash(ev)    the worker's error event -> the Error every pending job is rejected with (log / preventDefault there)
//   c.worker()        the worker (started when there is none), or null when the client is broken / guarded out
//   c.call(msg, transfer, {onProgress})   post {id, ...msg} (transfer list optional) -> Promise of the answer's value
//   c.release()       end the worker now when nothing is pending, else as soon as the last pending job is answered (a call in
//                     between cancels the wish)
//   c.stop()          end the worker now (pending jobs are NOT rejected: callers that use this have none)
//   c.state()         "none" | "starting" (no message yet) | "ready" | "broken";  c.pending() = jobs waiting;  c.alive() = has a worker

const envelope = (d) => (d.ok ? { ok: true, value: d.r } : { ok: false, error: new Error(d.error) });

export function workerClient(url, {
  name = null, guard = true, sticky = true, idleMs = 0, answer = envelope,
  onCrash = (ev) => new Error(ev?.message || "worker failed"), onCreateError = null
} = {}) {
  let worker = null, state = "none", seq = 0, idle = 0, releaseWanted = false;
  const pending = new Map();

  function end() {
    releaseWanted = false;
    if (!worker) return;
    try { worker.terminate(); } catch { /* gone */ }
    worker = null;
    if (state !== "broken") state = "none";
  }

  function armIdle() {
    if (!(idleMs > 0)) return;
    clearTimeout(idle);
    idle = setTimeout(() => { if (!pending.size && worker) end(); }, idleMs);
  }

  function create() {
    const opts = name ? { type: "module", name } : { type: "module" };
    if (!guard) return new Worker(url, opts);
    if (typeof Worker !== "function") return null;   // no Worker here: null every time (the state stays "none", as before)
    try { return new Worker(url, opts); }
    catch (e) { state = "broken"; onCreateError?.(e); return null; }
  }

  function get() {
    if (worker) return worker;
    if (state === "broken") return null;
    const w = create();
    if (!w) return null;
    worker = w;
    state = "starting";
    w.onmessage = (ev) => {
      if (w !== worker) return;   // a message of a worker that was already ended
      state = "ready";
      const d = ev.data ?? {};
      const job = pending.get(d.id);
      if (!job) return;
      const a = answer(d);
      if (a?.progress !== undefined && !("ok" in a)) { job.onProgress?.(a.progress); return; }
      pending.delete(d.id);
      if (a?.ok) job.resolve(a.value); else job.reject(a?.error ?? new Error("worker error"));
      if (releaseWanted && !pending.size) end();
      else armIdle();
    };
    w.onerror = (ev) => {
      if (w !== worker) return;
      const err = onCrash(ev);
      if (sticky) state = "broken";
      clearTimeout(idle);
      end();
      for (const job of pending.values()) job.reject(err);
      pending.clear();
    };
    return w;
  }

  return {
    worker: get,
    call(msg, transfer = null, { onProgress = null } = {}) {
      releaseWanted = false;   // still in use: whoever asked for the release asks again when it is done
      clearTimeout(idle);
      return new Promise((resolve, reject) => {
        const w = get();
        if (!w) { reject(Object.assign(new Error("no worker"), { noWorker: true })); return; }
        const id = ++seq;
        pending.set(id, { resolve, reject, onProgress });
        if (transfer?.length) w.postMessage({ id, ...msg }, transfer);
        else w.postMessage({ id, ...msg });
      });
    },
    release() {
      if (!worker) return;
      if (pending.size) { releaseWanted = true; return; }
      end();
    },
    stop: end,
    state: () => state,
    pending: () => pending.size,
    alive: () => !!worker
  };
}
