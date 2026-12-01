// 選戰兵棋: a small turn-based game on the taiwanciv hex map. Territories are the townships (鄉鎮市區); each starts
// with the mayoral candidate who got the most votes there (CEC results, 2026-11-28), troops = votes / 1,000.
// Standalone page (web/game.html): the atlas is untouched. Rules are in the page's help dialog and below.
import { makeGrid } from "../hex.js";

const DATA = new URL("../../data/tw/", import.meta.url);
const TROOP_UNIT = 1000; // votes per troop
const MAX_TURNS = 40;
const AI_ATTACKS = 4;
const DEF_EDGE = 1.2; // defender weight in each battle round
// Neutral categorical palette, deliberately unrelated to party colours (no blue/green/orange/white party cues).
const PALETTE = ["#8e7cc3", "#c9a227", "#4fa3a5", "#c46a8a", "#7f9c4a", "#b87d4b", "#5f7fb8", "#a65e5e",
  "#6fb58a", "#9c6fb5", "#c48f3b", "#4b8f8c", "#b5a36f", "#7a6a9c", "#a0845a", "#5c9c6b"];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n).toLocaleString("zh-TW");

function rng(seed) {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const [world, election] = await Promise.all(
  ["world.json", "election.json"].map((f) => fetch(new URL(f, DATA)).then((r) => r.json())));
const g = makeGrid(world.grid);
const county = world.county;
const towns = world.counties.map((t, i) => ({ i, ...t, county: t.state, cells: [], adj: new Set(), e: election.towns[i] }));
for (let c = 0; c < g.size; c++) if (county[c] >= 0) towns[county[c]].cells.push(c);
const play = towns.filter((t) => t.cells.length);
// anchors: the town's cell nearest its centroid
for (const t of play) {
  const mx = t.cells.reduce((a, c) => a + g.cx(c), 0) / t.cells.length;
  const my = t.cells.reduce((a, c) => a + g.cy(c), 0) / t.cells.length;
  t.anchor = t.cells.reduce((b, c) => ((g.cx(c) - mx) ** 2 + (g.cy(c) - my) ** 2 < (g.cx(b) - mx) ** 2 + (g.cy(b) - my) ** 2 ? c : b));
  t.ax = g.cx(t.anchor); t.ay = g.cy(t.anchor);
}
// adjacency over hex neighbours
for (let c = 0; c < g.size; c++) {
  const a = county[c];
  if (a < 0) continue;
  for (let d = 0; d < 6; d++) {
    const j = g.neighbour(c, d);
    if (j >= 0 && county[j] >= 0 && county[j] !== a) { towns[a].adj.add(county[j]); towns[county[j]].adj.add(a); }
  }
}
// sea routes: join every island group to the nearest town of the group containing the most towns
const seaLinks = [];
{
  const comp = new Map();
  const groups = [];
  for (const t of play) {
    if (comp.has(t.i)) continue;
    const grp = [];
    const stack = [t.i];
    comp.set(t.i, groups.length);
    while (stack.length) {
      const x = stack.pop();
      grp.push(x);
      for (const y of towns[x].adj) if (!comp.has(y)) { comp.set(y, groups.length); stack.push(y); }
    }
    groups.push(grp);
  }
  const main = groups.reduce((a, b) => (b.length > a.length ? b : a));
  const joined = new Set(main);
  for (const grp of groups) {
    if (grp === main) continue;
    let best = null;
    for (const a of grp) for (const b of joined) {
      const d = Math.hypot(towns[a].ax - towns[b].ax, towns[a].ay - towns[b].ay);
      if (!best || d < best[2]) best = [a, b, d];
    }
    towns[best[0]].adj.add(best[1]); towns[best[1]].adj.add(best[0]);
    seaLinks.push([best[0], best[1]]);
    for (const a of grp) joined.add(a);
  }
}

// --- armies -----------------------------------------------------------------------------------------------------
const partyLabel = (p) => (p === "無黨籍及未經政黨推薦" ? "無黨籍（合併）" : p);
function buildArmies(mode) {
  const armies = new Map();
  for (const t of play) {
    const w = t.e.cands.find((c) => c.no === t.e.winner);
    const key = mode === "party" ? w.party : `${t.county}|${w.name}`;
    if (!armies.has(key)) {
      armies.set(key, mode === "party"
        ? { key, name: `${partyLabel(w.party)}軍`, sub: "依政黨合併", towns: 0, votes: 0 }
        : { key, name: `${w.name}軍`, sub: `${t.county} · ${w.party === "無黨籍及未經政黨推薦" ? "無黨籍" : w.party}`, towns: 0, votes: 0 });
    }
    const a = armies.get(key);
    a.towns++; a.votes += w.votes;
    t.startArmy = key;
    t.startTroops = Math.max(1, Math.ceil(w.votes / TROOP_UNIT));
  }
  const list = [...armies.values()].sort((a, b) => b.towns - a.towns || b.votes - a.votes);
  // colour: greedy so that neighbouring armies differ
  const touch = new Map(list.map((a) => [a.key, new Set()]));
  for (const t of play) for (const u of t.adj) if (towns[u].startArmy !== t.startArmy) touch.get(t.startArmy).add(towns[u].startArmy);
  // colour: no two touching armies share one, and among the free colours take the least used (spreads the palette)
  const uses = new Map(PALETTE.map((c) => [c, 0]));
  list.forEach((a, k) => {
    const used = new Set([...touch.get(a.key)].map((x) => armies.get(x).color).filter(Boolean));
    const free = PALETTE.filter((c) => !used.has(c));
    a.color = free.length ? free.reduce((b, c) => (uses.get(c) < uses.get(b) ? c : b)) : PALETTE[k % PALETTE.length];
    uses.set(a.color, uses.get(a.color) + 1);
  });
  return { list, byKey: armies };
}

// --- game state -------------------------------------------------------------------------------------------------
// The rules run instantly on S. Every change also goes into an event queue (Q); the map draws V, a copy that trails S
// and catches up event by event while the animations play. With "略過" (or 自動打完) the queue is applied at once.
let mode = "cand";
let armies = buildArmies(mode);
let S = null; // {player, owner[], troops[], turn, rand, seed, over, log[]}
let V = null; // what the map shows: {player, owner[], troops[], log[]}
let chosen = armies.list[0].key;
let selected = null; // town index chosen as attack origin
let inspect = null; // town index shown in the panel

function newGame(seed = Math.floor(Math.random() * 1e6)) {
  Q.length = 0; fights.clear(); gen++;
  S = { player: chosen, owner: [], troops: [], turn: 1, seed, rand: rng(seed), over: null, log: [], alive: null };
  for (const t of play) { S.owner[t.i] = t.startArmy; S.troops[t.i] = t.startTroops; }
  V = { player: S.player, owner: [...S.owner], troops: [...S.troops], log: [] };
  selected = null;
  emit({ type: "turn", army: S.player, mine: true, log: log(`第 1 回合開始。你是 ${armyName(S.player)}（種子 ${seed}）。`, true) });
  reinforce(S.player);
  render();
  return kick();
}
const armyName = (k) => armies.byKey.get(k).name;
const armyColor = (k) => armies.byKey.get(k).color;
const townName = (i) => `${towns[i].county}${towns[i].name}`;
const owned = (k) => play.filter((t) => S.owner[t.i] === k);
const enemyAdj = (t) => [...t.adj].filter((u) => S.owner[u] !== S.owner[t.i] && towns[u].cells.length);
function log(text, me = false, at = []) {
  const e = { text, me, at, turn: S.turn };
  S.log.unshift(e); if (S.log.length > 200) S.log.pop();
  return e;
}

function reinforce(k) {
  const mine = owned(k);
  if (!mine.length) return 0;
  const n = Math.max(3, Math.ceil(mine.length / 3));
  const front = mine.filter((t) => enemyAdj(t).length);
  const tgt = front.length ? front : mine;
  tgt.sort((a, b) => S.troops[a.i] - S.troops[b.i]);
  const add = new Map();
  for (let x = 0; x < n; x++) { const i = tgt[x % tgt.length].i; S.troops[i]++; add.set(i, (add.get(i) || 0) + 1); }
  const adds = [...add].map(([i, m]) => [i, m, S.troops[i]]);
  const me = k === S.player;
  emit({ type: "reinforce", army: k, mine: me, adds,
    log: me ? log(`【你】增援 +${n} 兵，分到 ${adds.length} 個前線區（地圖上浮出 +N 的格子）。`, true, adds.map((a) => a[0])) : null });
  return n;
}

function battle(from, to) {
  const atkArmy = S.owner[from], defArmy = S.owner[to];
  let a = S.troops[from] - 1, d = S.troops[to];
  if (a < 1) return false;
  const a0 = a, d0 = d, rounds = [];
  while (a > 0 && d > 0) {
    if (S.rand() < a / (a + d * DEF_EDGE)) d--; else a--;
    rounds.push([a, d]);
  }
  const won = d === 0 && a > 0;
  if (won) { S.owner[to] = atkArmy; S.troops[to] = a; } else S.troops[to] = d;
  S.troops[from] = 1;
  const who = atkArmy === S.player ? "【你】" : "【電腦】";
  const fromName = towns[from].county === towns[to].county ? towns[from].name : townName(from);
  const text = `${who}${armyName(atkArmy)} 從 ${fromName} 出兵 ${a0} 攻 ${townName(to)}（${armyName(defArmy)} ${d0} 兵）：` +
    (won ? `攻下，進駐 ${a} 兵。` : `失利，守軍剩 ${d} 兵。`);
  const me = atkArmy === S.player || defArmy === S.player;
  emit({ type: "battle", from, to, atk: atkArmy, def: defArmy, a0, d0, rounds, won,
    fin: { from: 1, to: S.troops[to], owner: S.owner[to] }, log: log(text, me, [from, to]) });
  return won;
}

function bestAttack(k) {
  let best = null;
  for (const t of owned(k)) {
    if (S.troops[t.i] < 2) continue;
    for (const u of enemyAdj(t)) {
      const m = S.troops[t.i] - 1 - S.troops[u] * DEF_EDGE;
      if (m > 0 && (!best || m > best[2])) best = [t.i, u, m];
    }
  }
  return best;
}
function aiTurn(k, attacks = AI_ATTACKS) {
  reinforce(k);
  for (let n = 0; n < attacks; n++) {
    const best = bestAttack(k);
    if (!best) break;
    battle(best[0], best[1]);
  }
}

function checkOver() {
  const counts = new Map();
  for (const t of play) counts.set(S.owner[t.i], (counts.get(S.owner[t.i]) || 0) + 1);
  const mine = counts.get(S.player) || 0;
  if (!mine) return (S.over = { win: false, text: "敗北：失去所有區。" });
  if (mine === play.length) return (S.over = { win: true, text: `勝利：第 ${S.turn} 回合統一全部 ${play.length} 區！` });
  if (S.turn > MAX_TURNS) {
    const rank = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const pos = rank.findIndex(([k]) => k === S.player) + 1;
    return (S.over = { win: pos === 1, text: `第 ${MAX_TURNS} 回合結束：你占 ${mine} 區，排名第 ${pos}。${pos === 1 ? "勝利！" : "未能第一。"}` });
  }
  return null;
}

function endTurn() {
  if (S.over) return kick();
  selected = null;
  const order = armies.list.map((a) => a.key).filter((k) => k !== S.player && owned(k).length);
  for (let x = order.length - 1; x > 0; x--) { const y = Math.floor(S.rand() * (x + 1)); [order[x], order[y]] = [order[y], order[x]]; }
  order.forEach((k, n) => {
    if (!owned(S.player).length || !owned(k).length) return;
    emit({ type: "turn", army: k, mine: false, n: n + 1, of: order.length });
    aiTurn(k);
  });
  S.turn++;
  if (!checkOver()) {
    emit({ type: "turn", army: S.player, mine: true, log: log(`第 ${S.turn} 回合開始，輪到你。`, true) });
    reinforce(S.player);
  } else emit({ type: "log", log: log(S.over.text, true) });
  return kick();
}

function autoTurn() { // the computer plays your turn with the AI's rule (at most 12 attacks), then ends it
  if (S.over) return kick();
  for (let n = 0; n < 12; n++) {
    const best = bestAttack(S.player);
    if (!best) break;
    battle(best[0], best[1]);
  }
  if (!checkOver()) return endTurn();
  emit({ type: "log", log: log(S.over.text, true) });
  return kick();
}
let autoAll = false;
async function autoToEnd() { // 自動打完: no animation, so a whole game takes a few seconds
  autoAll = true; wakeAll();
  try {
    while (S && !S.over) { autoTurn(); await new Promise((r) => setTimeout(r, 0)); }
    await kick();
  } finally { autoAll = false; }
  render();
}

// --- event queue and animation ------------------------------------------------------------------------------------
const SPEEDS = { slow: 2, normal: 1, fast: 0.4, skip: 0 };
const SPEED_LABEL = { slow: "慢", normal: "正常", fast: "快", skip: "略過" };
let speed = SPEEDS[localStorage.getItem("ew-speed")] != null ? localStorage.getItem("ew-speed") : "normal";
const Q = [];
let playing = null; // promise while the queue plays
let rushing = false; // 跳過動畫 pressed: apply the rest of the queue now
const fights = new Set(); // battles being drawn
const floats = []; // rising texts: {i, text, color, t0, dur, size}
const flashes = []; // town outlines that pulse: {at[], t0, dur, rgb, n}
const recolor = new Map(); // town -> {from, to, t0, dur}: colour cross-fade after a capture
const pops = new Map(); // town -> t0: troop number pops when it changes
let act = null; // whose move the bar shows

let gen = 0; // bumps on every new game, so a late animation of an old game changes nothing
const emit = (ev) => { ev.gen = gen; Q.push(ev); };
const skipping = () => rushing || autoAll || speed === "skip";
const wakers = new Set();
const wait = (ms) => (skipping() || ms <= 0 ? Promise.resolve() : new Promise((res) => {
  const done = () => { clearTimeout(id); wakers.delete(done); res(); };
  const id = setTimeout(done, ms);
  wakers.add(done);
}));
function wakeAll() { for (const f of [...wakers]) f(); }

function kick() {
  if (!playing) {
    playing = run().finally(() => {
      playing = null; rushing = false; fights.clear();
      act = S && !S.over ? { army: S.player, mine: true } : null;
      showAct(); render();
    });
    showAct(); render();
  }
  loop();
  return playing;
}
async function run() {
  while (Q.length) {
    if (skipping()) { while (Q.length) apply(Q.shift()); break; }
    const ev = Q.shift();
    if (ev.type === "turn" && !ev.mine) {
      if (ev.n === 1 || phaseK == null) phaseK = budget();
      await playArmy(ev);
    } else if (ev.type === "turn") phaseK = null;
    else { await animate(ev); apply(ev); }
    renderLight();
  }
}
// one computer army's move: its reinforcements, then its attacks; attacks that share no town overlap in time
async function playArmy(turnEv) {
  apply(turnEv);
  const group = [];
  while (Q.length && Q[0].type !== "turn" && !skipping()) group.push(Q.shift());
  const busy = new Map(); // town -> promise of the battle using it
  const jobs = [];
  let lead = 0;
  const g0 = performance.now();
  for (const ev of group) {
    const k = SPEEDS[speed] * (phaseK ?? 1);
    if (ev.type !== "battle") {
      if (ev.type === "reinforce") { // numbers go up at once; the +N floats while the attacks start
        const t0 = performance.now();
        for (const [i, n, fin] of ev.adds) {
          V.troops[i] = fin; pops.set(i, t0);
          if (onScreen(i)) floats.push({ i, text: `+${n}`, color: "#ffe08a", t0, dur: 900, size: 13 });
        }
        flashes.push({ at: ev.adds.map((a) => a[0]), t0, dur: Math.max(300, 600 * k), rgb: "255,224,138", n: 1 });
        loop();
      }
      apply(ev); lead = 120 * k; continue;
    }
    const deps = [busy.get(ev.from), busy.get(ev.to)].filter(Boolean);
    const startAt = lead;
    const job = Promise.all(deps).then(() => wait(startAt - (performance.now() - g0))).then(() => animate(ev)).then(() => { apply(ev); renderLight(); });
    busy.set(ev.from, job); busy.set(ev.to, job);
    jobs.push(job);
    lead += (onScreen(ev.from) || onScreen(ev.to) ? 110 : 10) * k;
  }
  await Promise.all(jobs);
  for (const ev of group) apply(ev); // idempotent: makes sure a skipped animation still lands
}

function apply(ev) {
  if (ev.applied || ev.gen !== gen) return;
  ev.applied = true;
  if (ev.type === "reinforce") for (const [i, , fin] of ev.adds) V.troops[i] = fin;
  if (ev.type === "battle") {
    V.troops[ev.from] = ev.fin.from; V.troops[ev.to] = ev.fin.to; V.owner[ev.to] = ev.fin.owner;
    fights.delete(ev.fight);
  }
  if (ev.type === "turn") { act = ev; if (!skipping()) showAct(); }
  if (ev.log) { V.log.unshift(ev.log); if (V.log.length > 200) V.log.pop(); }
}

// Where on screen to draw a town's numbers, arrows and floating texts. Its centre cell when that is in view; zoomed
// in or panned so the centre is off screen, the town's visible cell nearest to it; [x, y, visible].
const EDGE = 22;
let spotKey = "";
const spotCache = new Map();
function spot(i, r) {
  const key = `${cam.x},${cam.y},${cam.s},${r.width},${r.height}`;
  if (key !== spotKey) { spotKey = key; spotCache.clear(); }
  let p = spotCache.get(i);
  if (p) return p;
  const t = towns[i];
  const inside = (x, y) => x >= EDGE && y >= EDGE && x <= r.width - EDGE && y <= r.height - EDGE;
  const [ax, ay] = toScreen(t.ax, t.ay, r);
  const qx = Math.min(r.width - EDGE, Math.max(EDGE, ax)), qy = Math.min(r.height - EDGE, Math.max(EDGE, ay));
  if (inside(ax, ay)) p = [ax, ay, true];
  else {
    const [bx0, by0] = toScreen(t.x0, t.y0, r), [bx1, by1] = toScreen(t.x1, t.y1, r);
    if (bx1 < 0 || by1 < 0 || bx0 > r.width || by0 > r.height) p = [qx, qy, false];
    else {
      let bd = Infinity;
      for (const c of t.cells) {
        const [x, y] = toScreen(g.cx(c), g.cy(c), r);
        if (!inside(x, y)) continue;
        const d = (x - qx) ** 2 + (y - qy) ** 2;
        if (d < bd) { bd = d; p = [x, y, true]; }
      }
      if (!p) { // zoomed in so far that no cell centre is in view: use the edge point if the town is under it
        const [wx, wy] = toWorld(qx, qy, r);
        const c = g.cellAt(wx, wy);
        p = [qx, qy, c >= 0 && county[c] === i];
      }
    }
  }
  spotCache.set(i, p);
  return p;
}
const onScreen = (i) => spot(i, canvas.getBoundingClientRect())[2];
// A computer phase can hold 100+ attacks: it is squeezed to about 30 s at 正常 (60 s 慢, 12 s 快) however many there are.
let phaseK = null;
function budget() {
  let n = 0;
  for (const ev of Q) { if (ev.type === "turn" && ev.mine) break; if (ev.type === "battle") n++; }
  return Math.min(1, 30000 / Math.max(1, n * 560));
}
async function animate(ev) {
  const k = SPEEDS[speed] * (ev.atk === S.player || ev.mine ? 1 : phaseK ?? 1);
  if (ev.type === "turn") { apply(ev); return wait(ev.mine ? 450 * k : 0); }
  if (ev.type === "reinforce") {
    const kk = ev.adds.some(([i]) => onScreen(i)) ? k : k * 0.15;
    const t0 = performance.now();
    for (const [i, n] of ev.adds) floats.push({ i, text: `+${n}`, color: "#ffe08a", t0, dur: Math.max(500, 1100 * kk), size: ev.mine ? 16 : 13 });
    flashes.push({ at: ev.adds.map((a) => a[0]), t0, dur: Math.max(300, 700 * kk), rgb: "255,224,138", n: 1 });
    loop();
    await wait(200 * kk);
    for (const [i, , fin] of ev.adds) { V.troops[i] = fin; pops.set(i, performance.now()); }
    return wait((ev.mine ? 650 : 220) * kk);
  }
  if (ev.type === "battle") {
    const kk = onScreen(ev.from) || onScreen(ev.to) ? k : k * 0.1;
    const f = { from: ev.from, to: ev.to, color: armyColor(ev.atk), a: ev.a0, d: ev.d0, t0: performance.now(),
      fly: (ev.atk === S.player ? 320 : 170) * kk, phase: "fly", hit: null, mine: ev.atk === S.player };
    ev.fight = f;
    fights.add(f); loop();
    V.troops[ev.from] = 1; pops.set(ev.from, f.t0); // the attackers leave home, one stays
    await wait(f.fly);
    if (skipping()) return;
    f.phase = "fight";
    const steps = Math.min(ev.rounds.length, 8);
    let prev = [ev.a0, ev.d0];
    for (let s = 1; s <= steps; s++) {
      const [a, d] = ev.rounds[Math.round((s * ev.rounds.length) / steps) - 1];
      f.hit = { atk: a < prev[0], def: d < prev[1], t0: performance.now() };
      f.a = a; f.d = d; V.troops[ev.to] = Math.max(d, ev.won ? 0 : 1);
      prev = [a, d];
      await wait(((ev.atk === S.player || ev.def === S.player ? 480 : 240) * kk) / steps);
      if (skipping()) return;
    }
    f.phase = "done"; f.t1 = performance.now(); f.hit = null;
    if (ev.won) {
      recolor.set(ev.to, { from: armyColor(ev.def), to: armyColor(ev.atk), t0: f.t1, dur: Math.max(250, 520 * kk) });
      V.owner[ev.to] = ev.fin.owner;
    }
    V.troops[ev.to] = ev.fin.to; pops.set(ev.to, f.t1);
    floats.push({ i: ev.to, text: ev.won ? "攻下" : "失利", color: ev.won ? "#ffe08a" : "#ff9d8a", t0: f.t1,
      dur: Math.max(600, 1100 * kk), size: f.mine || ev.def === S.player ? 17 : 14, box: true });
    return wait((ev.atk === S.player ? 420 : 140) * kk);
  }
  return undefined;
}

// --- map rendering ----------------------------------------------------------------------------------------------
const canvas = $("#map");
const ctx = canvas.getContext("2d");
const cam = { x: 0, y: 0, s: 1 };
function fit() {
  const r = canvas.getBoundingClientRect();
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const t of play) for (const c of t.cells) {
    if (t.county === "連江縣" || t.county === "金門縣") continue; // frame the main island; the islets are a pan away
    x0 = Math.min(x0, g.cx(c)); x1 = Math.max(x1, g.cx(c)); y0 = Math.min(y0, g.cy(c)); y1 = Math.max(y1, g.cy(c));
  }
  cam.s = Math.min((r.width - 20) / (x1 - x0 + 4), (r.height - 20) / (y1 - y0 + 4));
  cam.x = (x0 + x1) / 2; cam.y = (y0 + y1) / 2;
}
const toScreen = (x, y, r) => [(x - cam.x) * cam.s + r.width / 2, (y - cam.y) * cam.s + r.height / 2];
const toWorld = (sx, sy, r) => [(sx - r.width / 2) / cam.s + cam.x, (sy - r.height / 2) / cam.s + cam.y];

