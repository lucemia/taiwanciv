"""Taiwan edition figures: population (內政部戶政司), income (財政部財政資訊中心), the 2021 Industry and Service Census
(主計總處) and county unemployment (主計總處). Every figure is read from a file in data/raw/taiwan/; nothing is
estimated or filled in. A value a publisher withheld ((D)) or does not publish is null.
"""

from __future__ import annotations

import csv
import json
import math
import re
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict

from .core.paths import RAW

SRC = RAW / "taiwan"
POP_MONTH, BASE_MONTH = "11510", "10912"
POP_YEAR = 2026
POP_LABEL = "115年10月（2026年10月）"
BASE_LABEL = "109年12月（2020年12月）"
GROWTH_YEARS = [2020, 2026]
CENSUS_YEAR = 2021
INCOME_YEAR = 2023  # 112年度 income, filed in 2024
UNEMP_YEAR = 2025
LENS_VINTAGE = f"內政部戶政司 {POP_LABEL}；財政部 112年度綜所稅；主計總處 110年工業及服務業普查"


def norm(name):
    return name.replace("台", "臺").replace("　", "").replace(" ", "").strip()


# ------------------------------------------------------------------------------------------------ sources
LICENSE = "政府資料開放授權條款－第1版"
SOURCES = [
    {"id": "moi_boundaries", "title": "鄉鎮市區界線（TWD97經緯度），經 taiwan-atlas 轉為 TopoJSON",
     "publisher": "內政部國土測繪中心；taiwan-atlas（Daniel Kao, MIT）", "homepage": "https://data.gov.tw/dataset/7441",
     "license": f"{LICENSE}；taiwan-atlas 程式 MIT", "vintage": "taiwan-atlas 2021.9.20（368 鄉鎮市區）",
     "used_for": ["每個六角格屬於哪個縣市與鄉鎮市區", "面積與人口密度"],
     "description": "內政部鄉鎮市區界線，經 taiwan-atlas 以 1:10,000 簡化並量化為 TopoJSON；縣市界由鄉鎮合併而成。",
     "files": ["towns-10t.json"]},
    {"id": "moi_population", "title": "村里戶數、單一年齡人口（新增區域代碼）ODRP014",
     "publisher": "內政部戶政司", "homepage": "https://data.gov.tw/dataset/77132", "license": LICENSE,
     "vintage": f"{POP_LABEL}；成長基期 {BASE_LABEL}",
     "used_for": ["人口、人口變化、年齡結構（全國、縣市、鄉鎮、城市）"],
     "description": "戶籍登記人口，按村里與單一年齡；本圖依區域代碼前 8 碼加總到鄉鎮市區。是戶籍人口，不是常住人口。",
     "files": [f"ris_odrp014_{m}_p{p}.json" for m in (POP_MONTH, BASE_MONTH) for p in range(1, 5)]},
    {"id": "fia_income", "title": "綜稅綜合所得總額全國各縣市鄉鎮村里統計分析表（165-9）",
     "publisher": "財政部財政資訊中心", "homepage": "https://data.gov.tw/dataset/103066", "license": LICENSE,
     "vintage": "112年度（2023 年所得）",
     "used_for": ["所得透鏡（每納稅單位綜合所得中位數、平均數）"],
     "description": "綜合所得稅申報（含核定）資料，按納稅單位（戶）統計，金額為千元，本圖換算為元。只涵蓋有申報或核定的納稅單位，"
                    "不含免申報者，也不等於家戶可支配所得。",
     "files": ["fia_165_9_112.csv"]},
    {"id": "dgbas_census", "title": "110年工業及服務業普查：地區別統計表（場所單位經營概況－按行政區別分）",
     "publisher": "行政院主計總處", "homepage": "https://data.gov.tw/dataset/10905", "license": LICENSE,
     "vintage": "110年底（2021）",
     "used_for": ["金幣 Gold（全年生產總額）", "生產力 Production、科學 Science、文化 Culture（各行業年底從業員工）",
                  "City View 產業區（District）"],
     "description": "工業及服務業場所單位按所在地（工作地）統計，不含農林漁牧業與公共行政。小地區因保密標示 (D) 的數值本圖留空，"
                    "不推估。各縣市公布的行業表不完全相同，沒有表的行業在該縣市留空。",
     "files": ["census110_index.xml", "census110_national/t36.ods"]},
    {"id": "dgbas_unemployment", "title": "人力資源調查縣市別失業率", "publisher": "行政院主計總處",
     "homepage": "https://data.gov.tw/dataset/6640", "license": LICENSE, "vintage": f"{UNEMP_YEAR} 年平均",
     "used_for": ["縣市失業率"],
     "description": "人力資源調查的縣市年平均失業率；不含金門縣、連江縣（調查範圍為臺灣地區）。",
     "files": ["unemployment_county.xml"]},
    {"id": "esri_cover", "title": "Sentinel-2 10m Land Use/Land Cover", "publisher": "Impact Observatory, Microsoft and Esri",
     "homepage": "https://livingatlas.arcgis.com/landcover/", "license": "CC BY 4.0", "vintage": "最新年度圖層",
     "used_for": ["地形顏色與地貌符號", "森林、農地、建成區比例"],
     "description": "10 m 年度土地覆蓋，以約 220 m 影像匯出，每格取 7 點。", "files": ["landcover.png"]},
    {"id": "etopo", "title": "ETOPO1 Global Relief Model", "publisher": "NOAA NCEI（經 ERDDAP）",
     "homepage": "https://www.ncei.noaa.gov/products/etopo-global-relief-model", "license": "Public domain",
     "vintage": "ETOPO1, 1 arc-minute", "used_for": ["高度、起伏與水深"],
     "description": "1 弧分網格（約 1.8 km），本圖以雙線性內插取樣。", "files": ["etopo1.csv"]},
    {"id": "natural_earth", "title": "Natural Earth v5.1.2 admin 0 countries", "publisher": "Natural Earth",
     "homepage": "https://www.naturalearthdata.com/", "license": "Public domain", "vintage": "v5.1.2",
     "used_for": ["金門、馬祖對岸的陸地輪廓"], "description": "只用來畫出地圖邊緣的鄰近陸地。",
     "files": ["admin_0_countries.json"]},
]


