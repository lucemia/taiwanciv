"""2026 local elections (115年直轄市長、縣市長選舉, 2026-11-28) by township, from the Central Election Commission's
election database (db.cec.gov.tw), for the election-war game (web/game.html).

    uv run python -m pipeline.taiwan_election          # download (cached) + build web/data/tw/election.json

Only the published counts are used: each township's mayoral candidates and their votes. Nothing is estimated.
Every downloaded file's URL, retrieval time and SHA-256 go into election.json `sources`.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import UTC, datetime

from .core.paths import RAW, WEB

SRC = RAW / "taiwan" / "cec2026"
OUT = WEB / "data" / "tw" / "election.json"
BASE = "https://db.cec.gov.tw/static/elections"
UA = "Mozilla/5.0 (taiwanciv data pipeline)"
VOTE_DATE = "2026-11-28"
# subject id -> (theme name the list must carry, label)
SUBJECTS = {"C1": "115年直轄市長選舉", "C2": "115年縣市長選舉"}


def curl(url, path):
    if not path.exists():
        subprocess.run(["curl", "-sSfL", "--max-time", "120", "-A", UA, "-o", str(path), url], check=True)
        manifest = json.loads((SRC / "manifest.json").read_text()) if (SRC / "manifest.json").exists() else {}
        manifest[path.name] = {"url": url, "retrieved": datetime.now(UTC).isoformat(timespec="seconds")}
        (SRC / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1, sort_keys=True))
    return json.loads(path.read_text(encoding="utf8"))


def fetch():
    """{subject: (theme_id, [rows of every township])}"""
    SRC.mkdir(parents=True, exist_ok=True)
    out = {}
    for subject, theme_name in SUBJECTS.items():
        listing = curl(f"{BASE}/list/ELC_{subject}.json", SRC / f"list_{subject}.json")
        theme = next(t for a in listing for t in a["theme_items"] if t["theme_name"] == theme_name)
        if theme["vote_date"] != VOTE_DATE or not theme["has_data"]:
            raise ValueError(f"{theme_name}: unexpected listing {theme}")
        tid = theme["theme_id"]
        areas = curl(f"{BASE}/data/areas/ELC/{subject}/00/{tid}/C/00_000_00_000_0000.json", SRC / f"areas_{subject}.json")
        rows = []
        for a in next(iter(areas.values())):
            key = f"{a['prv_code']}_{a['city_code']}_00_000_0000"
            d = curl(f"{BASE}/data/tickets/ELC/{subject}/00/{tid}/D/{key}.json", SRC / f"tickets_{subject}_{key}.json")
            rows += next(iter(d.values()))
        out[subject] = (tid, rows)
    return out


def norm(s):
    return s.replace("台", "臺").strip()


def build():
    data = fetch()
    world = json.loads((WEB / "data" / "tw" / "world.json").read_text(encoding="utf8"))
    towns = world["counties"]
    index = {t["geoid"]: i for i, t in enumerate(towns)}
    by_town = {}
    for subject, (_, rows) in data.items():
        for r in rows:
            code = f"{r['ris_prv_code']}{r['ris_city_code']}{r['ris_dept_code']}"
            if code not in index:
                raise ValueError(f"no map town for CEC area {code} {r['area_name']}")
            t = by_town.setdefault(code, {"subject": subject, "cands": []})
            t["cands"].append({"no": r["cand_no"], "name": r["cand_name"], "party": norm(r["party_name"]),
                               "votes": int(r["ticket_num"])})
    missing = [t["state"] + t["name"] for t in towns if t["geoid"] not in by_town]
    if missing:
        raise ValueError(f"towns without results: {missing}")
    out_towns = []
    for t in towns:
        e = by_town[t["geoid"]]
        cands = sorted(e["cands"], key=lambda c: c["no"])
        top = max(c["votes"] for c in cands)
        winners = [c for c in cands if c["votes"] == top]
        out_towns.append({"geoid": t["geoid"], "name": t["name"], "county": t["state"], "subject": e["subject"],
                          "total": sum(c["votes"] for c in cands),
                          "winner": winners[0]["no"] if len(winners) == 1 else None, "cands": cands})
    sources = []
    manifest = json.loads((SRC / "manifest.json").read_text())
    for name, entry in sorted(manifest.items()):
        p = SRC / name
        sources.append({"file": name, "url": entry["url"], "retrieved": entry["retrieved"],
                        "sha256": hashlib.sha256(p.read_bytes()).hexdigest(), "bytes": p.stat().st_size})
    doc = {
        "title": "115年直轄市長選舉、115年縣市長選舉（2026-11-28）鄉鎮市區開票結果",
        "publisher": "中央選舉委員會 選舉資料庫",
        "homepage": "https://db.cec.gov.tw/",
        "vote_date": VOTE_DATE,
        "note": "每個鄉鎮市區的直轄市長或縣市長候選人得票數，依中選會選舉資料庫開票結果；本檔只做整理，不做推估。",
        "towns": out_towns, "sources": sources,
    }
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    ties = [t["county"] + t["name"] for t in out_towns if t["winner"] is None]
    print(f"{len(out_towns)} towns, {len(sources)} files; ties: {ties or 'none'}")


if __name__ == "__main__":
    build()