function hexPath(p, cx, cy, k = 1.03) {
  g.corners.forEach(([x, y], q) => (q ? p.lineTo(cx + x * k, cy + y * k) : p.moveTo(cx + x * k, cy + y * k)));
  p.closePath();
}
// static geometry, built once: each town's cells, the foreign coast, edges between towns and between counties
for (const t of play) {
  t.path = new Path2D();
  t.x0 = t.y0 = Infinity; t.x1 = t.y1 = -Infinity;
  for (const c of t.cells) {
    hexPath(t.path, g.cx(c), g.cy(c));
    t.x0 = Math.min(t.x0, g.cx(c) - g.R); t.x1 = Math.max(t.x1, g.cx(c) + g.R);
    t.y0 = Math.min(t.y0, g.cy(c) - g.R); t.y1 = Math.max(t.y1, g.cy(c) + g.R);
  }
}
const foreign = new Path2D();
for (let c = 0; c < g.size; c++) if (world.owner[c] === -2) hexPath(foreign, g.cx(c), g.cy(c));
const townEdge = new Path2D(), countyEdge = new Path2D();
for (let c = 0; c < g.size; c++) {
  const a = county[c];
  if (a < 0) continue;
  for (let d = 0; d < 6; d++) {
    const j = g.neighbour(c, d);
    if (j < c || j < 0 || county[j] < 0 || county[j] === a) continue;
    const mx = (g.cx(c) + g.cx(j)) / 2, my = (g.cy(c) + g.cy(j)) / 2;
    const cs = g.corners.map(([x, y]) => [g.cx(c) + x, g.cy(c) + y]).sort((p, q) => Math.hypot(p[0] - mx, p[1] - my) - Math.hypot(q[0] - mx, q[1] - my));
    const p = world.owner[c] === world.owner[j] ? townEdge : countyEdge;
    p.moveTo(cs[0][0], cs[0][1]); p.lineTo(cs[1][0], cs[1][1]);
  }
}