# ------------------------------------------------------------------------------------------------ population
def _ris(month):
    by_town = defaultdict(lambda: defaultdict(int))
    for p in range(1, 5):
        doc = json.loads((SRC / f"ris_odrp014_{month}_p{p}.json").read_text(encoding="utf8"))
        for r in doc["responseData"]:
            code = r["district_code"][:8]
            t = by_town[code]
            t["total"] += int(r["people_total"])
            t["households"] += int(r["household_no"])
            for k, v in r.items():
                m = re.match(r"people_age_(\d{3}|100up)_[mf]$", k)
                if m:
                    age = 100 if m.group(1) == "100up" else int(m.group(1))
                    band = "child" if age < 15 else "elder" if age >= 65 else "working"
                    t[band] += int(v)
                    t[f"a{min(age // 5, 17)}"] += int(v)  # five-year bands, 85+ last
    return by_town


_POP = None


def population():
    """{towncode (8 digits): {total, households, child, working, elder, base, a0..a17}}"""
    global _POP
    if _POP is None:
        now, base = _ris(POP_MONTH), _ris(BASE_MONTH)
        _POP = {}
        for code, t in now.items():
            if sum(t[b] for b in ("child", "working", "elder")) != t["total"]:
                raise ValueError(f"age bands do not add up for {code}")
            _POP[code] = {**t, "base": base.get(code, {}).get("total")}
    return _POP


# ------------------------------------------------------------------------------------------------ income
def income():
    """{(county, town): {units, total (元), mean, median}} from the 合計 rows."""
    out = {}
    with (SRC / "fia_165_9_112.csv").open(encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            r = {k.lstrip("\ufeff"): v for k, v in r.items()}  # the BOM sits inside the first quoted header
            if r["村里"] != "合計" or r["縣市別"].endswith("其他"):
                continue
            name = norm(r["縣市別"])
            county, town = name[:3], name[3:]
            out[(county, town)] = {"units": int(r["納稅單位(戶)"]), "total": int(r["綜合所得總額"]) * 1000,
                                   "mean": int(r["平均數"]) * 1000, "median": int(r["中位數"]) * 1000}
    return out


# ------------------------------------------------------------------------------------------------ census
NS_T = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}"
NS_O = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"


