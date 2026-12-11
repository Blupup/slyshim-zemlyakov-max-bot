"""Build the offline region 44 settlement directory from a full FNS GAR ZIP."""
import argparse
import io
import json
import re
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path


class RemoteZip(io.RawIOBase):
    """Read only the ZIP index and selected compressed members over HTTPS."""

    def __init__(self, url):
        self.url = url
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=30) as reply:
            self.size = int(reply.headers["Content-Length"])
            self.etag = reply.headers.get("ETag")
        self.position = 0
        self.start = 0
        self.buffer = b""

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=0):
        self.position = (0, self.position, self.size)[whence] + offset
        return self.position

    def read(self, count=-1):
        count = self.size - self.position if count < 0 else min(count, self.size - self.position)
        if count <= 0:
            return b""
        start = self.position
        if not (self.start <= start and start + count <= self.start + len(self.buffer)):
            end = min(self.size, start + max(count, 1024 * 1024)) - 1
            headers = {"Range": f"bytes={start}-{end}"}
            if self.etag:
                headers["If-Match"] = self.etag
            request = urllib.request.Request(self.url, headers=headers)
            with urllib.request.urlopen(request, timeout=60) as reply:
                if reply.status != 206 or reply.headers.get("Content-Range") != f"bytes {start}-{end}/{self.size}":
                    raise ValueError("The server did not return the requested ZIP byte range")
                self.buffer = reply.read(end - start + 1)
            self.start = start
        self.position += count
        return self.buffer[start - self.start:start - self.start + count]


def member(archive, pattern):
    matches = [name for name in archive.namelist() if re.fullmatch(pattern, name, re.I)]
    if len(matches) != 1:
        raise ValueError(f"Expected one GAR member matching {pattern}, found {matches}")
    return matches[0]


def records(archive, name, tag):
    with archive.open(name) as source:
        events = ET.iterparse(source, events=("start", "end"))
        _, root = next(events)
        for event, element in events:
            if event == "end" and element.tag == tag:
                yield element.attrib
                root.clear()


def current(row):
    return row.get("ISACTIVE") == "1" and row.get("ISACTUAL", "1") == "1"


def generate(archive, source):
    object_file = member(archive, r"(?:.*/)?44/AS_ADDR_OBJ_\d+[^/]*\.XML")
    hierarchy_file = member(archive, r"(?:.*/)?44/AS_ADM_HIERARCHY_\d+[^/]*\.XML")
    objects = {row["OBJECTID"]: row for row in records(archive, object_file, "OBJECT") if current(row)}
    settlements = {key: row for key, row in objects.items() if row["LEVEL"] in {"5", "6"}}
    paths = {row["OBJECTID"]: row["PATH"].split(".")[:-1]
             for row in records(archive, hierarchy_file, "ITEM") if current(row) and row["OBJECTID"] in settlements}
    data = []
    for key, row in settlements.items():
        if key not in paths:
            raise ValueError(f"Missing administrative hierarchy for active object {key}")
        parents = [objects[id] for id in paths[key] if id in objects and objects[id]["LEVEL"] in {"2", "3", "4", "5", "6"}]
        district = ", ".join(f"{p['TYPENAME']} {p['NAME']}" for p in parents) or "Костромская область"
        data.append({"id": key, "guid": row["OBJECTGUID"], "name": row["NAME"],
                     "type": row["TYPENAME"], "district": district})
    if not data or not any(row["name"] == "Кологрив" for row in data):
        raise ValueError("The archive does not contain the region 44 settlement directory")
    data.sort(key=lambda row: (row["name"].casefold(), row["district"].casefold(), int(row["id"])))
    return {"region": "44", "source": source, "member": object_file, "settlements": data}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", help="Full GAR ZIP path or official HTTPS URL")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "data" / "settlements.json")
    args = parser.parse_args()
    remote = args.archive.startswith("https://")
    with zipfile.ZipFile(RemoteZip(args.archive) if remote else args.archive) as archive:
        result = generate(archive, args.archive if remote else Path(args.archive).name)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temp = args.output.with_suffix(".tmp")
    temp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(args.output)
    print(f"GAR 44: {len(result['settlements'])} settlements")


if __name__ == "__main__":
    main()