const hexRgb = (h) => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16));
function mix(a, b, p) {
  const A = hexRgb(a), B = hexRgb(b);
  return `rgb(${A.map((v, q) => Math.round(v + (B[q] - v) * p)).join(",")})`;
}
const ease = (p) => (p < 0 ? 0 : p > 1 ? 1 : p * p * (3 - 2 * p));
function townFill(t, now) {
  const rc = recolor.get(t.i);
  if (!rc) return armyColor(V.owner[t.i]);
  const p = (now - rc.t0) / rc.dur;
  if (p >= 1) { recolor.delete(t.i); return armyColor(V.owner[t.i]); }
  const base = hexRgb(rc.from).map((v, q) => v + (hexRgb(rc.to)[q] - v) * ease(p));
  const w = Math.sin(Math.PI * Math.max(0, p)) * 0.45; // a white flash midway through the change
  return `rgb(${base.map((v) => Math.round(v + (255 - v) * w)).join(",")})`;
}
function curve(f, r) { // screen-space quadratic arc from the origin anchor to the target anchor
  let [x0, y0] = spot(f.from, r);
  const [x2, y2] = spot(f.to, r);
  let len = Math.hypot(x2 - x0, y2 - y0) || 1;
  if (len < 56) { // zoomed out, neighbours are a few px apart: start the arrow further back so it stays readable
    const u = 56 / len;
    x0 = x2 - (x2 - x0) * u; y0 = y2 - (y2 - y0) * u; len = 56;
  }
  const bend = Math.min(60, len * 0.28);
  const x1 = (x0 + x2) / 2 - ((y2 - y0) / len) * bend, y1 = (y0 + y2) / 2 + ((x2 - x0) / len) * bend;
  const at = (t) => [(1 - t) ** 2 * x0 + 2 * (1 - t) * t * x1 + t * t * x2, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * y1 + t * t * y2];
  return { x0, y0, x1, y1, x2, y2, at, len };
}
function pill(text, x, y, fill, ink, size, ring) {
  ctx.font = `700 ${size}px "PingFang TC","Noto Sans TC",sans-serif`;
  const w = Math.max(size * 1.5, ctx.measureText(text).width + size * 0.9), h = size * 1.55;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = ring || "rgba(8,10,14,.9)"; ctx.stroke();
  ctx.fillStyle = ink; ctx.fillText(text, x, y + 0.5);
  return [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
}

function draw(now = performance.now()) {
  const r = canvas.getBoundingClientRect();
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#13283b"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr * cam.s, 0, 0, dpr * cam.s, dpr * (r.width / 2 - cam.x * cam.s), dpr * (r.height / 2 - cam.y * cam.s));
  ctx.fillStyle = "#26303a"; ctx.fill(foreign); // other land (Fujian coast) as faint context
  for (const t of play) { ctx.fillStyle = townFill(t, now); ctx.fill(t.path); }
  // player's land: light wash; attack targets: red glow
  const idle = !playing;
  const targets = idle && selected != null && S ? new Set(enemyAdj(towns[selected])) : new Set();
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  for (const t of play) if (V.owner[t.i] === V.player) ctx.fill(t.path);
  ctx.fillStyle = "rgba(224,122,106,0.5)";
  for (const i of targets) ctx.fill(towns[i].path);
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(10,12,16,0.55)"; ctx.lineWidth = 1.1 / cam.s; ctx.stroke(townEdge);
  ctx.strokeStyle = "rgba(10,12,16,0.9)"; ctx.lineWidth = 2.4 / cam.s; ctx.stroke(countyEdge);
  ctx.setLineDash([4 / cam.s, 4 / cam.s]); ctx.strokeStyle = "rgba(200,220,240,0.45)"; ctx.lineWidth = 1.2 / cam.s;
  ctx.beginPath();
  for (const [a, b] of seaLinks) { ctx.moveTo(towns[a].ax, towns[a].ay); ctx.lineTo(towns[b].ax, towns[b].ay); }
  ctx.stroke(); ctx.setLineDash([]);
  // pulsing outlines: reinforcements, clicked log entries; the two towns of every battle
  for (let q = flashes.length - 1; q >= 0; q--) {
    const fl = flashes[q], p = (now - fl.t0) / fl.dur;
    if (p >= 1) { flashes.splice(q, 1); continue; }
    const alpha = Math.abs(Math.sin(Math.PI * p * fl.n)) * 0.95;
    ctx.strokeStyle = `rgba(${fl.rgb},${alpha})`; ctx.lineWidth = 3.2 / cam.s;
    for (const i of fl.at) if (towns[i].path) { ctx.stroke(towns[i].path); ctx.fillStyle = `rgba(${fl.rgb},${alpha * 0.22})`; ctx.fill(towns[i].path); }
  }
  for (const f of fights) {
    ctx.lineWidth = 3 / cam.s;
    ctx.strokeStyle = "#fff6d8"; ctx.stroke(towns[f.from].path);
    const hot = f.hit && now - f.hit.t0 < 140;
    ctx.strokeStyle = hot ? "#ff5a4a" : "#ffb2a6"; ctx.stroke(towns[f.to].path);
  }
  if (idle && selected != null) { ctx.strokeStyle = "#ffe08a"; ctx.lineWidth = 3 / cam.s; ctx.stroke(towns[selected].path); }

  // screen space: troop numbers on every town that has room, then battles and floating texts on top
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  const rpx = g.R * cam.s;
  const named = rpx >= 9;
  const size = rpx < 3 ? 10 : rpx < 6 ? 11 : 12;
  const placed = [];
  const busy = new Set();
  for (const f of fights) { busy.add(f.to); }
  // battles reserve their room first
  const arts = [];
  for (const f of fights) {
    if (!spot(f.from, r)[2] && !spot(f.to, r)[2]) continue; // both towns out of view
    const c = curve(f, r);
    const [tx, ty] = c.at(1);
    placed.push([tx - 18, ty - 13, tx + 18, ty + 13]);
    arts.push([f, c]);
  }
  const order = [...play].sort((a, b) => (V.owner[b.i] === V.player) - (V.owner[a.i] === V.player) || V.troops[b.i] - V.troops[a.i]);
  for (const t of order) {
    if (busy.has(t.i)) continue;
    const [sx, sy, vis] = spot(t.i, r);
    if (!vis) continue;
    const label = named ? `${t.name} ${V.troops[t.i]}` : String(V.troops[t.i]);
    const pt = pops.get(t.i);
    let sz = size + (named ? 1 : 0);
    if (pt != null) { const p = (now - pt) / 450; if (p >= 1) pops.delete(t.i); else sz *= 1 + 0.6 * Math.sin(Math.PI * p); }
    ctx.font = `700 ${sz}px "PingFang TC","Noto Sans TC",sans-serif`;
    const w = ctx.measureText(label).width + 4, h = sz + 3;
    const box = [sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2];
    if (placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
    placed.push(box);
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(8,10,14,.85)"; ctx.fillStyle = V.owner[t.i] === V.player ? "#fff3c4" : "#f2f2f2";
    ctx.strokeText(label, sx, sy); ctx.fillText(label, sx, sy);
  }
  for (const [f, c] of arts) drawFight(f, c, now);
  for (let q = floats.length - 1; q >= 0; q--) {
    const fl = floats[q], p = (now - fl.t0) / fl.dur;
    if (p >= 1) { floats.splice(q, 1); continue; }
    const [sx, sy, vis] = spot(fl.i, r);
    if (!vis) continue;
    const y = sy - 14 - 26 * ease(Math.min(1, p * 1.6));
    ctx.globalAlpha = p < 0.7 ? 1 : 1 - (p - 0.7) / 0.3;
    if (fl.box) pill(fl.text, sx, y, "rgba(12,16,22,.92)", fl.color, fl.size, fl.color);
    else {
      ctx.font = `800 ${fl.size}px "PingFang TC","Noto Sans TC",sans-serif`;
      ctx.lineWidth = 4; ctx.strokeStyle = "rgba(8,10,14,.9)"; ctx.strokeText(fl.text, sx, y);
      ctx.fillStyle = fl.color; ctx.fillText(fl.text, sx, y);
    }
    ctx.globalAlpha = 1;
  }
}
function drawFight(f, c, now) {
  const fade = f.phase === "done" ? Math.max(0, 1 - (now - f.t1) / 380) : 1;
  const grow = f.phase === "fly" ? ease((now - f.t0) / Math.max(1, f.fly)) : 1;
  ctx.globalAlpha = fade;
  // arrow: dark casing, army colour, head at the target
  const steps = 18, end = Math.max(0.05, grow);
  const tip = 1 - Math.min(0.08, 22 / c.len); // the head stops just short of the defenders' number
  ctx.beginPath();
  for (let s = 0; s <= steps; s++) { const [x, y] = c.at((s / steps) * end * tip); s ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
  ctx.lineCap = "round";
  ctx.lineWidth = 7; ctx.strokeStyle = "rgba(8,10,14,.85)"; ctx.stroke();
  ctx.lineWidth = 4; ctx.strokeStyle = f.color; ctx.stroke();
  if (grow > 0.5) {
    const [hx, hy] = c.at(end * tip), [bx, by] = c.at(Math.max(0, end * tip - 0.04));
    const ang = Math.atan2(hy - by, hx - bx);
    ctx.beginPath();
    ctx.moveTo(hx + Math.cos(ang) * 9, hy + Math.sin(ang) * 9);
    ctx.lineTo(hx + Math.cos(ang + 2.4) * 9, hy + Math.sin(ang + 2.4) * 9);
    ctx.lineTo(hx + Math.cos(ang - 2.4) * 9, hy + Math.sin(ang - 2.4) * 9);
    ctx.closePath(); ctx.fillStyle = f.color; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "rgba(8,10,14,.85)"; ctx.stroke();
  }
  // attackers: a token that flies along the arrow and then waits at the border, counting down each round
  const shake = (on) => (on && now - f.hit.t0 < 160 ? Math.sin((now - f.hit.t0) / 12) * 3 : 0);
  if (f.phase !== "done") {
    const [px, py] = c.at(f.phase === "fly" ? 0.5 * grow : 0.5);
    pill(String(f.a), px + shake(f.hit?.atk), py, f.color, "#fff", 13, f.hit?.atk && now - f.hit.t0 < 160 ? "#ff5a4a" : "#fff6d8");
  }
  // defenders at the target
  const hot = f.hit?.def && now - f.hit.t0 < 160;
  pill(String(V.troops[f.to]), c.x2 + shake(f.hit?.def), c.y2, armyColor(V.owner[f.to]), "#fff", 13, hot ? "#ff5a4a" : "rgba(8,10,14,.9)");
  ctx.globalAlpha = 1;
}
let looping = false, queued = false;
const animating = () => playing || fights.size || floats.length || flashes.length || recolor.size || pops.size;
function loop() {
  if (looping) return;
  looping = true;
  const frame = (now) => {
    if (V) draw(now);
    if (animating()) requestAnimationFrame(frame);
    else { looping = false; if (V) draw(); }
  };
  requestAnimationFrame(frame);
}
const requestDraw = () => {
  if (looping || queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; if (V) draw(); });
};

// --- input ------------------------------------------------------------------------------------------------------
const pointers = new Map();
let drag = null, pinch = null;
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; drag = null;
  } else drag = { x: e.clientX, y: e.clientY, moved: false };
});
canvas.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch.d); pinch.d = d;
  } else if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) { cam.x -= dx / cam.s; cam.y -= dy / cam.s; drag.x = e.clientX; drag.y = e.clientY; requestDraw(); }
  }
});
const lift = (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (drag && !drag.moved && e.type === "pointerup") click(e.clientX, e.clientY);
  drag = null;
};
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);
canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.002)); }, { passive: false });
function zoomAt(sx, sy, f) {
  const r = canvas.getBoundingClientRect();
  const [wx, wy] = toWorld(sx - r.left, sy - r.top, r);
  cam.s = Math.min(60, Math.max(0.5, cam.s * f));
  cam.x = wx - (sx - r.left - r.width / 2) / cam.s; cam.y = wy - (sy - r.top - r.height / 2) / cam.s;
  requestDraw();
}
function townAt(sx, sy) {
  const r = canvas.getBoundingClientRect();
  const [x, y] = toWorld(sx - r.left, sy - r.top, r);
  const c = g.cellAt(x, y);
  return c >= 0 && county[c] >= 0 ? county[c] : null;
}
function click(sx, sy) {
  if (!S || S.over) return;
  const t = townAt(sx, sy);
  if (playing) { if (t != null) { inspect = t; renderLight(); } return; } // look, but no orders while the map catches up
  if (t == null) { selected = null; render(); return; }
  inspect = t;
  if (selected != null && t !== selected && S.owner[t] !== S.player && towns[selected].adj.has(t)) {
    const from = selected;
    battle(from, t);
    selected = S.owner[t] === S.player && S.troops[t] >= 2 && enemyAdj(towns[t]).length ? t : null;
    if (selected == null && S.troops[from] >= 2) selected = from;
    if (checkOver()) emit({ type: "log", log: log(S.over.text, true) });
    kick();
    return;
  }
  if (S.owner[t] === S.player && S.troops[t] >= 2 && enemyAdj(towns[t]).length) selected = t;
  else if (S.owner[t] === S.player) selected = null;
  render();
}
// a log entry was clicked: pulse its towns, and bring them into view if none is on screen
function flashLog(e) {
  const at = e.at.filter((i) => towns[i].path);
  if (!at.length) return;
  if (!at.some(onScreen)) {
    cam.x = at.reduce((s, i) => s + towns[i].ax, 0) / at.length;
    cam.y = at.reduce((s, i) => s + towns[i].ay, 0) / at.length;
    cam.s = Math.max(cam.s, 8);
  }
  flashes.push({ at, t0: performance.now(), dur: 1400, rgb: "255,255,255", n: 3 });
  loop();
}