def ods_rows(path):
    root = ET.fromstring(zipfile.ZipFile(path).read("content.xml"))
    out = []
    for r in root.iter(NS_T + "table-row"):
        cells = []
        for c in r:
            if c.tag not in (NS_T + "table-cell", NS_T + "covered-table-cell"):
                continue
            n = min(int(c.get(NS_T + "number-columns-repeated", "1")), 60)
            v = c.get(NS_O + "value")
            cells += [v if v is not None else "".join(c.itertext()).strip()] * n
        out.append(cells)
    return out


def _num(s):
    s = s.strip()
    if s in ("-", "－"):
        return 0.0
    try:
        return float(s.replace(",", ""))
    except ValueError:
        return None


def census_table(path):
    """{'總計' or town: (employees, production 元)} from one 場所單位經營概況－按行政區別分 table. The last three
    figures of a row are year-end persons engaged, total production (千元) and net fixed assets; (D) -> None."""
    out = {}
    for cells in ods_rows(path):
        label = next((norm(c) for c in cells[1:4] if norm(c)), "")
        if not label or not re.fullmatch(r"[一-鿿]+", label):
            continue
        vals = [c for c in cells[4:] if c.strip() and (c.strip() == "(D)" or _num(c) is not None)]
        if len(vals) < 4:
            continue
        emp, prod = vals[-3], vals[-2]
        out["總計" if label == "總計" else label] = (
            None if emp == "(D)" else _num(emp), None if prod == "(D)" else _num(prod) * 1000)
        if label == "總計" and "總計" in out and len(out) > 1:
            break  # a second 總計 starts a continuation block of another layout; ignore it
    return out


INDUSTRY_KEYS = {
    "製造業": "manufacturing", "營建工程業": "construction", "礦業及土石採取業": "mining",
    "電力及燃氣供應業": "utilities", "用水供應及污染整治業": "water", "批發及零售業": "retail",
    "運輸及倉儲業": "transportation", "住宿及餐飲業": "accommodation", "出版影音及資通訊業": "information",
    "金融及保險業、強制性社會安全": "finance", "不動產業": "real_estate", "專業、科學及技術服務業": "professional",
    "支援服務業": "admin", "教育業": "education",  # census: preschools, cram schools etc. only, not schools
    "醫療保健及社會工作服務業": "health",
    "藝術、娛樂及休閒服務業": "arts", "其他服務業": "other",
}
INDUSTRIES = {  # nation.json industries: key -> label (civ-style English kept for the engine's icons)
    "mining": "礦業及土石採取業", "manufacturing": "製造業", "utilities": "電力、燃氣及用水供應、污染整治業",
    "construction": "營建工程業", "retail": "批發及零售業", "transportation": "運輸及倉儲業",
    "accommodation": "住宿及餐飲業", "information": "出版影音及資通訊業", "finance": "金融及保險業",
    "real_estate": "不動產業", "professional": "專業、科學及技術服務業", "admin": "支援服務業", "education": "教育業",
    "health": "醫療保健及社會工作服務業", "arts": "藝術、娛樂及休閒服務業", "other": "其他服務業",
}


def census():
    """{county: {industry key or 'all': {'總計' or town: (emp, prod)}}}"""
    index = json.loads((SRC / "census110" / "index.json").read_text(encoding="utf8"))
    out = defaultdict(dict)
    for t in index:
        ind = re.sub(r"^[０-９0-9\s]+", "", t["industry"]).strip()
        key = "all" if ind == "工業及服務業" else INDUSTRY_KEYS.get(ind)
        if key is None:
            raise ValueError(f"unknown census industry {ind!r}")
        out[norm(t["county"])][key] = census_table(SRC / t["file"])
    # utilities = electricity & gas + water & remediation, only where both were published
    for county, tables in out.items():
        e, w = tables.pop("utilities", None), tables.pop("water", None)
        if e is not None and w is not None:
            tables["utilities"] = {k: (_add(e[k][0], w.get(k, (None,))[0]), None) for k in e if k in w}
    return out


