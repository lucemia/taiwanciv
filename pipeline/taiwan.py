"""Build the Taiwan edition (web/data/tw/) from public data.

The hex world (縣市, 鄉鎮市區, relief, water, land cover), population, cities and lenses. Every figure traces to a
source listed in INPUTS (written to sources.json for the Almanac); a figure that is not published is null, never zero
or a guess. docs/TAIWAN.md gives every source and rule.

    uv run --group build python -m pipeline.taiwan

Raw files are read from data/raw/taiwan/ (see INPUTS for where each came from). They are downloaded by hand into that
folder (some publishers need a browser-like request), so this script only checks they are there and records hashes.
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import statistics
from collections import Counter, defaultdict
from datetime import UTC, datetime

import numpy as np
import shapely
from PIL import Image
from pyproj import Transformer
from shapely.geometry import shape
from shapely.ops import unary_union

from . import taiwan_data as td
from .build.lenses import DOMAIN_NOTE, percentile_domain
from .build.world import (
    COAST, COAST_DEPTH_M, COVER, HILLS, LAKE, LAND, MOUNTAINS, OCEAN, PEAKS, FLAT, RELIEF_TABLE, WATER_TABLE,
)
from .core.paths import RAW, WEB
from .core.hexgrid import HexGrid
from .core.store import atomic_write_text

SRC = RAW / "taiwan"
OUT = WEB / "data" / "tw"
RADIUS = 1.5  # km. Taiwan is ~36,000 km²: 1.5 km hexes (~5.8 km² each) give ~6,300 land hexes, enough for most urban districts
MARGIN = 25  # km of sea around the outermost island
BBOX = (118.1, 21.8, 122.1, 26.45)  # lon/lat window of the relief and land-cover downloads
PROJ = "+proj=laea +lat_0=23.7 +lon_0=121 +datum=WGS84 +units=m"
TO_MAP = Transformer.from_crs(4326, PROJ, always_xy=True)
FROM_MAP = Transformer.from_crs(PROJ, 4326, always_xy=True)
NEIGHBOURS = ("CHN",)  # Fujian's coast beside Kinmen and Matsu

# Esri Sentinel-2 land-cover legend colours -> world.json cover ids (as the Malaysia edition). 12 = water, 0 = none.
PALETTE = {
    (26, 91, 171): 12, (53, 130, 33): 2, (135, 209, 158): 8, (255, 219, 92): 7, (237, 2, 42): 9,
    (237, 233, 228): 10, (242, 250, 255): 11, (239, 207, 168): 5,
}

# 縣市 in the MOI code order; abbr is a short form for tight labels (新竹市/縣 and 嘉義市/縣 kept apart).
COUNTY_ABBR = {
    "臺北市": "北市", "新北市": "新北", "桃園市": "桃園", "臺中市": "中市", "臺南市": "南市", "高雄市": "高市",
    "基隆市": "基隆", "新竹市": "竹市", "嘉義市": "嘉市", "新竹縣": "竹縣", "苗栗縣": "苗栗", "彰化縣": "彰化",
    "南投縣": "南投", "雲林縣": "雲林", "嘉義縣": "嘉縣", "屏東縣": "屏東", "宜蘭縣": "宜蘭", "花蓮縣": "花蓮",
    "臺東縣": "臺東", "澎湖縣": "澎湖", "金門縣": "金門", "連江縣": "連江",
}
MUNICIPALITIES = ("臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市")  # 直轄市
PROVINCIAL_CITIES = ("基隆市", "新竹市", "嘉義市")  # 市 (縣級)
# The district or township that holds each government's seat: a city's banner sits there.
SEAT = {
    "臺北市": "信義區", "新北市": "板橋區", "桃園市": "桃園區", "臺中市": "西屯區", "臺南市": "安平區", "高雄市": "苓雅區",
    "基隆市": "中正區", "新竹市": "北區", "嘉義市": "東區",
    "新竹縣": "竹北市", "苗栗縣": "苗栗市", "彰化縣": "彰化市", "南投縣": "南投市", "雲林縣": "斗六市", "嘉義縣": "太保市",
    "屏東縣": "屏東市", "宜蘭縣": "宜蘭市", "花蓮縣": "花蓮市", "臺東縣": "臺東市", "澎湖縣": "馬公市", "金門縣": "金城鎮",
    "連江縣": "南竿鄉",
}
TOWN_CITY_FLOOR = 100_000  # a township in a 縣 with this many residents gets a banner of its own


def norm(name):
    """MOI files mix 台 and 臺; the map uses 臺 throughout."""
    return name.replace("台", "臺")


def write(name, data):
    atomic_write_text(OUT / f"{name}.json", json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False))


# --- TopoJSON (taiwan-atlas towns-10t.json) ------------------------------------------------------------------------
def topo_features(path, obj):
    topo = json.loads(path.read_text(encoding="utf8"))
    sx, sy = topo["transform"]["scale"]
    tx, ty = topo["transform"]["translate"]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((x * sx + tx, y * sy + ty))
        arcs.append(pts)

    def ring(indices):
        out = []
        for i in indices:
            pts = arcs[i] if i >= 0 else arcs[~i][::-1]
            out.extend(pts if not out else pts[1:])
        return out

    feats = []
    for g in topo["objects"][obj]["geometries"]:
        if g["type"] == "Polygon":
            geom = {"type": "Polygon", "coordinates": [ring(r) for r in g["arcs"]]}
        else:
            geom = {"type": "MultiPolygon", "coordinates": [[ring(r) for r in p] for p in g["arcs"]]}
        feats.append({"properties": g["properties"], "geometry": geom})
    return feats


def project(geometry):
    return shapely.transform(geometry, lambda c: np.column_stack(TO_MAP.transform(c[:, 0], c[:, 1])))


class MapProjection:
    """lon/lat -> map km (origin top-left, y down), as the other editions."""

    def __init__(self, west, north):
        self.west, self.north = west, north

    def __call__(self, lon, lat):
        x, y = TO_MAP.transform(lon, lat)
        return (np.asarray(x) - self.west) / 1000, (self.north - np.asarray(y)) / 1000

    def unshift(self, x, y):
        return self.west + np.asarray(x) * 1000, self.north - np.asarray(y) * 1000


def classify_points(geometries, xs, ys):
    result = np.full(len(xs), -1)
    point, geom = shapely.STRtree(geometries).query(shapely.points(xs, ys), predicate="intersects")
    result[point[::-1]] = geom[::-1]
    return result


def plurality(values):
    return Counter(values).most_common(1)[0][0]


def relief_grid():
    """ETOPO1 as a regular lat/lon array for bilinear sampling."""
    rows = np.loadtxt(SRC / "etopo1.csv", delimiter=",", skiprows=2)
    lats, lons = np.unique(rows[:, 0]), np.unique(rows[:, 1])
    grid = np.full((len(lats), len(lons)), np.nan)
    grid[np.searchsorted(lats, rows[:, 0]), np.searchsorted(lons, rows[:, 1])] = rows[:, 2]
    return lats, lons, grid


def bilinear(lats, lons, grid, lat, lon):
    fy = np.clip((lat - lats[0]) / (lats[1] - lats[0]), 0, len(lats) - 1.001)
    fx = np.clip((lon - lons[0]) / (lons[1] - lons[0]), 0, len(lons) - 1.001)
    y0, x0 = np.floor(fy).astype(int), np.floor(fx).astype(int)
    wy, wx = fy - y0, fx - x0
    return (grid[y0, x0] * (1 - wy) * (1 - wx) + grid[y0, x0 + 1] * (1 - wy) * wx
            + grid[y0 + 1, x0] * wy * (1 - wx) + grid[y0 + 1, x0 + 1] * wy * wx)


def sample_cover(lon, lat):
    with Image.open(SRC / "landcover.png") as image:
        pixels = np.asarray(image.convert("RGB"))
    encoded = np.zeros(pixels.shape[:2], dtype=np.int8)
    for rgb, cover in PALETTE.items():
        encoded[(pixels == rgb).all(axis=2)] = cover
    west, south, east, north = BBOX
    cols = np.floor((lon - west) * encoded.shape[1] / (east - west)).astype(int)
    rows = np.floor((north - lat) * encoded.shape[0] / (north - south)).astype(int)
    valid = (cols >= 0) & (cols < encoded.shape[1]) & (rows >= 0) & (rows < encoded.shape[0])
    samples = np.zeros(len(lon), dtype=np.int8)
    samples[valid] = encoded[rows[valid], cols[valid]]
    return samples


# Relief for 2 km hexes. The U.S. thresholds (std 85 / 260 m) are for 25 km hexes; here the spread is measured over a
# 19-point patch reaching 2 hex radii (~8 km across), so a hex's class reflects the ground around it.
def relief_class(mean, std):
    if mean >= 2700:
        return PEAKS
    if mean >= 1500 or std >= 250:
        return MOUNTAINS
    if mean >= 250 or std >= 70:
        return HILLS
    return FLAT


TW_RELIEF_TABLE = [
    {"id": FLAT, "name": "平原", "rule": "Mean under 250 m and spread under 70 m over the ~8 km patch around the hex."},
    {"id": HILLS, "name": "丘陵", "rule": "Mean ≥ 250 m or spread ≥ 70 m (ETOPO1, bilinear, 19 points ~8 km across)."},
    {"id": MOUNTAINS, "name": "山地", "rule": "Mean ≥ 1,500 m or spread ≥ 250 m."},
    {"id": PEAKS, "name": "高山", "rule": "Mean ≥ 2,700 m (alpine)."},
]


def build():
    pop = td.population()  # {towncode: {...}}
    feats = topo_features(SRC / "towns-10t.json", "towns")
    props = []
    for f in feats:
        p = f["properties"]
        props.append({"code": p["TOWNCODE"], "county": norm(p["COUNTYNAME"]), "town": norm(p["TOWNNAME"]),
                      "county_code": p["COUNTYCODE"], "eng": p["TOWNENG"], "county_eng": p["COUNTYENG"]})
    # Order towns by MOI code so county blocks are contiguous.
    order = sorted(range(len(props)), key=lambda i: props[i]["code"])
    props = [props[i] for i in order]
    feats = [feats[i] for i in order]
    shapes = [project(shape(f["geometry"]).buffer(0)) for f in feats]
    county_names = sorted({p["county"] for p in props}, key=lambda c: min(q["code"] for q in props if q["county"] == c))
    if set(county_names) != set(COUNTY_ABBR):
        raise ValueError(f"counties differ: {set(county_names) ^ set(COUNTY_ABBR)}")
    county_of = [county_names.index(p["county"]) for p in props]
    county_shapes = [unary_union([s for s, c in zip(shapes, county_of) if c == k]) for k in range(len(county_names))]

    west, south, east, north = np.asarray(shapely.total_bounds(shapes)) / 1000
    xy = MapProjection((west - MARGIN) * 1000, (north + MARGIN) * 1000)
    width, height = east - west + 2 * MARGIN, north - south + 2 * MARGIN
    grid = HexGrid.covering(width, height, RADIUS)
    cx, cy = np.asarray([grid.center(*grid.col_row(i)) for i in range(grid.size)]).T
    bearings = np.radians(np.arange(6) * 60 - 30)
    dx = np.r_[0, np.cos(bearings) * RADIUS * 0.6]
    dy = np.r_[0, np.sin(bearings) * RADIUS * 0.6]
    xs, ys = xy.unshift((cx[:, None] + dx).ravel(), (cy[:, None] + dy).ravel())
    lon, lat = (np.asarray(v) for v in FROM_MAP.transform(xs, ys))

    print(f"Sampling {grid.size} hexes at {RADIUS} km…", flush=True)
    sampled_county = classify_points(county_shapes, xs, ys)
    sampled_town = classify_points(shapes, xs, ys)
    ne = json.loads((SRC / "admin_0_countries.json").read_text(encoding="utf8"))["features"]
    window = shapely.box(*BBOX)
    neighbours = [project(shape(f["geometry"]).intersection(window)) for f in ne
                  if f["properties"]["ADM0_A3"] in NEIGHBOURS]
    foreign = classify_points(neighbours, xs, ys) >= 0
    cover_samples = sample_cover(lon, lat)
    kinds = np.where(sampled_county >= 0, sampled_county, np.where(foreign, -2, -1))

    # Elevation: 19-point patch per hex (centre, ring at 1 r, ring at 2 r), bilinear on ETOPO1.
    lats, lons, egrid = relief_grid()
    ring_b = np.radians(np.arange(6) * 60)
    ring_c = np.radians(np.arange(12) * 30 + 15)
    pdx = np.r_[0, np.cos(ring_b) * RADIUS, np.cos(ring_c) * RADIUS * 2]
    pdy = np.r_[0, np.sin(ring_b) * RADIUS, np.sin(ring_c) * RADIUS * 2]
    exs, eys = xy.unshift((cx[:, None] + pdx).ravel(), (cy[:, None] + pdy).ravel())
    elon, elat = (np.asarray(v) for v in FROM_MAP.transform(exs, eys))
    elev_patch = bilinear(lats, lons, egrid, elat, elon).reshape(grid.size, -1)
    # the hex's own 7 points for its mean height
    elev_own = bilinear(lats, lons, egrid, lat, lon).reshape(grid.size, 7)

    metrics = defaultdict(list)
    owners, county = [], []
    pct = {k: [] for k in ("forest", "crop", "pasture", "grass", "shrub", "wetland", "developed")}
    for i, points in enumerate(kinds.reshape(-1, 7)):
        votes = Counter(points.tolist())
        land = sum(n for k, n in votes.items() if k >= 0 or k == -2)
        owner = plurality([k for k in points if k >= 0 or k == -2]) if land >= 4 or points[0] >= 0 else -1
        owners.append(int(owner))
        tt = sampled_town[i * 7:i * 7 + 7]
        valid = [int(j) for j in tt if j >= 0 and owner >= 0 and county_of[j] == owner]
        county.append(plurality(valid) if valid else -1)
        own = [v for v in elev_own[i] if math.isfinite(v)]
        if owner != -1:
            patch = [max(v, 0) for v in elev_patch[i] if math.isfinite(v)]
            height_m = max(statistics.mean(own), 0) if own else 0
            relief = relief_class(height_m, statistics.pstdev(patch) if len(patch) > 1 else 0)
            metrics["elev"].append(round(height_m))
            metrics["elev_max"].append(round(max([0] + own)))
            metrics["relief"].append(relief)
            metrics["water"].append(LAND)
        else:
            below = [v for v in own if v < 0]
            metrics["elev"].append(round(statistics.mean(below)) if below else (-4000 if not own else 0))
            metrics["elev_max"].append(0)
            metrics["relief"].append(0)
            metrics["water"].append(OCEAN)
        sampled = cover_samples[i * 7:i * 7 + 7]
        cover = [int(v) for v in sampled if 0 < v < 12] if owner >= 0 else []
        group = Counter(cover)
        metrics["cover"].append(plurality(cover) if cover else 0)
        for key, amount in zip(pct, [group[2], group[7], 0, group[5], group[4], group[8], group[9]]):
            pct[key].append(round(100 * amount / len(cover)) if cover else 0)
    water = metrics["water"]
    for i in range(grid.size):
        if water[i] == OCEAN:
            near_land = any(water[j] == LAND for j in grid.neighbours(i))
            water[i] = COAST if near_land or metrics["elev"][i] > COAST_DEPTH_M else OCEAN

    states = [{"abbr": COUNTY_ABBR[c], "name": c, "code": next(p["county_code"] for p in props if p["county"] == c)}
              for c in county_names]
    counties = [{"geoid": p["code"], "name": p["town"], "state": p["county"]} for p in props]
    missing = [p["code"] for p in props if p["code"] not in pop]
    if missing:
        raise ValueError(f"no population for towns {missing}")

    area_km2 = [s.area / 1e6 for s in shapes]
    econ = td.Economy(props, pop)
    year = td.POP_YEAR
    state_data = []
    for k, c in enumerate(county_names):
        members = [i for i, ci in enumerate(county_of) if ci == k]
        state_data.append({**states[k], **econ.area_fields(members), "ranks": {}})
    places = city_sites(props, shapes, county_of, county_names, pop, grid, xy, owners, county, econ)
    td.add_ranks(state_data, places)
    cover_table = [{"id": 0, "key": "none", "name": "無資料"}] + [
        {"id": i, "key": key, "name": name if i != 2 else "森林", "color": color,
         "rule": "Dominant among Sentinel-2 land-cover samples (7 per hex)."}
        for i, key, name, color, _, _ in COVER if i not in (1, 3, 6)]
    water_table = [dict(t, rule=rule) for t, rule in zip(WATER_TABLE, (
        "At least 4 of the hex's 7 sample points fall on MOI town boundaries (or Natural Earth land for Fujian).",
        "Sea averaging more than 200 m deep and not beside land.",
        "Sea beside land, or averaging up to 200 m deep.",
        "Inland water (not drawn in this edition).",
    ))]
    write("world", dict(version=2, grid=grid.to_dict(), width=round(width, 1), height=round(height, 1), margin=MARGIN,
                        owner=owners, county=county, **metrics, pct=pct, states=states, counties=counties,
                        rivers=[], tables={"water": water_table, "relief": TW_RELIEF_TABLE, "cover": cover_table}))
    land_state(state_data, owners, pct, metrics["cover"])
    write("states", state_data)
    write("cities", places)
    nation_members = list(range(len(props)))
    write("nation", {
        "country": "Taiwan", "year": year, "vintage": f"內政部戶政司 {td.POP_LABEL}",
        "population_vintage": f"內政部戶政司 鄉鎮市區人口 {td.POP_LABEL}",
        "nation": econ.area_fields(nation_members), "yields": td.YIELDS, **econ.nation_meta()})
    write("lenses", {"vintage": td.LENS_VINTAGE, "groups": td.LENS_GROUPS,
                     "lenses": td.lenses(econ, props, area_km2, county, percentile_domain, DOMAIN_NOTE)
                     + td.land_lenses(pct, owners, percentile_domain, DOMAIN_NOTE)})
    write("counties", td.counties_table(econ, props, area_km2, county, district_cells(grid, xy, shapes, county),
                                        city_of_town(props, places)))
    for name, doc in td.extra_docs(econ, props, places, city_of_town(props, places)).items():
        write(name, doc)
    land = sum(1 for o in owners if o >= 0)
    empty = [p["town"] for i, p in enumerate(props) if i not in set(county)]
    print(f"Taiwan: {len(states)} 縣市, {len(counties)} 鄉鎮市區, {len(places)} cities, {grid.size} hexes "
          f"({grid.cols}×{grid.rows}), {land} land hexes; towns without a hex ({len(empty)}): {empty}")
    return grid, xy


def land_state(state_data, owners, pct, cover):
    for k, s in enumerate(state_data):
        cells = [i for i, o in enumerate(owners) if o == k and cover[i] > 0]
        s["land"] = {key: round(sum(pct[key][i] for i in cells) / len(cells) / 100, 3) for key in pct} if cells else None
        s["energy"] = None
        s["label"] = None


def district_cells(grid, xy, shapes, county):
    mine = defaultdict(list)
    for cell, i in enumerate(county):
        if i >= 0:
            mine[i].append(cell)
    cells = {}
    for i, s in enumerate(shapes):
        pt = s.representative_point()
        x, y = (float(v) for v in xy(*FROM_MAP.transform(pt.x, pt.y)))
        if mine[i]:
            cells[i] = min(mine[i], key=lambda c: math.dist(grid.center(*grid.col_row(c)), (x, y)))
        else:  # smaller than a hex: the nearest land hex
            cells[i] = grid.cell_at(x, y)
    return cells


def city_groups(props, county_of, county_names, pop):
    """Cities: each 直轄市 and 市 as a whole (all its districts); in each 縣, the seat township and every township of
    TOWN_CITY_FLOOR+ residents, each on its own."""
    groups = []
    for k, c in enumerate(county_names):
        members = [i for i, ci in enumerate(county_of) if ci == k]
        if c in MUNICIPALITIES or c in PROVINCIAL_CITIES:
            seat = next(i for i in members if props[i]["town"] == SEAT[c])
            groups.append({"id": f"tw-{props[seat]['county_code']}", "name": c.removesuffix("市"),
                           "full": f"{c} · {len(members)} 區", "members": [seat] + [i for i in members if i != seat],
                           "capital": c == "臺北市", "kind": "municipality" if c in MUNICIPALITIES else "city"})
        else:
            for i in members:
                if props[i]["town"] == SEAT[c] or pop[props[i]["code"]]["total"] >= TOWN_CITY_FLOOR:
                    groups.append({"id": f"tw-{props[i]['code']}", "name": props[i]["town"],
                                   "full": f"{c}{props[i]['town']}" + ("（縣治）" if props[i]["town"] == SEAT[c] else ""),
                                   "members": [i], "capital": False, "kind": "town"})
    return groups


def city_sites(props, shapes, county_of, county_names, pop, grid, xy, owners, county, econ):
    taken = set()
    out = []
    for g in city_groups(props, county_of, county_names, pop):
        members = g["members"]
        pt = shapes[members[0]].representative_point()
        x, y = (float(v) for v in xy(*FROM_MAP.transform(pt.x, pt.y)))
        cell = grid.cell_at(x, y)
        if cell < 0 or county[cell] not in members or cell in taken:
            mine = [c for c in range(grid.size) if county[c] == members[0] and c not in taken]
            if not mine:
                mine = [c for c in range(grid.size) if county[c] in members and c not in taken]
            if not mine:
                mine = [c for c in range(grid.size) if owners[c] >= 0 and c not in taken]
            cell = min(mine, key=lambda c: math.dist(grid.center(*grid.col_row(c)), (x, y)))
        taken.add(cell)
        fields = econ.area_fields(members)
        out.append(dict(id=g["id"], name=g["name"], full=g["full"],
                        states=[COUNTY_ABBR[props[members[0]]["county"]]],
                        metro=fields["population"] >= 500_000, capital=g["capital"],
                        x=round(x, 1), y=round(y, 1), cell=int(cell),
                        counties=sorted(props[i]["code"] for i in members),
                        footprint=sorted({c for c in range(grid.size) if county[c] in members} | {int(cell)}),
                        **fields))
    return sorted(out, key=lambda c: -c["population"])


def city_of_town(props, places):
    out = {}
    code_index = {p["code"]: i for i, p in enumerate(props)}
    for c in places:
        for code in c["counties"]:
            out[code_index[code]] = c["id"]
    return out


def record_provenance():
    manifest = json.loads((SRC / "manifest.json").read_text(encoding="utf8"))
    catalog = []
    for info in td.SOURCES:
        files = []
        for name in info["files"]:
            path = SRC / name
            entry = manifest[name]
            files.append({"file": name, "url": entry["url"], "retrieved": entry["retrieved"],
                          "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size})
        catalog.append({**{k: v for k, v in info.items() if k != "files"}, "files": files})
    return catalog


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    build()
    write("sources", record_provenance())


if __name__ == "__main__":
    main()