// --- side panel -------------------------------------------------------------------------------------------------
const side = $("#side");
const actbar = $("#actbar");
function showAct() {
  if (!S || !V) { actbar.hidden = true; return; }
  actbar.hidden = false;
  const busyNow = !!playing;
  let html;
  if (S.over && !busyNow) { actbar.hidden = true; return; } // the result banner says it
  else if (busyNow && act && !act.mine) html = `電腦回合 <span class="sw" style="background:${armyColor(act.army)}"></span><b>${esc(armyName(act.army))}</b> 行動中${act.n ? `（${act.n}/${act.of}）` : ""}`;
  else if (busyNow) html = `<span class="sw" style="background:${armyColor(S.player)}"></span><b>你</b>（${esc(armyName(S.player))}）`;
  else html = `<span class="sw" style="background:${armyColor(S.player)}"></span>你的回合：點自己的區，再點相鄰敵區進攻`;
  actbar.innerHTML = `<span>${html}</span>${busyNow ? `<button id="skipanim">跳過動畫 ⏭</button>` : ""}`;
  const sk = $("#skipanim");
  if (sk) sk.onclick = () => { rushing = true; wakeAll(); };
}
let lightQueued = false;
function renderLight() { // panel refresh while animations play, at most once a frame
  if (lightQueued) return;
  lightQueued = true;
  requestAnimationFrame(() => { lightQueued = false; render(); });
}
function render() {
  if (!S) return renderSetup();
  const me = armies.byKey.get(S.player);
  const busyNow = !!playing;
  const counts = new Map(), troops = new Map();
  for (const t of play) { counts.set(V.owner[t.i], (counts.get(V.owner[t.i]) || 0) + 1); troops.set(V.owner[t.i], (troops.get(V.owner[t.i]) || 0) + V.troops[t.i]); }
  const rank = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const it = inspect != null ? towns[inspect] : null;
  const over = S.over && !busyNow;
  const keepScroll = $("#log")?.scrollTop || 0;
  side.innerHTML = `
    <div class="status">${over ? `<b>${esc(S.over.text)}</b>` : `第 <b>${Math.min(S.turn, MAX_TURNS)}</b> / ${MAX_TURNS} 回合 · 你是 <span class="sw" style="background:${me.color}"></span><b>${esc(me.name)}</b>`}<br>
      占 ${counts.get(S.player) || 0} / ${play.length} 區 · 兵力 ${fmt(troops.get(S.player) || 0)}
      ${over ? "" : `<br>${busyNow ? "播放中…（可拖曳、縮放地圖；按地圖上的「跳過動畫」直接看結果）" : selected != null ? `出發地：<b>${esc(towns[selected].name)}</b>（${S.troops[selected]} 兵），點紅色相鄰區進攻。` : "點自己兵力 ≥ 2 的前線區選出發地。"}`}</div>
    <div class="btns">
      <button class="primary" id="end" ${S.over || busyNow ? "disabled" : ""}>結束回合</button>
      <button id="auto" ${S.over || busyNow ? "disabled" : ""}>電腦代打一回合</button>
      <button id="autoall" ${S.over ? "disabled" : ""}>自動打完</button>
      <button id="restart">重新開始</button>
    </div>
    <div class="speed"><span>動畫速度</span><div class="seg">${Object.keys(SPEEDS).map((k) => `<button data-sp="${k}" class="${k === speed ? "on" : ""}">${SPEED_LABEL[k]}</button>`).join("")}</div></div>
    <h2>勢力排行</h2>
    <table><tr><th>軍</th><th class="n">區</th><th class="n">兵力</th></tr>
      ${rank.map(([k, n]) => { const a = armies.byKey.get(k); return `<tr><td><span class="sw" style="background:${a.color}"></span>${esc(a.name)}</td><td class="n">${n}</td><td class="n">${fmt(troops.get(k))}</td></tr>`; }).join("")}</table>
    ${it ? townInfo(it) : `<h2>區資料</h2><p style="color:var(--dim)">點地圖上的區看它的開票結果。</p>`}
    <h2>對戰紀錄 <small style="color:var(--dim);font-weight:400">（點一則，地圖閃出那兩區）</small></h2>
    <div id="log">${V.log.slice(0, 80).map((l, n) => `<div class="${l.me ? "me" : ""}${l.at.length ? " go" : ""}" data-l="${n}">${esc(l.text)}</div>`).join("")}</div>
    <p style="font-size:11px;color:var(--dim)">初始版圖與兵力依中選會 2026-11-28 開票結果（兵力＝得票 ÷ 1,000），純屬遊戲。</p>`;
  $("#log").scrollTop = keepScroll;
  $("#end").onclick = () => endTurn();
  $("#auto").onclick = () => autoTurn();
  $("#autoall").onclick = autoToEnd;
  $("#restart").onclick = () => { rushing = true; wakeAll(); Q.length = 0; gen++; S = null; selected = null; inspect = null; render(); };
  side.querySelectorAll("[data-sp]").forEach((b) => (b.onclick = () => {
    speed = b.dataset.sp; localStorage.setItem("ew-speed", speed);
    if (speed === "skip") wakeAll();
    render();
  }));
  side.querySelectorAll("#log [data-l]").forEach((d) => (d.onclick = () => flashLog(V.log[+d.dataset.l])));
  requestDraw();
  showAct();
  const b = $("#banner");
  b.hidden = !over; if (over) b.textContent = S.over.text;
}
function townInfo(t) {
  const e = t.e;
  const owner = t.cells.length ? armies.byKey.get(V.owner[t.i]) : null;
  return `<h2>${esc(t.county)}${esc(t.name)}</h2>
    ${owner ? `<div class="row"><span>目前</span><span><span class="sw" style="background:${owner.color}"></span>${esc(owner.name)} · ${V.troops[t.i]} 兵</span></div>` : ""}
    <div class="row"><span>${e.subject === "C1" ? "直轄市長" : "縣市長"}選舉 有效票合計</span><span>${fmt(e.total)}</span></div>
    <table><tr><th>號</th><th>候選人</th><th>政黨</th><th class="n">得票</th></tr>
      ${e.cands.map((c) => `<tr${c.no === e.winner ? ' style="font-weight:700"' : ""}><td>${c.no}</td><td>${esc(c.name)}</td><td>${esc(c.party === "無黨籍及未經政黨推薦" ? "無黨籍" : c.party)}</td><td class="n">${fmt(c.votes)}</td></tr>`).join("")}</table>
    <p style="font-size:11px;color:var(--dim)">來源：中選會選舉資料庫，${esc(election.vote_date)} 開票結果。</p>`;
}
function renderSetup() {
  showAct();
  $("#banner").hidden = true;
  side.innerHTML = `
    <h2>選一支軍隊</h2>
    <p style="color:var(--dim);font-size:13px">每個鄉鎮市區歸給該區市長／縣市長得票最多的候選人，兵力＝得票 ÷ 1,000。依中選會開票結果劃分，純屬遊戲。</p>
    <div class="seg"><button data-m="cand" class="${mode === "cand" ? "on" : ""}">依候選人</button><button data-m="party" class="${mode === "party" ? "on" : ""}">依政黨合併</button></div>
    <div class="armies">${armies.list.map((a) => `<button class="army ${a.key === chosen ? "sel" : ""}" data-k="${esc(a.key)}">
      <span class="sw" style="background:${a.color}"></span><span>${esc(a.name)}<small>${esc(a.sub)}</small></span><span>${a.towns} 區</span></button>`).join("")}</div>
    <div class="btns"><button class="primary" id="start">開始（${esc(armies.byKey.get(chosen).name)}）</button></div>
    <p style="font-size:12px;color:var(--dim)">顏色使用與政黨慣用色無關的中性配色，相鄰的軍不同色；規則見「遊戲說明」。</p>`;
  side.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => { mode = b.dataset.m; armies = buildArmies(mode); chosen = armies.list[0].key; preview(); }));
  side.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => { chosen = b.dataset.k; preview(); }));
  $("#start").onclick = () => newGame();
  preview(false);
}
function preview(rerender = true) { // the map shows the starting armies before the game starts
  V = { player: chosen, owner: [], troops: [], log: [] };
  for (const t of play) { V.owner[t.i] = t.startArmy; V.troops[t.i] = t.startTroops; }
  draw();
  if (rerender) renderSetup();
}