def census_national():
    """{industry key or 'all': persons engaged, end of 2021} for the whole country (綜合報告 表36)."""
    out = {}
    for cells in ods_rows(SRC / "census110_national" / "t36.ods"):
        if len(cells) < 5:
            continue
        label = re.sub(r"[（(]註[)）]$", "", norm(cells[1]))
        key = "all" if label == "總計" else INDUSTRY_KEYS.get(label)
        if key and key not in out and _num(cells[4]) is not None:
            out[key] = _num(cells[4])
    out["utilities"] = out.pop("utilities") + out.pop("water")
    missing = set(INDUSTRIES) - set(out)
    if missing:
        raise ValueError(f"national census table lacks {missing}")
    return out


def _add(*xs):
    return None if any(x is None for x in xs) else sum(xs)


# ------------------------------------------------------------------------------------------------ unemployment
def unemployment():
    root = ET.parse(SRC / "unemployment_county.xml").getroot()
    rows = list(root)
    for r in rows:
        period = "".join(r[0].itertext()).strip() if len(r) else ""
        if period == str(UNEMP_YEAR):
            out = {}
            for el in r:
                m = re.match(r"(.+?[縣市])_", el.tag)
                if m and el.text and el.text.strip():
                    out[norm(m.group(1))] = float(el.text) / 100
            if out:
                return out
    raise ValueError(f"no {UNEMP_YEAR} row in the unemployment file")


# ------------------------------------------------------------------------------------------------ yields
YIELD_INDUSTRIES = {"food": [], "production": ["manufacturing", "construction"],
                    "science": ["professional", "information"], "culture": ["arts"]}
WORK_NOTE = ("110年工業及服務業普查的年底從業員工人數，按場所單位所在地（工作地）計，不是按居住地。"
             "小地區被保密 (D) 或該縣市沒有公布這個行業表時留空。")
YIELDS = [
    {"key": "food", "icon": "y-food", "emoji": "🌾", "label": "糧食 Food", "color": "#7fbf3f", "unit": "workers",
     "industries": [],
     "description": "本版沒有糧食：工商普查不含農林漁牧業，農林漁牧業普查的鄉鎮從業人口尚未接上，所以留空，不用其他數字代替。"},
    {"key": "production", "icon": "y-production", "emoji": "⚙️", "label": "生產力 Production", "color": "#d9823b",
     "unit": "workers", "industries": YIELD_INDUSTRIES["production"],
     "description": "製造業＋營建工程業從業員工。礦業及土石採取業只有少數縣市公布鄉鎮表，所以不計入。" + WORK_NOTE},
    {"key": "gold", "icon": "y-gold", "emoji": "💰", "label": "金幣 Gold", "color": "#f2c94c", "unit": "twd",
     "industries": [],
     "description": "110年（2021）工業及服務業場所單位的全年生產總額（新臺幣元），按場所所在地。這是生產總額（含中間投入），"
                    "不是 GDP 或附加價值；臺灣沒有官方的縣市 GDP。不含農林漁牧業與公共行政。"},
    {"key": "science", "icon": "y-science", "emoji": "🔬", "label": "科學 Science", "color": "#4fa3e0", "unit": "workers",
     "industries": YIELD_INDUSTRIES["science"],
     "description": "專業、科學及技術服務業＋出版影音及資通訊業從業員工。" + WORK_NOTE},
    {"key": "culture", "icon": "y-culture", "emoji": "🎭", "label": "文化 Culture", "color": "#b07ce0", "unit": "workers",
     "industries": YIELD_INDUSTRIES["culture"],
     "description": "藝術、娛樂及休閒服務業從業員工。" + WORK_NOTE},
]


