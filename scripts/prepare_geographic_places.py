"""Download GeoNames settlements and prepare a deterministic, attributed seed input.

Uses the full Philippines country extract for small settlements and cities500 for
worldwide coverage. No synthetic coordinates or invented place names are used.
"""

import argparse
import hashlib
import io
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

BASE_URL = "https://download.geonames.org/export/dump/"


def download(name, cache):
    target = cache / name
    if not target.exists():
        request = Request(BASE_URL + name, headers={"User-Agent": "Chumme geographic community setup"})
        temporary = target.with_suffix(target.suffix + ".part")
        print("Downloading", name, flush=True)
        with urlopen(request, timeout=120) as response, temporary.open("wb") as out:
            while chunk := response.read(1024 * 1024):
                out.write(chunk)
        temporary.replace(target)
    return target


def load_names(path):
    result = {}
    with path.open(encoding="utf-8") as source:
        for line in source:
            fields = line.rstrip("\n").split("\t")
            if len(fields) >= 2:
                result[fields[0]] = fields[1]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "prisma/seed-assets/geography")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    cache = args.output / "cache"
    cache.mkdir(exist_ok=True)
    region_names = load_names(download("admin1CodesASCII.txt", cache))
    area_names = load_names(download("admin2Codes.txt", cache))
    places = {}
    sources = []
    for archive_name, member_name, only_country in [("cities500.zip", "cities500.txt", None), ("PH.zip", "PH.txt", "PH")]:
        archive = download(archive_name, cache)
        sources.append({"url": BASE_URL + archive_name, "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()})
        municipalities = {}
        if only_country == "PH":
            with ZipFile(archive) as zipped, zipped.open(member_name) as raw:
                for line in io.TextIOWrapper(raw, encoding="utf-8"):
                    fields = line.rstrip("\n").split("\t")
                    if len(fields) >= 19 and fields[6] == "A" and fields[7] == "ADM3":
                        municipalities[".".join([fields[8], fields[10], fields[11], fields[12]])] = fields[1]
        with ZipFile(archive) as zipped, zipped.open(member_name) as raw:
            for line in io.TextIOWrapper(raw, encoding="utf-8"):
                fields = line.rstrip("\n").split("\t")
                if len(fields) < 19 or fields[6] != "P" or fields[7] in {"PPLH", "PPLQ", "PPLW", "PPLCH"}:
                    continue
                country = fields[8]
                if len(country) != 2 or (only_country and country != only_country):
                    continue
                lat, lng = float(fields[4]), float(fields[5])
                if not (-90 <= lat <= 90 and -180 <= lng <= 180):
                    continue
                region_key = country + "." + fields[10]
                places[int(fields[0])] = {
                    "id": fields[0], "name": fields[1], "asciiName": fields[2],
                    "country": country, "region": region_names.get(region_key, ""),
                    "area": municipalities.get(region_key + "." + fields[11] + "." + fields[12], area_names.get(region_key + "." + fields[11], "")),
                    "latitude": lat, "longitude": lng, "featureCode": fields[7],
                }
    counts = Counter(place["country"] for place in places.values())
    target = args.output / "places.jsonl"
    temporary = target.with_suffix(".jsonl.part")
    with temporary.open("w", encoding="utf-8", newline="\n") as out:
        for place in sorted(places.values(), key=lambda place: (place["country"] != "PH", place["country"], int(place["id"]))):
            out.write(json.dumps(place, ensure_ascii=False, separators=(",", ":")) + "\n")
    temporary.replace(target)
    manifest = {
        "preparedAt": datetime.now(timezone.utc).isoformat(),
        "attribution": "Geographical data from GeoNames (https://www.geonames.org/), CC BY 4.0. Filtered and normalized by Chumme.",
        "license": "https://creativecommons.org/licenses/by/4.0/", "sources": sources,
        "places": len(places), "countries": dict(sorted(counts.items())),
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
    }
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"places": len(places), "philippines": counts["PH"], "countries": len(counts), "output": str(target)}))


if __name__ == "__main__":
    main()