$("#btn-help").onclick = () => ($("#help").hidden = false);
$("#help-close").onclick = () => ($("#help").hidden = true);
$("#help").onclick = (e) => { if (e.target.id === "help") $("#help").hidden = true; };
addEventListener("resize", () => requestDraw());
fit();
render();
// for tests: window.__game
window.__game = { get state() { return S; }, get view() { return V; }, newGame, endTurn, autoTurn, autoToEnd,
  choose: (k, m) => { if (m && m !== mode) { mode = m; armies = buildArmies(mode); } chosen = k; },
  armies: () => armies.list, play,
  idle: () => playing || Promise.resolve(),
  get busy() { return !!playing; },
  setSpeed(s) { speed = s; },
  fit() { fit(); requestDraw(); },
  get cam() { return { ...cam }; },
  focusEdge(a, b, scale) { // centre on the border between two neighbouring towns
    for (const c of towns[a].cells) for (let d = 0; d < 6; d++) {
      const j = g.neighbour(c, d);
      if (j >= 0 && county[j] === b) { cam.x = (g.cx(c) + g.cx(j)) / 2; cam.y = (g.cy(c) + g.cy(j)) / 2; cam.s = scale; requestDraw(); return true; }
    }
    return false;
  },
  focus(i, scale = 14) { cam.x = towns[i].ax; cam.y = towns[i].ay; cam.s = scale; requestDraw(); },
  screenOf(i) { const r = canvas.getBoundingClientRect(); const [x, y] = spot(i, r); return [x + r.left, y + r.top]; } };