class Economy:
    def __init__(self, props, pop):
        self.props, self.pop = props, pop
        self.inc = income()
        self.cen = census()
        self.cen_nat = census_national()
        self.unemp = unemployment()
        self.county_members = defaultdict(set)
        for i, p in enumerate(props):
            self.county_members[p["county"]].add(i)
        missing = [(p["county"], p["town"]) for p in props if (p["county"], p["town"]) not in self.inc]
        if missing:
            raise ValueError(f"no income row for {missing}")
        unmatched = []
        for county, tables in self.cen.items():
            towns = {self.props[i]["town"] for i in self.county_members[county]}
            for key, t in tables.items():
                unmatched += [(county, key, k) for k in t if k != "總計" and k not in towns]
        if unmatched:
            raise ValueError(f"census rows with no town: {unmatched[:10]}")

    def _census(self, members, key, part):
        """Sum of a census figure over members: whole counties use the county 總計 row (no (D) gaps); otherwise the
        towns' own rows, null if any is withheld or missing."""
        members = set(members)
        total = 0.0
        for county, cm in self.county_members.items():
            mine = members & cm
            if not mine:
                continue
            table = self.cen.get(county, {}).get(key)
            if table is None:
                return None
            if mine == cm:
                v = table.get("總計", (None, None))[part]
            else:
                vs = [table.get(self.props[i]["town"], (0.0, 0.0) if key != "all" else (None, None))[part]
                      for i in mine]
                v = None if any(x is None for x in vs) else sum(vs)
            if v is None:
                return None
            total += v
        return total

    def area_fields(self, members):
        pops = [self.pop[self.props[i]["code"]] for i in members]
        people = sum(p["total"] for p in pops)
        base = _add(*[p["base"] for p in pops])
        whole_nation = set(members) == set(range(len(self.props)))
        if whole_nation:
            jobs = {k: self.cen_nat[k] for k in INDUSTRIES}
        else:
            jobs = {k: self._census(members, k, 0) for k in INDUSTRIES}
        jobs = {k: (int(v) if v is not None else None) for k, v in jobs.items()}
        employed = self.cen_nat["all"] if whole_nation else self._census(members, "all", 0)
        gdp = self._census(members, "all", 1)
        yields = {"food": None, "gold": gdp}
        for y, keys in YIELD_INDUSTRIES.items():
            if keys:
                vs = [jobs.get(k) for k in keys]
                yields[y] = None if any(v is None for v in vs) else sum(vs)
        towns = [self.inc[(self.props[i]["county"], self.props[i]["town"])] for i in members]
        units = sum(t["units"] for t in towns)
        counties = {self.props[i]["county"] for i in members}
        whole = len(counties) == 1 and set(members) == self.county_members[next(iter(counties))]
        unemp = self.unemp.get(next(iter(counties))) if whole else None
        if len(counties) > 1 and set(members) == set(range(len(self.props))):
            unemp = None
        return {
            "population": people, "growth": round(people / base - 1, 4) if base else None,
            "growth_years": GROWTH_YEARS, "employed": int(employed) if employed is not None else None, "jobs": jobs,
            "median_income": towns[0]["median"] if len(towns) == 1 else None,
            "income_mean": round(sum(t["total"] for t in towns) / units) if units else None,
            "median_rent": None, "home_value": None,
            "unemployment": unemp, "unemployment_year": UNEMP_YEAR if unemp is not None else None,
            "rent_burden": None, "gdp": gdp, "gdp_year": CENSUS_YEAR if gdp is not None else None,
            "gdp_population": people if gdp is not None else None,
            "elder_share": round(sum(p["elder"] for p in pops) / people, 4),
            "child_share": round(sum(p["child"] for p in pops) / people, 4),
            "yields": yields,
        }

    def nation_meta(self):
        return {"gdp_vintage": "主計總處 110年工業及服務業普查，全年生產總額（2021）",
                "unemployment_vintage": f"主計總處 人力資源調查 {UNEMP_YEAR} 年（縣市）",
                "employed_year": CENSUS_YEAR, "employed_vintage": "110年工業及服務業普查（工作地）",
                "income_year": INCOME_YEAR, "income_vintage": "財政部 112年度綜合所得稅",
                "gdp_industries": {}, "industries": INDUSTRIES}


def add_ranks(states, places):
    def rank(items, value):
        have = sorted((i for i in items if value(i) is not None), key=lambda i: -value(i))
        return {id(i): r for r, i in enumerate(have, 1)}

    def value(c, key):
        if key == "gdp_per_capita":
            return c["gdp"] / c["gdp_population"] if c.get("gdp") is not None and c.get("gdp_population") else None
        return c.get(key) if key in ("population", "gdp", "growth") else (c.get("yields") or {}).get(key)

    for s in states:
        ranked_all = {key: rank(states, lambda s, key=key: s["yields"][key])
                      for key in ("food", "production", "gold", "science", "culture")}
        s["ranks"] = {k: r[id(s)] for k, r in ranked_all.items() if id(s) in r}
    for key in ("population", "gdp", "gdp_per_capita", "growth", "food", "production", "gold", "science", "culture"):
        ranked = rank(places, lambda c, key=key: value(c, key))
        for c in places:
            c.setdefault("ranks", {})[key] = ranked.get(id(c))
    for i, c in enumerate(places):
        near = sorted((abs(math.log(o["population"]) - math.log(c["population"])), j)
                      for j, o in enumerate(places) if j != i)
        c["peers"] = [places[j]["id"] for _, j in near[:5]]


