// node dev/test-depth-lock.mjs — the painters' lock as a moinen-sync S7 lease (cleanup MPX-3): the vendored lease over one fake
// scene document, pages of two GMs and two tabs of one GM, a controllable server clock; lockState (depth-shape-core.mjs) on top.
import assert from "node:assert/strict";
import { createLeases } from "../scripts/shared/sync/lease.mjs";
import { createDocWrite } from "../scripts/shared/sync/doc-write.mjs";
import { lockState, LOCK_STALE_MS } from "../scripts/depth-shape-core.mjs";

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; };

const DEL = { del: true };
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v) && v !== DEL;
function applyAt(obj, path, val) {
  const ks = path.split("."), last = ks.pop();
  let o = obj;
  for (const k of ks) o = (o[k] = plain(o[k]) ? o[k] : {});
  if (val === DEL) { delete o[last]; return; }
  if (plain(val)) { o[last] = plain(o[last]) ? o[last] : {}; for (const [k, v] of Object.entries(val)) applyAt(o[last], k, v); return; }
  o[last] = val;
}
const MOD = "moinens-map-parallax", PATH = `flags.${MOD}.editLock`;

function world() {
  const users = new Map([["gmA", { id: "gmA", active: true, isGM: true }], ["gmB", { id: "gmB", active: true, isGM: true }]]);
  const clock = { now: 1_000_000 };
  const scene = { _source: { flags: {} }, writes: 0, async update(changes) { this.writes++; for (const [p, v] of Object.entries(changes)) applyAt(this._source, p, v); return this; } };
  const pages = [];
  function page(userId, id) {
    const io = {
      userId, now: () => clock.now, serverNow: () => clock.now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (x) => clearTimeout(x),
      online: () => true, deletion: () => DEL, user: (u) => users.get(u) ?? null, users: () => [...users.values()],
      doc: () => ({ id: "scene", read: () => scene._source, update: (c, o) => scene.update(c, o) })
    };
    const pg = {
      id, born: 1, incarnation: () => 1, epoch: () => 0, acting: async () => true, actingNow: () => true, stale: () => false, heard: async () => true,
      // S1: a page knows only its own user's other pages
      peers: () => pages.filter((p) => p.userId === userId && p.id !== id && p.alive).map((p) => ({ id: p.id, born: 1 })),
      mark: (o = {}) => ({ ...o, msPage: id }), isOwn: (o) => o?.msPage === id
    };
    const lease = createLeases({ io, page: pg, docWrite: createDocWrite({ io, page: pg }) })(scene, PATH, { ttl: LOCK_STALE_MS, settleMs: 0 });
    const p = { id, userId, alive: true, lease, state: () => lockState(lease.current(), id) };
    pages.push(p);
    return p;
  }
  return { users, clock, scene, page, rec: () => scene._source.flags?.[MOD]?.editLock ?? null };
}

await t("a free scene: the first painter's page holds it, the other GM sees 'other' and cannot claim", async () => {
  const w = world(), a = w.page("gmA", "pA"), b = w.page("gmB", "pB");
  assert.equal(a.state().state, "free");
  assert.equal(await a.lease.claim(), true);
  assert.deepEqual(a.state(), { state: "mine", user: "gmA" });
  assert.deepEqual(b.state(), { state: "other", user: "gmA" });
  assert.equal(await b.lease.claim(), false);
  assert.equal(w.rec().page, "pA");
  assert.equal(w.rec().until, w.clock.now + LOCK_STALE_MS);   // server time, not this computer's clock
});

await t("a second tab of the same GM is another painter (per page, P1); a closed tab's lease is free at once", async () => {
  const w = world(), a1 = w.page("gmA", "pA1"), a2 = w.page("gmA", "pA2");
  assert.equal(await a1.lease.claim(), true);
  assert.deepEqual(a2.state(), { state: "other", user: "gmA" });
  assert.equal(await a2.lease.claim(), false);
  a1.alive = false;   // the tab closed (S1: no longer a sibling)
  assert.equal(a2.state().state, "free");
  assert.equal(await a2.lease.claim(), true);
  assert.equal(w.rec().page, "pA2");
  assert.equal(w.rec().gen, 2);
});

await t("lapsed (no renew within ttl) or its user logged out = free; renew keeps it", async () => {
  const w = world(), a = w.page("gmA", "pA"), b = w.page("gmB", "pB");
  assert.equal(await a.lease.claim(), true);
  w.clock.now += 30000;
  assert.equal(await a.lease.renew(), true);
  w.clock.now += LOCK_STALE_MS - 1000;
  assert.equal(b.state().state, "other");
  w.clock.now += 2000;
  assert.equal(b.state().state, "free");
  assert.equal(await b.lease.claim(), true);
  assert.equal(await a.lease.renew(), false);   // the old holder learns it lost it
  assert.equal(a.state().state, "other");
  w.users.get("gmB").active = false;
  assert.equal(a.state().state, "free");
});

await t("an old soft-lock record {user, at} is free and a claim replaces it whole; release deletes it", async () => {
  const w = world(), a = w.page("gmA", "pA"), b = w.page("gmB", "pB");
  w.scene._source.flags[MOD] = { editLock: { user: "gmB", at: w.clock.now } };
  assert.equal(a.state().state, "free");
  assert.equal(await a.lease.claim(), true);
  assert.deepEqual(Object.keys(w.rec()).sort(), ["born", "gen", "page", "until", "user"]);
  assert.equal(b.state().state, "other");
  assert.equal(await a.lease.release(), true);
  assert.equal(w.rec(), null);
  assert.equal(b.state().state, "free");
});

await t("take over: the other page's record ended (until 0), then a normal claim (higher gen); the old holder's renew fails", async () => {
  const w = world(), a = w.page("gmA", "pA"), b = w.page("gmB", "pB");
  assert.equal(await a.lease.claim(), true);
  await w.scene.update({ [`${PATH}.until`]: 0 });   // depth-layer takeOver: flagPatch(scene, {"editLock.until": 0})
  assert.equal(a.state().state, "free");
  assert.equal(await b.lease.claim(), true);
  assert.equal(w.rec().page, "pB");
  assert.equal(w.rec().gen, 2);
  assert.equal(a.state().state, "other");
  assert.equal(await a.lease.renew(), false);
});

console.log(`test-depth-lock: ${pass} passed`);
