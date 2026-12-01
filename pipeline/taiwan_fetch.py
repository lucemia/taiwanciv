"""Download the Taiwan edition's raw inputs into data/raw/taiwan/ and log each file's URL and retrieval time in
manifest.json (sources.json is built from it). Files already present are kept unless --force.

    uv run python -m pipeline.taiwan_fetch [--force]
"""

from __future__ import annotations

import argparse
import json
import re
import time
import subprocess
import xml.etree.ElementTree as ET
from datetime import UTC, datetime

from .core.paths import RAW

SRC = RAW / "taiwan"
UA = "Mozilla/5.0 (taiwanciv data pipeline)"
POP_MONTH, BASE_MONTH = "11510", "10912"  # 115年10月 (latest published) and 109年12月 (growth baseline)
BBOX = (118.1, 21.8, 122.1, 26.45)
NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson"
CENSUS_INDEX = "https://ws.dgbas.gov.tw/001/Upload/461/relfile/11525/234063/mp07003a110.xml"

FILES = {
    "towns-10t.json": "https://cdn.jsdelivr.net/npm/taiwan-atlas@2021.9.20/towns-10t.json",
    "etopo1.csv": "https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo180.csv?altitude"
                  f"%5B({BBOX[1]}):1:({BBOX[3]})%5D%5B({BBOX[0]}):1:({BBOX[2]})%5D",
    "landcover.png": "https://ic.imagery1.arcgis.com/arcgis/rest/services/Sentinel2_10m_LandCover/ImageServer/"
                     f"exportImage?bbox={','.join(map(str, BBOX))}&bboxSR=4326&imageSR=4326&size=2000,2325"
                     "&format=png&f=image",
    "admin_0_countries.json": f"{NE}/ne_10m_admin_0_countries.geojson",
    "fia_165_9_112.csv": "https://www.fia.gov.tw/WEB/fia/ias/ias112/112_165-9.csv",
    "unemployment_county.xml": "https://ws.dgbas.gov.tw/001/Upload/461/relfile/11525/230038/mp0101a10.xml",
    "census110_index.xml": CENSUS_INDEX,
    # 綜合報告 表36: persons engaged by industry, whole country (fills industries some counties do not publish)
    "census110_national/t36.ods": "https://ws.dgbas.gov.tw/001/Upload/463/relfile/11059/233298/36.ods",
}
for month in (POP_MONTH, BASE_MONTH):
    for page in range(1, 5):
        FILES[f"ris_odrp014_{month}_p{page}.json"] = (
            f"https://www.ris.gov.tw/rs-opendata/api/v1/datastore/ODRP014/{month}?page={page}")


def get(url, path, force, manifest):
    if path.exists() and not force and path.name in manifest:
        return
    # curl, not urllib: several government hosts serve certificates without a Subject Key Identifier, which
    # Python 3.13's stricter verification rejects (curl still verifies the chain).
    subprocess.run(["curl", "-sSfL", "--max-time", "300", "-A", UA, "-o", str(path), url], check=True)
    data = path.read_bytes()
    manifest[str(path.relative_to(SRC))] = {
        "url": url, "retrieved": datetime.now(UTC).isoformat(timespec="seconds"), "bytes": len(data)}
    time.sleep(0.2)


CENSUS_TABLE = re.compile(r"表\s*[０-９0-9]+\s*(.+?)場所單位經營概況－按行政區別分")


def census_tables(index_path):
    """[(county, industry, url)] for every 地區別 table of establishment units by district: 工業及服務業 (all) and each
    大行業 the county publishes."""
    out = []
    for it in ET.parse(index_path).getroot():
        name = (it.findtext("資料項目") or "").strip()
        parts = name.split("\\")
        if len(parts) < 5 or parts[0] != "地區別統計表":
            continue
        m = CENSUS_TABLE.search(parts[-1].replace("　", " "))
        if m:
            out.append((parts[2], m.group(1).strip(), it.findtext("連結").strip()))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    SRC.mkdir(parents=True, exist_ok=True)
    (SRC / "census110").mkdir(exist_ok=True)
    (SRC / "census110_national").mkdir(exist_ok=True)
    mpath = SRC / "manifest.json"
    manifest = json.loads(mpath.read_text()) if mpath.exists() else {}
    try:
        for name, url in FILES.items():
            get(url, SRC / name, a.force, manifest)
        tables = census_tables(SRC / "census110_index.xml")
        index = []
        for n, (county, industry, url) in enumerate(tables):
            fname = f"census110/{n:04d}.ods"
            get(url, SRC / fname, a.force, manifest)
            index.append({"file": fname, "county": county, "industry": industry, "url": url})
        (SRC / "census110" / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1))
        print(f"{len(FILES)} files, {len(index)} census tables")
    finally:
        mpath.write_text(json.dumps(manifest, ensure_ascii=False, indent=1, sort_keys=True))


if __name__ == "__main__":
    main()