# ------------------------------------------------------------------------------------------------ lenses
LENS_GROUPS = [{"id": "people", "name": "人口 People"}, {"id": "prosperity", "name": "經濟 Prosperity"},
               {"id": "land", "name": "土地 Land"}]
RAMP_POP = ["#1b1035", "#4b2377", "#9a3b8a", "#e0645e", "#f9b24a", "#fff3a8"]
RAMP_DIV = ["#23548b", "#508db3", "#efe1ae", "#c56d38", "#a92d2a"]
RAMP_OLD = ["#2a1b2e", "#4f2a55", "#7d3f78", "#b05f8f", "#dc96a8", "#f8dcd0"]
RAMP_KID = ["#1d2b3a", "#24506b", "#2f7f8f", "#5bb3a0", "#a6dcb0", "#eef8d8"]
RAMP_INC = ["#2b1a0e", "#5a3a12", "#8f6a1c", "#c9a227", "#f2d45c", "#fff6c2"]
RAMP_IND = ["#14202b", "#2c3e50", "#7a4a2a", "#c0662b", "#f08a3a", "#ffd29a"]
RAMP_SCI = ["#0f1b2d", "#173a5e", "#1f6390", "#3a93c3", "#7cc4e4", "#d6f0fb"]
RAMP_GREEN = ["#1b2a1b", "#24452a", "#2f6b3a", "#4f9a4f", "#8cc66b", "#d9f2a6"]
RAMP_BUILT = ["#1c1c22", "#3a3340", "#66505a", "#9a6b6b", "#d18f7c", "#ffd1b0"]


