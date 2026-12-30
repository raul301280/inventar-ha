"""1.7.7: the same act put in twice (the same PDF saved once more, the same mail come again), found by what it holds:
its words, or the very pictures of its scanned pages. Never by its name or by who sent it: two acts from the same
sender with other data inside are two acts. Nothing here deletes or joins anything: the person chooses."""
import hashlib
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path

MIN_TEXT = 80      # fewer letters than this: the PDF has no text of its own (a scan); its pictures are compared instead
TIMEOUT = 120


def plain(text: str) -> str:
    """The words of a text, however the PDF was made: small letters, without accents, spaces or signs."""
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(ch for ch in t if not unicodedata.combining(ch)).lower()
    return " ".join(re.findall(r"[^\W_]+", t))


def _run(args: list, timeout: int = TIMEOUT) -> bytes:
    try:
        return subprocess.run(args, capture_output=True, timeout=timeout).stdout
    except Exception:   # a damaged or locked PDF, a tool missing: nothing to compare
        return b""


def _sha(b: bytes) -> str:
    return hashlib.sha1(b).hexdigest()


def _num(p: Path):
    m = re.search(r"-(\d+)\.", p.name)
    return (int(m.group(1)) if m else 0, p.name)


def pdf_images(path: Path) -> str:
    """The pictures inside a PDF (the pages of a scan, a logo, a signature) as they are stored in it, in their order;
    '' when it has none."""
    with tempfile.TemporaryDirectory() as d:
        _run(["pdfimages", "-all", str(path), str(Path(d) / "i")])
        files = sorted(Path(d).glob("i-*"), key=_num)
        if not files:
            return ""
        h = hashlib.sha1()
        for f in files:
            h.update(hashlib.sha1(f.read_bytes()).digest())
        return h.hexdigest()


def pdf_print(path: Path) -> dict:
    """What a PDF holds: its pages, its words (a hash, when it has text), the pictures in it, the file itself."""
    info = _run(["pdfinfo", str(path)], 60).decode("utf-8", "replace")
    m = re.search(r"^Pages:\s+(\d+)", info, re.M)
    words = plain(_run(["pdftotext", "-q", "-enc", "UTF-8", str(path), "-"]).decode("utf-8", "replace"))
    try:
        file = hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        file = ""
    return {"pages": int(m.group(1)) if m else 0, "tlen": len(words), "text": _sha(words.encode()) if len(words) >= MIN_TEXT else "",
            "img": pdf_images(path), "file": file}


def pdf_print_bytes(data: bytes) -> dict:
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "a.pdf"
        f.write_bytes(data)
        return pdf_print(f)


def photos_print(paths: list) -> dict:
    """An act of photographed pages: its photos as they are stored (the same photo put in twice is the same act)."""
    h, n = hashlib.sha1(), 0
    for p in paths:
        try:
            h.update(hashlib.sha1(Path(p).read_bytes()).digest())
            n += 1
        except OSError:
            pass
    return {"pages": n, "tlen": 0, "text": "", "img": h.hexdigest() if n else "", "file": ""}


def has_text(p: dict) -> bool:
    return bool(p and p.get("text"))


def same(a: dict, b: dict) -> str:
    """Why two prints are surely the same act ('file', 'text', 'pics'), or '' when they are not surely the same."""
    if not a or not b:
        return ""
    if a.get("file") and a.get("file") == b.get("file"):
        return "file"
    if has_text(a) or has_text(b):   # words decide: the same words, on as many pages, with the same pictures in them
        if a.get("text") == b.get("text") and a.get("pages") == b.get("pages") and a.get("img") == b.get("img"):
            return "text"
        return ""
    if a.get("img") and a.get("img") == b.get("img") and a.get("pages") == b.get("pages"):
        return "pics"
    return ""


def _amount(v) -> str:
    if v in (None, ""):
        return ""
    try:
        return f"{float(str(v).replace(',', '.')):.2f}"
    except ValueError:
        return plain(str(v))


