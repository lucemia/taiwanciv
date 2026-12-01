// taiwanciv: the 鄉鎮市區 (towns) layer. When the map is zoomed in far enough, draws each town's boundary (hex edges
// between two towns), its name and a value (the active lens's, else population), placed greedily so labels never
// overlap (bigger towns first). A click on a town's land at that zoom opens a panel with the town's figures
// (counties.json); a click on a city's banner still opens the city.
import { esc } from "../../format.js";
import { showPanel } from "../../ui/infoPanel.js";
import { formatLensValue } from "../../ui/lenses.js";

const LINE_RPX = 3; // hex radius in css px from which town borders show
const LABEL_RPX = 5.5; // ... and names

export async function install(app) {
  const w = app.w;
  const g = w.grid;
  const county = w.raw.county;
  const towns = w.raw.counties || [];
  if (!towns.length) return;

  // Boundary segments (world km) between land hexes of different towns, and town label anchors.
  const segs = [];
  const sum = towns.map(() => ({ x: 0, y: 0, n: 0, cells: [] }));
  for (let i = 0; i < g.size; i++) {
    const c = county[i];
    if (c == null || c < 0) continue;
    const a = sum[c];
    a.x += g.cx(i); a.y += g.cy(i); a.n++; a.cells.push(i);
    for (let d = 0; d < 6; d++) {
      const j = g.neighbour(i, d);
      if (j < 0 || j < i) continue;
      const cj = county[j];
      if (cj == null || cj < 0 || cj === c) continue;
      // the shared edge: the two corners nearest the midpoint between centres
      const mx = (g.cx(i) + g.cx(j)) / 2, my = (g.cy(i) + g.cy(j)) / 2;
      const cs = g.corners.map(([x, y]) => [g.cx(i) + x, g.cy(i) + y])
        .sort((p, q) => Math.hypot(p[0] - mx, p[1] - my) - Math.hypot(q[0] - mx, q[1] - my));
      const sameCounty = w.raw.owner[i] === w.raw.owner[j];
      segs.push([cs[0][0], cs[0][1], cs[1][0], cs[1][1], sameCounty]);
    }
  }
  const townPath = new Path2D(), countyPath = new Path2D();
  for (const [x0, y0, x1, y1, same] of segs) {
    const p = same ? townPath : countyPath;
    p.moveTo(x0, y0); p.lineTo(x1, y1);
  }
  // Choropleth fills, one Path2D per colour, rebuilt when the lens colours change (w.colors is replaced then).
  let fillKey = null, fillCache = null;
  const choropleth = () => {
    if (fillKey === w.colors) return fillCache;
    const byColor = new Map();
    const hex = g.corners.map(([x, y]) => [x * 1.04, y * 1.04]); // a hair larger: no seams between hexes
    for (let i = 0; i < g.size; i++) {
      if (w.raw.owner[i] < 0 || county[i] == null || county[i] < 0) continue;
      const c = w.colors[i];
      if (!c) continue;
      let p = byColor.get(c);
      if (!p) byColor.set(c, (p = new Path2D()));
      const cx = g.cx(i), cy = g.cy(i);
      p.moveTo(cx + hex[0][0], cy + hex[0][1]);
      for (let q = 1; q < 6; q++) p.lineTo(cx + hex[q][0], cy + hex[q][1]);
      p.closePath();
    }
    fillKey = w.colors; fillCache = byColor;
    return byColor;
  };
  const anchors = sum.map((a) => {
    if (!a.n) return null;
    const mx = a.x / a.n, my = a.y / a.n;
    let best = a.cells[0], bd = Infinity;
    for (const i of a.cells) {
      const d = (g.cx(i) - mx) ** 2 + (g.cy(i) - my) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return { cell: best, x: g.cx(best), y: g.cy(best), n: a.n };
  });

  let table = null; // counties.json as rows keyed by town index
  let lens = null;
  app.on("lens", (l) => { lens = l; app.requestDraw(); });
  app.loadData("counties").then((d) => {
    if (!d) return;
    table = d.rows.map((r) => Object.fromEntries(d.columns.map((k, j) => [k, r[j]])));
    table.fields = d.fields;
    app.requestDraw();
  });

  const lensValue = (t) => {
    if (!lens || !anchors[t]) return null;
    const v = lens.values?.[anchors[t].cell];
    return v == null ? null : formatLensValue(lens, v);
  };
  const popText = (t) => {
    const p = table?.[t]?.population;
    return p == null ? "" : p >= 10000 ? `${(p / 10000).toFixed(p >= 100000 ? 0 : 1)} 萬人` : `${p.toLocaleString()} 人`;
  };

  app.registerOverlay({
    id: "towns",
    z: 50,
    draw(ctx, cam) {
      const rpx = g.R * cam.scale;
      if (rpx < LINE_RPX) return;
      const s = cam.scale;
      // With a lens on: every town as one flat block of its lens colour (the lens values are per town, so all its
      // hexes share one colour), drawn over the hex art so the map reads as a choropleth by town.
      if (lens && !app.mode && w.colors) {
        const fills = choropleth();
        for (const [color, path] of fills) { ctx.fillStyle = color; ctx.fill(path); }
      }
      // borders (world space): a dark halo under a light core, solid; county borders one step heavier.
      // Thin and nearly constant on screen: town ~1–1.4 px, county ~2–2.4 px, each over a faint dark halo.
      const k = Math.max(0.85, Math.min(1.1, 0.8 + rpx / 150));
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const stroke = (path, width, color) => { ctx.lineWidth = width / s; ctx.strokeStyle = color; ctx.stroke(path); };
      stroke(townPath, 2.6 * k, "rgba(10, 8, 6, 0.32)");
      stroke(countyPath, 4.0 * k, "rgba(10, 8, 6, 0.40)");
      stroke(townPath, 1.25 * k, "rgba(255, 246, 222, 0.85)");
      stroke(countyPath, 2.2 * k, "rgba(255, 213, 107, 0.95)");
      if (rpx < LABEL_RPX) return;
      // labels (screen space), biggest towns first, skipping any that would overlap
      const dpr = ctx.getTransform().a / s;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const placed = [];
      const order = anchors.map((a, i) => i).filter((i) => anchors[i])
        .sort((a, b) => (table?.[b]?.population ?? anchors[b].n) - (table?.[a]?.population ?? anchors[a].n));
      const nameSize = Math.round(Math.min(16, 10 + rpx / 8));
      for (const t of order) {
        const [sx, sy] = cam.toScreen(anchors[t].x, anchors[t].y);
        if (sx < -60 || sy < -30 || sx > cam.w + 60 || sy > cam.h + 30) continue;
        const name = towns[t].name;
        const val = lensValue(t) ?? (rpx >= 14 ? popText(t) : "");
        ctx.font = `600 ${nameSize}px "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
        const w1 = ctx.measureText(name).width;
        ctx.font = `${nameSize - 2}px "PingFang TC", "Noto Sans TC", sans-serif`;
        const w2 = val ? ctx.measureText(val).width : 0;
        const bw = Math.max(w1, w2) + 8, bh = val ? nameSize * 2.1 : nameSize * 1.25;
        const box = [sx - bw / 2, sy - bh / 2, sx + bw / 2, sy + bh / 2];
        if (placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
        placed.push(box);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.lineJoin = "round";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(10, 14, 20, 0.85)";
        ctx.fillStyle = "#fff4d6";
        ctx.font = `600 ${nameSize}px "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
        const ny = val ? sy - nameSize * 0.5 : sy;
        ctx.strokeText(name, sx, ny);
        ctx.fillText(name, sx, ny);
        if (val) {
          ctx.font = `${nameSize - 2}px "PingFang TC", "Noto Sans TC", sans-serif`;
          ctx.fillStyle = "#ffd27a";
          ctx.strokeText(val, sx, sy + nameSize * 0.6);
          ctx.fillText(val, sx, sy + nameSize * 0.6);
        }
      }
    },
  });

  // Click a town's land when zoomed in: its panel. A city's banner (hitCity) keeps opening the city.
  app.on("mapclick", (ev) => {
    if (app.mode) return false;
    if (g.R * app.cam.scale < LABEL_RPX) return false;
    const t = ev.cell >= 0 ? county[ev.cell] : -1;
    if (t == null || t < 0) return false;
    if (app.hitCity(ev.x, ev.y)) return false;
    openTown(t);
    return true;
  });

  function openTown(t) {
    const row = table?.[t] || {};
    const town = towns[t];
    const fmtInt = (v) => (v == null ? "–" : Math.round(v).toLocaleString());
    const pct = (v) => (v == null ? "–" : `${(v * 100).toFixed(1)}%`);
    const nt = (v) => (v == null ? "–" : v >= 1e8 ? `NT$${(v / 1e8).toLocaleString(undefined, { maximumFractionDigits: 1 })} 億` : `NT$${Math.round(v).toLocaleString()}`);
    const rows = [
      ["人口（戶籍，115年10月）", fmtInt(row.population)],
      ["人口變化（109/12→115/10）", row.growth == null ? "–" : `${row.growth >= 0 ? "+" : ""}${(row.growth * 100).toFixed(1)}%`],
      ["面積", row.land_km2 == null ? "–" : `${row.land_km2.toLocaleString()} km²`],
      ["人口密度", row.density == null ? "–" : `${Math.round(row.density).toLocaleString()} 人／km²`],
      ["65 歲以上", pct(row.older)],
      ["0–14 歲", pct(row.children)],
      ["所得中位數（112年度，每納稅單位）", nt(row.income)],
      ["所得平均數（112年度）", nt(row.income_mean)],
      ["金幣 Gold：生產總額（2021，工作地）", nt(row.gdp)],
      ["工商普查從業員工（2021，工作地）", fmtInt(row.employed)],
      ["生產力 Production（製造＋營建）", fmtInt(row.production)],
      ["科學 Science（資通訊＋專業科技）", fmtInt(row.science)],
      ["文化 Culture（藝文娛樂）", fmtInt(row.culture)],
    ];
    if (lens) rows.unshift([`目前透鏡：${lens.name}`, lensValue(t) ?? "–"]);
    const city = row.cbsa ? app.cityById?.get(row.cbsa) : null;
    showPanel({
      kind: "town",
      stripe: "#c9a45c",
      title: town.name,
      sub: `${esc(town.state)} · 代碼 ${esc(town.geoid)}${city ? `<div class="chips"><button class="chip" data-city="${esc(city.id)}">所屬城市：${esc(city.name)}</button></div>` : ""}`,
      sections: [{
        title: "鄉鎮市區資料",
        html: `<div class="town-rows">${rows.map(([k, v]) => `<div class="town-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>
          <p class="town-note">（D）保密或未公布的數字顯示「–」。工商普查數字按場所所在地（工作地）計。來源見百科。</p>`,
      }],
      onClose: () => app.clearSelection(),
      onPedia: () => app.pedia?.open?.("Sources"),
      wire(panel) {
        const kind = panel.querySelector(".cp-kind");
        if (kind) kind.textContent = "鄉鎮市區";
        panel.querySelector("[data-city]")?.addEventListener("click", () => app.selectCity(city.id));
      },
    });
    app.flyTo(anchors[t]?.x ?? 0, anchors[t]?.y ?? 0, app.cam.scale, 500);
  }

  const style = document.createElement("style");
  style.textContent = `.town-row{display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid var(--line);font-size:13px}
.town-row span{color:var(--ink-dim)}.town-row b{white-space:nowrap}.town-note{font-size:12px;color:var(--ink-dim);margin:8px 0 0}`;
  document.head.appendChild(style);
}