def lenses(econ, props, area_km2, county, domain, note):
    def spread(per_town):
        return [per_town[i] if i >= 0 else None for i in county]

    def lens(id, group, name, icon, emoji, unit, fmt, scale, higher, ramp, source, description, per_town, extra=None):
        values = spread(per_town)
        out = {"id": id, "group": group, "name": name, "icon": icon, "emoji": emoji, "unit": unit, "format": fmt,
               "scale": scale, "higher_is": higher, "ramp": ramp, "source": source,
               "description": description + note, "domain": domain(values, scale == "log"), "values": values}
        return {**out, **(extra or {})}

    pop = econ.pop
    codes = [p["code"] for p in props]
    towns = [econ.area_fields([i]) for i in range(len(props))]
    density = [round(pop[c]["total"] / a, 1) for c, a in zip(codes, area_km2)]
    growth = [t["growth"] for t in towns]
    inc = [econ.inc[(p["county"], p["town"])] for p in props]
    mfg_share = [(t["jobs"]["manufacturing"] / t["employed"]) if t["jobs"]["manufacturing"] is not None and t["employed"]
                 else None for t in towns]
    sci_share = [(t["yields"]["science"] / t["employed"]) if t["yields"]["science"] is not None and t["employed"]
                 else None for t in towns]
    jobs_per = [(t["employed"] / t["population"]) if t["employed"] is not None else None for t in towns]
    where = "（六角格取覆蓋最多面積的鄉鎮市區之值）"
    out = [
        lens("density", "people", "人口密度", "l-people", "👥", "人／km²", "int", "log", "neutral", RAMP_POP,
             "moi_population", f"戶籍人口（{POP_LABEL}）÷ 鄉鎮市區面積{where}。", density),
        lens("growth", "people", "人口變化", "l-growth", "📈", "%", "pct", "linear", "neutral", RAMP_DIV,
             "moi_population", f"戶籍人口 {BASE_LABEL} 到 {POP_LABEL} 的變化{where}。", growth),
        lens("older", "people", "高齡人口（65+）", "l-people", "🧓", "占戶籍人口", "pct", "linear", "neutral", RAMP_OLD,
             "moi_population", f"65 歲以上 ÷ 全部戶籍人口（{POP_LABEL}）{where}。", [t["elder_share"] for t in towns]),
        lens("children", "people", "兒童（0–14）", "l-people", "🧒", "占戶籍人口", "pct", "linear", "neutral", RAMP_KID,
             "moi_population", f"0–14 歲 ÷ 全部戶籍人口（{POP_LABEL}）{where}。", [t["child_share"] for t in towns]),
        lens("income", "prosperity", "所得中位數", "l-income", "💵", "元／納稅單位（年）", "usd", "linear", "good", RAMP_INC,
             "fia_income", "112年度綜合所得總額，每納稅單位（戶）的中位數；只含申報或核定的納稅單位，不是家戶可支配所得"
             f"{where}。", [t["median"] for t in inc],
             {"note": "綜所稅申報資料，不含免申報者；不是家戶可支配所得。"}),
        lens("income_mean", "prosperity", "所得平均數", "l-income", "💰", "元／納稅單位（年）", "usd", "log", "good", RAMP_INC,
             "fia_income", f"112年度綜合所得總額 ÷ 納稅單位數{where}。平均數受高所得者拉高，與中位數一起看。",
             [t["mean"] for t in inc]),
        lens("manufacturing", "prosperity", "製造業集中度", "l-industry", "🏭", "占當地從業員工", "pct", "linear", "neutral",
             RAMP_IND, "dgbas_census",
             f"製造業從業員工 ÷ 工業及服務業從業員工（110年底，按工作地）{where}。被保密 (D) 的鄉鎮留空。", mfg_share,
             {"note": "按工作地（場所所在地），不是居民的職業。"}),
        lens("science", "prosperity", "科技與專業服務集中度", "l-science", "🔬", "占當地從業員工", "pct", "linear",
             "neutral", RAMP_SCI, "dgbas_census",
             "（資訊通訊＋專業、科學及技術服務業）從業員工 ÷ 工業及服務業從業員工（110年底，按工作地）"
             f"{where}。該縣市未公布其中一個行業表或被保密時留空。", sci_share),
        lens("jobs", "prosperity", "工作地／居住人口比", "l-jobs", "💼", "從業員工 ÷ 戶籍人口", "float", "log", "neutral",
             RAMP_IND, "dgbas_census",
             f"工業及服務業從業員工（110年底，工作地）÷ 戶籍人口（{POP_LABEL}）{where}。大於 1 代表白天湧入的工作地；"
             "不含農業與公部門，年份也不同，只能看相對高低。", jobs_per),
    ]
    return out


def land_lenses(pct, owners, domain, note):
    def l(id, name, emoji, key, ramp, desc):
        values = [pct[key][i] / 100 if owners[i] >= 0 else None for i in range(len(owners))]
        return {"id": id, "group": "land", "name": name, "icon": "l-forest", "emoji": emoji, "unit": "占格內陸地",
                "format": "pct", "scale": "linear", "higher_is": "neutral", "ramp": ramp, "source": "esri_cover",
                "description": desc, "domain": [0, 1], "values": values}
    return [l("forest", "森林覆蓋", "🌲", "forest", RAMP_GREEN, "Sentinel-2 土地覆蓋中「樹木」的比例（每格 7 點取樣）。"),
            l("built", "建成區", "🏙️", "developed", RAMP_BUILT, "Sentinel-2 土地覆蓋中「建成區」的比例（每格 7 點取樣）。")]