def _data_key(it: dict) -> str:
    """What the AI read on an act: the same kind, sender, date and number (or sum). '' when too little was read."""
    x = it.get("extra") or {}
    frm, date, ref, amount = plain(str(x.get("from") or "")), str(x.get("date") or "").strip(), plain(str(x.get("ref") or "")), _amount(x.get("amount"))
    if not frm or not date or not (ref or amount):
        return ""
    return "|".join([str(x.get("doctype") or ""), frm, date, ref, amount])


def pair(a, b) -> str:
    a, b = sorted((int(a), int(b)))
    return f"{a}-{b}"


def groups(acts: list, prints: dict, no: set, placeholder: str = "") -> list:
    """The groups of acts that hold the same: [{"ids", "sure", "why", "keep"}], the sure ones first.
    acts: the acts one person sees; prints: id → print; no: the pairs the person said are not the same ("3-17").
    Sure: the same file, the same words page by page (and the same pictures in them), or the same scanned pictures.
    Maybe („uită-te tu”): the same words but other pictures in them (a signature, a stamp), or two scans without words
    with the same kind, sender, date and number read by the AI. Words that differ: never the same, whoever sent them;
    an act with words is only ever put together with acts that have the very same words (an invoice and its reminder
    stay apart, also when a scan looks like both)
    A paper on the shelf and a file only in the app are never put together (both are kept on purpose)."""
    acts = [a for a in acts if a.get("id") in prints]
    by_id = {a["id"]: a for a in acts}
    parent = {a["id"]: a["id"] for a in acts}
    sure_parent = dict(parent)

    def find(p, x):
        while p[x] != x:
            p[x] = p[p[x]]
            x = p[x]
        return x

    whys: dict = {}

    def link(x, y, why, sure):
        if x == y or pair(x, y) in no:
            return
        if bool((by_id[x].get("extra") or {}).get("digital")) != bool((by_id[y].get("extra") or {}).get("digital")):
            return
        parent[find(parent, x)] = find(parent, y)
        if sure:
            sure_parent[find(sure_parent, x)] = find(sure_parent, y)
        whys.setdefault(pair(x, y), why)

    buckets: dict = {}
    for a in acts:
        p = prints[a["id"]]
        for k in ("file", "text", "img"):
            if p.get(k):
                buckets.setdefault((k, p[k]), []).append(a["id"])
        dk = _data_key(a)
        if dk:
            buckets.setdefault(("data", dk), []).append(a["id"])
    for (k, _), ids in buckets.items():
        if len(ids) < 2:
            continue
        for i, x in enumerate(ids):
            for y in ids[i + 1:]:
                px, py = prints[x], prints[y]
                why = same(px, py)
                if why:
                    link(x, y, why, True)
                elif k == "text" and px.get("pages") == py.get("pages"):   # the same words, other pictures in them
                    link(x, y, "textpics", False)
                elif k == "data" and not has_text(px) and not has_text(py):   # two scans: nothing to compare but what the AI read
                    link(x, y, "data", False)
    comps: dict = {}
    for a in acts:
        comps.setdefault(find(parent, a["id"]), []).append(a["id"])
    out = []
    for ids in comps.values():
        if len(ids) < 2:
            continue
        ids.sort()
        sure = len({find(sure_parent, i) for i in ids}) == 1
        reasons = [whys[pair(x, y)] for i, x in enumerate(ids) for y in ids[i + 1:] if pair(x, y) in whys]
        order = ("file", "text", "pics") if sure else ("textpics", "data")
        why = next((r for r in order if r in reasons), reasons[0] if reasons else "")
        keep = min(ids, key=lambda i: (bool((by_id[i].get("extra") or {}).get("review")), by_id[i].get("name") == placeholder,
                                       by_id[i].get("created") or 0, i))
        out.append({"ids": ids, "sure": sure, "why": why, "keep": keep})
    out.sort(key=lambda g: (not g["sure"], str(by_id[g["keep"]].get("name") or "").lower(), g["keep"]))
    return out