# ------------------------------------------------------------------------------------------------ counties.json
def counties_table(econ, props, area_km2, county, cell_of, city_of):
    fields = [
        ("geoid", "鄉鎮市區代碼", "text", None, "moi_boundaries", "內政部 8 碼區域代碼。"),
        ("name", "鄉鎮市區", "text", None, "moi_boundaries", "名稱。"),
        ("state", "縣市", "text", None, "moi_boundaries", "所屬縣市。"),
        ("population", "人口", "int", "人", "moi_population", f"戶籍人口，{POP_LABEL}。"),
        ("land_km2", "面積", "km2", "km²", "moi_boundaries", "界線面積（等積投影）。"),
        ("density", "人口密度", "float", "人／km²", "moi_population", "人口 ÷ 面積。"),
        ("growth", "人口變化", "pct", None, "moi_population", f"{BASE_LABEL} → {POP_LABEL}。"),
        ("older", "65+ 比例", "pct", None, "moi_population", "65 歲以上 ÷ 人口。"),
        ("children", "0–14 比例", "pct", None, "moi_population", "0–14 歲 ÷ 人口。"),
        ("income", "所得中位數", "usd", "元／納稅單位", "fia_income", "112年度綜合所得總額中位數。"),
        ("income_mean", "所得平均數", "usd", "元／納稅單位", "fia_income", "112年度綜合所得總額平均數。"),
        ("gdp", "生產總額", "usd", "元", "dgbas_census", "110年工商普查全年生產總額（工作地）。"),
        ("employed", "從業員工", "int", "人", "dgbas_census", "110年底工業及服務業從業員工（工作地）。"),
        ("production", "生產力 Production", "int", "人", "dgbas_census", "製造業＋營建工程業從業員工。"),
        ("science", "科學 Science", "int", "人", "dgbas_census", "資訊通訊＋專業科學技術服務業從業員工。"),
        ("culture", "文化 Culture", "int", "人", "dgbas_census", "藝術、娛樂及休閒服務業從業員工。"),
        ("cbsa", "城市", "text", None, "moi_population", "所屬城市（cities.json id）。"),
        ("cell", "六角格", "int", None, "moi_boundaries", "代表此鄉鎮的陸地六角格。"),
    ]
    rows = []
    for i, p in enumerate(props):
        t = econ.area_fields([i])
        inc = econ.inc[(p["county"], p["town"])]
        rows.append([p["code"], p["town"], p["county"], t["population"], round(area_km2[i], 1),
                     round(t["population"] / area_km2[i], 1), t["growth"], t["elder_share"], t["child_share"],
                     inc["median"], inc["mean"], t["gdp"], t["employed"], t["yields"]["production"],
                     t["yields"]["science"], t["yields"]["culture"], city_of.get(i), cell_of.get(i)])
    return {"vintage": LENS_VINTAGE,
            "fields": [{"key": k, "label": l, "format": f, "unit": u, "higher_is": "neutral", "source": s,
                        "description": d} for k, l, f, u, s, d in fields],
            "columns": [f[0] for f in fields], "rows": rows}


# ------------------------------------------------------------------------------------------------ City View
def extra_docs(econ, props, places, city_of):
    from . import malaysia_cityview as cv

    nation = econ.area_fields(list(range(len(props))))
    nation_jobs = {k: v for k, v in nation["jobs"].items() if v is not None}
    known = [{**c, "jobs": {k: v for k, v in (c.get("jobs") or {}).items() if v is not None}} for c in places]
    doc = cv.districts_doc(known, nation_jobs, INDUSTRIES)
    doc["vintage"] = "主計總處 110年工業及服務業普查，年底從業員工（工作地）"
    doc["sources"] = ["dgbas_census"]
    doc["year"] = CENSUS_YEAR
    doc["rule"]["estimated"] = False
    doc["rule"]["county_note"] = "鄉鎮市區沒有產業區；產業區只畫在城市。"
    doc["rule"]["text"] = (f"當一個城市某類行業的從業員工占比，是全國占比的 {doc['rule']['min_lq']} 倍以上（區位商數 LQ），"
                           f"且人數至少 {doc['rule']['min_jobs']:,} 人或占 {doc['rule']['min_share']:.0%}，就畫出對應的產業區；"
                           f"每城最多 {doc['rule']['max_per_city']} 個。資料為 110年工商普查（工作地），不含農業與公部門。"
                           "產業區位置是示意，不是實際廠區位置。")
    for d in doc["catalog"]:  # the Malaysian catalog's wording
        for k in ("description", "text", "what"):
            if isinstance(d.get(k), str):
                d[k] = d[k].replace(" (including takaful)", "").replace("Malaysia", "Taiwan")
    for c in doc["cities"].values():
        if c and c.get("badge"):
            c["badge"]["text"] = c["badge"]["text"].replace("Malaysia's share of workers", "全國從業員工占比")
            c["badge"]["basis"] = "census"
    return {"districts": doc}
