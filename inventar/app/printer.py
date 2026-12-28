"""1.5.17: print an act on the home printer (HP and the like) over IPP, the protocol every network printer speaks.

No driver and no CUPS: the app sends the document itself (Print-Job). A printer that takes PDF gets the PDF. One that does
not (HP ENVY) gets PWG raster, the picture format of IPP Everywhere: the pages as pictures, all of an act in one job, so
that the copies come out in order and both sides of a sheet can be used (1.5.18: față-verso). The pictures are made and
sent a page at a time: a long act is never all in memory. A printer that takes neither gets the pages as JPEG, one job
a page, on one side only. Only the standard library, Pillow and httpx, which the app already has."""
import asyncio
import io
import re
import struct

import httpx
from PIL import Image, ImageOps

PRINT_JOB = 0x0002
GET_ATTRS = 0x000B

ASK = ("printer-make-and-model", "printer-state", "printer-state-reasons", "printer-state-message", "printer-is-accepting-jobs",
       "document-format-supported", "sides-supported", "copies-supported", "media-default", "print-scaling-supported",
       "multiple-document-handling-supported", "pwg-raster-document-resolution-supported",
       "pwg-raster-document-type-supported", "pwg-raster-document-sheet-back")

SIDES = ("one-sided", "two-sided-long-edge", "two-sided-short-edge")

# the sheets the pages are drawn on: PWG name → width, height in hundredths of a millimetre
MEDIA = {"iso_a4_210x297mm": (21000, 29700), "na_letter_8.5x11in": (21590, 27940), "iso_a5_148x210mm": (14800, 21000),
         "na_legal_8.5x14in": (21590, 35560)}


def _attr(tag: int, name: str, value) -> bytes:
    n = name.encode()
    v = value if isinstance(value, bytes) else str(value).encode()
    return struct.pack(">BH", tag, len(n)) + n + struct.pack(">H", len(v)) + v


def _extra(tag: int, value) -> bytes:
    """A further value of the attribute before (a set, like requested-attributes)."""
    v = value if isinstance(value, bytes) else str(value).encode()
    return struct.pack(">BH", tag, 0) + struct.pack(">H", len(v)) + v


def _urls(uri: str) -> tuple[str, str]:
    """ipp://host/ipp/print → (the printer-uri for the request, the http address to send it to)."""
    u = uri.strip()
    if "://" not in u:   # just the address of the printer
        host, _, path = u.partition("/")
        u = f"ipp://{host}/{path or 'ipp/print'}"
    scheme, rest = u.split("://", 1)
    host, _, path = rest.partition("/")
    path = "/" + (path or "ipp/print")
    secure = scheme.lower() in ("ipps", "https")
    if not re.search(r":\d+$", host):
        host += ":443" if secure and scheme.lower() == "https" else ":631"
    return f"{'ipps' if secure else 'ipp'}://{host}{path}", f"{'https' if secure else 'http'}://{host}{path}"


def _head(op: int, printer_uri: str, rid: int = 1) -> bytes:
    return (struct.pack(">BBHI", 1, 1, op, rid) + b"\x01"
            + _attr(0x47, "attributes-charset", "utf-8")
            + _attr(0x48, "attributes-natural-language", "ro")
            + _attr(0x45, "printer-uri", printer_uri))


def _value(tag: int, raw: bytes):
    if tag in (0x21, 0x23) and len(raw) == 4:   # integer, enum
        return struct.unpack(">i", raw)[0]
    if tag == 0x22 and raw:                      # boolean
        return bool(raw[0])
    if tag == 0x32 and len(raw) == 9:            # resolution: x, y, units (3 = per inch, 4 = per cm)
        x, y, u = struct.unpack(">iib", raw)
        return (round(x * 2.54), round(y * 2.54)) if u == 4 else (x, y)
    if tag == 0x33 and len(raw) == 8:            # rangeOfInteger
        return struct.unpack(">ii", raw)
    if tag >= 0x40:
        return raw.decode(errors="replace")
    if tag < 0x20:                               # unsupported, unknown, no-value
        return None
    return raw


def _parse(body: bytes) -> tuple[int, dict]:
    """The status code and the attributes of an IPP answer (sets as lists; what is inside collections is skipped)."""
    if len(body) < 8:
        raise RuntimeError("imprimanta a răspuns gol")
    status = struct.unpack(">H", body[2:4])[0]
    attrs, i, last, depth = {}, 8, None, 0
    while i < len(body):
        tag = body[i]
        i += 1
        if tag == 0x03:
            break
        if tag < 0x10:   # a group starts
            continue
        nl = struct.unpack(">H", body[i:i + 2])[0]
        name = body[i + 2:i + 2 + nl].decode(errors="replace")
        i += 2 + nl
        vl = struct.unpack(">H", body[i:i + 2])[0]
        raw = body[i + 2:i + 2 + vl]
        i += 2 + vl
        if tag == 0x34:      # a collection starts (media-col and the like): not needed here
            if depth == 0 and name:
                attrs[name], last = {}, None
            depth += 1
            continue
        if tag == 0x37:
            depth = max(0, depth - 1)
            continue
        if depth:
            continue
        val = _value(tag, raw)
        if name:
            last = name
            attrs[name] = val
        elif last:   # one more value of the same attribute
            attrs[last] = (attrs[last] if isinstance(attrs[last], list) else [attrs[last]]) + [val]
    return status, attrs


def _list(v) -> list:
    return v if isinstance(v, list) else [] if v is None else [v]


async def _send(url: str, data, timeout: float = 120) -> bytes:
    """data: the whole request, or the pieces of it as they are made (sent chunked, as IPP printers must accept)."""
    async with httpx.AsyncClient(verify=False, timeout=httpx.Timeout(timeout, connect=10)) as c:
        r = await c.post(url, content=data, headers={"Content-Type": "application/ipp"})
        r.raise_for_status()
        return r.content


REASONS = {"media-empty": "nu mai are hârtie", "media-needed": "nu mai are hârtie", "media-jam": "s-a blocat hârtia",
           "marker-supply-empty": "nu mai are cerneală", "toner-empty": "nu mai are cerneală", "door-open": "are o ușă deschisă",
           "cover-open": "are capacul deschis", "input-tray-missing": "n-are tava de hârtie", "offline": "e deconectată",
           "paused": "e pusă pe pauză", "shutdown": "se oprește", "spool-area-full": "are memoria plină"}


def problems(reasons) -> list[str]:
    """1.5.18: what keeps the printer from printing now, in words („nu mai are hârtie”). A report („-report”) or a
    warning („-warning”) is no reason not to send."""
    out = []
    for r in _list(reasons):
        r = str(r or "")
        if r.endswith("-report") or r.endswith("-warning") or r in ("none", ""):
            continue
        t = REASONS.get(r.removesuffix("-error"))
        if t and t not in out:
            out.append(t)
    return out


def parse_list(opt: str) -> list[dict]:
    """1.5.18: the printers of the option, separated by commas: „HP=192.168.1.50, ipp://10.0.0.5/ipp/print”."""
    out = []
    for part in re.split(r"[,;\n]", opt or ""):
        part = part.strip()
        if not part:
            continue
        name, _, uri = part.rpartition("=") if "=" in part and not part.lower().startswith(("ipp", "http")) else ("", "", part)
        out.append({"name": name.strip() or uri.strip(), "uri": uri.strip()})
    return out


async def info(uri: str, timeout: float = 15) -> dict:
    """What the printer says about itself: its name, whether it is ready, what it takes (formats, both sides, copies)."""
    puri, url = _urls(uri)
    req = _head(GET_ATTRS, puri) + _attr(0x44, "requested-attributes", ASK[0])
    for a in ASK[1:]:
        req += _extra(0x44, a)
    status, a = _parse(await _send(url, req + b"\x03", timeout))
    if status >= 0x0100:
        raise RuntimeError(f"imprimanta a refuzat (cod {status:#06x})")
    sides = [str(s) for s in _list(a.get("sides-supported"))]
    cop = a.get("copies-supported")
    reasons = problems(a.get("printer-state-reasons"))
    if a.get("printer-is-accepting-jobs") is False and "nu primește lucrări acum" not in reasons:
        reasons.append("nu primește lucrări acum")
    return {"model": a.get("printer-make-and-model") or "", "state": {3: "liberă", 4: "tipărește", 5: "oprită"}.get(a.get("printer-state"), ""),
            "message": a.get("printer-state-message") or "", "formats": [str(f) for f in _list(a.get("document-format-supported"))],
            "problems": reasons, "sides": sides, "duplex": any(s.startswith("two-sided") for s in sides),
            "copies_max": max(1, min(99, cop[1])) if isinstance(cop, tuple) else 99 if cop is None else max(1, min(99, int(cop or 1))),
            "media": str(a.get("media-default") or ""), "scaling": [str(s) for s in _list(a.get("print-scaling-supported"))],
            "collate": "separate-documents-collated-copies" in [str(s) for s in _list(a.get("multiple-document-handling-supported"))],
            "pwg": {"res": [r for r in _list(a.get("pwg-raster-document-resolution-supported")) if isinstance(r, tuple)],
                    "types": [str(t) for t in _list(a.get("pwg-raster-document-type-supported"))],
                    "back": str(a.get("pwg-raster-document-sheet-back") or "normal")}}


async def print_doc(uri: str, data, fmt: str, job: str, user: str = "Inventar", copies: int = 1, sides: str = "",
                    media: str = "", scaling: str = "", collate: bool = False) -> None:
    """Send one document as one job. data: its bytes, or an async iterator of its pieces (PWG raster, page by page)."""
    puri, url = _urls(uri)
    req = (_head(PRINT_JOB, puri)
           + _attr(0x42, "requesting-user-name", (user or "Inventar")[:60])
           + _attr(0x42, "job-name", (job or "Act")[:120])
           + _attr(0x49, "document-format", fmt))
    tpl = b""
    if copies > 1:
        tpl += _attr(0x21, "copies", struct.pack(">i", min(copies, 99)))
        if collate:   # 1, 2, 3, 1, 2, 3 and not 1, 1, 2, 2, 3, 3
            tpl += _attr(0x44, "multiple-document-handling", "separate-documents-collated-copies")
    if sides:
        tpl += _attr(0x44, "sides", sides)
    if media:
        tpl += _attr(0x44, "media", media)
    if scaling:
        tpl += _attr(0x44, "print-scaling", scaling)
    if tpl:
        req += b"\x02" + tpl
    req += b"\x03"
    if isinstance(data, (bytes, bytearray)):
        body = req + bytes(data)
    else:
        async def body():
            yield req
            async for piece in data:
                yield piece
        body = body()
    status, a = _parse(await _send(url, body, 300))
    if status >= 0x0100:
        raise RuntimeError(a.get("status-message") or f"imprimanta a refuzat lucrarea (cod {status:#06x})")


# ---------------- 1.5.18: PWG raster, the pages as pictures, both sides of a sheet in one job ----------------

def pwg_plan(p: dict, sides: str) -> dict | None:
    """How to draw the pages for this printer: resolution, colour or grey, the sheet, how the back is turned.
    None when it does not take PWG raster in a way known here."""
    if "image/pwg-raster" not in p.get("formats", []):
        return None
    types = p["pwg"]["types"]
    color = "srgb_8" in types
    if not color and "sgray_8" not in types:
        return None
    res = sorted({r[0] for r in p["pwg"]["res"] if r[0] == r[1]}) or [300]
    dpi = 300 if 300 in res else min((r for r in res if r >= 300), default=res[-1])
    media = p.get("media") if p.get("media") in MEDIA else "iso_a4_210x297mm"
    back, tumble = p["pwg"].get("back") or "normal", sides == "two-sided-short-edge"
    turn = ""   # how the back of a sheet is drawn, so it comes out the right way (PWG 5102.4, as Chromium does it)
    if sides == "two-sided-long-edge":
        turn = {"rotated": "rotate", "flipped": "flip-v"}.get(back, "")
    elif tumble:
        turn = {"manual-tumble": "rotate", "flipped": "flip-h"}.get(back, "")
    return {"dpi": dpi, "color": color, "media": media, "duplex": sides.startswith("two-sided"), "tumble": tumble, "turn": turn}


def _sheet(im: Image.Image, w: int, h: int, margin: int, color: bool, photo: bool = True) -> Image.Image:
    """The page on a white sheet: turned to the sheet's way, as big as it fits within the margins, in the middle.
    The paper of a photographed page becomes white (less ink, a clean page); a page of a PDF is left as it is."""
    im = ImageOps.exif_transpose(im)
    im = im.convert("RGB")
    if (im.width > im.height) != (w > h):
        im = im.rotate(90, expand=True)
    if photo:   # each colour on its own: a page in a room's warm light comes out white, not yellow
        im = ImageOps.autocontrast(im, cutoff=(1, 8))
        im.paste((255, 255, 255), (0, 0, im.width, im.height), im.convert("L").point(lambda v: 255 if v >= 242 else 0))
    if not color:
        im = im.convert("L")
    k = min((w - 2 * margin) / im.width, (h - 2 * margin) / im.height)
    im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
    page = Image.new(im.mode, (w, h), 255 if im.mode == "L" else (255, 255, 255))
    page.paste(im, ((w - im.width) // 2, (h - im.height) // 2))
    return page


_RUN = {3: re.compile(rb"(...)\1{1,127}|(?:(...)(?!\2)){1,128}", re.S), 1: re.compile(rb"(.)\1{1,127}|(?:(.)(?!\2)){1,128}", re.S)}


def _line(row: bytes, bpp: int) -> bytes:
    """One line of pixels, packed: a run of the same pixel is the count and the pixel; different ones, the count and them."""
    out = bytearray()
    for m in _RUN[bpp].finditer(row):
        s = m.group(0)
        n = len(s) // bpp
        if m.group(1) is not None:    # n pixels the same (2–128)
            out.append(n - 1)
            out += s[:bpp]
        elif n == 1:                  # one pixel on its own
            out.append(0)
            out += s
        else:                         # n different pixels (2–128)
            out.append(257 - n)
            out += s
    return bytes(out)


def _pixels(page: Image.Image) -> bytes:
    bpp = 3 if page.mode == "RGB" else 1
    raw, stride, h = page.tobytes(), page.width * bpp, page.height
    mv, out, y = memoryview(raw), bytearray(), 0
    while y < h:
        row = mv[y * stride:(y + 1) * stride]
        rep = 1
        while y + rep < h and rep < 256 and mv[(y + rep) * stride:(y + rep + 1) * stride] == row:
            rep += 1
        out.append(rep - 1)   # the same line rep times
        out += _line(bytes(row), bpp)
        y += rep
    return bytes(out)


def _header(plan: dict, w: int, h: int, back: bool, total: int) -> bytes:
    s = lambda t: t.encode().ljust(64, b"\0")
    colors = 3 if plan["color"] else 1
    wmm, hmm = MEDIA[plan["media"]]
    cross = feed = 1
    if back and plan["turn"] == "rotate":
        cross = feed = -1
    elif back and plan["turn"] == "flip-v":
        feed = -1
    elif back and plan["turn"] == "flip-h":
        cross = -1
    u = lambda v: v & 0xFFFFFFFF
    pw, ph = 72 * wmm // 2540, 72 * hmm // 2540                         # the sheet in points, as CUPS counts it (A4: 595 × 841)
    hd = s("PwgRaster") + s("") + s("") + s("")
    hd += struct.pack(">5I", 0, 0, 0, 0, 1 if plan["duplex"] else 0)      # AdvanceDistance, AdvanceMedia, Collate, CutMedia, Duplex
    hd += struct.pack(">2I", plan["dpi"], plan["dpi"])                   # HWResolution
    hd += struct.pack(">4I", 0, 0, pw, ph)                               # ImagingBoundingBox
    hd += struct.pack(">3I", 0, 0, 0)                                    # InsertSheet, Jog, LeadingEdge
    hd += struct.pack(">2I", 0, 0)                                       # Margins
    hd += struct.pack(">8I", 0, 0, 0, 0, 0, 0, 0, 0)                     # ManualFeed … OutputFaceUp
    hd += struct.pack(">2I", pw, ph)                                     # PageSize, in points
    hd += struct.pack(">3I", 0, 0, 1 if plan["tumble"] else 0)           # Separations, TraySwitch, Tumble
    hd += struct.pack(">12I", w, h, 0, 8, 8 * colors, w * colors, 0, 19 if colors == 3 else 18, 0, 0, 0, 0)
    hd += struct.pack(">I", colors)                                      # cupsNumColors
    hd += struct.pack(">7f", *([0.0] * 7))                               # BorderlessScalingFactor, PageSize, ImagingBBox
    hd += struct.pack(">16I", total, u(cross), u(feed), 0, 0, w, h, 0xFFFFFF, *([0] * 8))
    hd += struct.pack(">16f", *([0.0] * 16))
    hd += b"\0" * (16 * 64)                                              # cupsString
    hd += s("") + s("") + s(plan["media"])                               # MarkerType, RenderingIntent, PageSizeName
    assert len(hd) == 1796
    return hd


def sheet_px(plan: dict) -> tuple[int, int]:
    """The sheet in pixels at the printer's resolution (A4 at 300 dpi: 2480 × 3507)."""
    wmm, hmm = MEDIA[plan["media"]]
    return wmm * plan["dpi"] // 2540, hmm * plan["dpi"] // 2540


def pwg_page(im: Image.Image, plan: dict, n: int, total: int = 0, photo: bool = True) -> bytes:
    """Page n (from 0) of the document: its header and its pixels. With both sides, every second page is the back of a
    sheet and is turned the way the printer wants it."""
    w, h = sheet_px(plan)
    margin = round(plan["dpi"] * 5 / 25.4)   # 5 mm of white around, which every printer can print inside of
    page = _sheet(im, w, h, margin, plan["color"], photo)
    back = plan["duplex"] and n % 2 == 1
    if back and plan["turn"] == "rotate":
        page = page.transpose(Image.Transpose.ROTATE_180)
    elif back and plan["turn"] == "flip-v":
        page = page.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    elif back and plan["turn"] == "flip-h":
        page = page.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    return _header(plan, w, h, back, total) + _pixels(page)


def pwg_raster(pages: list, plan: dict, photo: bool = True) -> bytes:
    """The pages (pictures) as one PWG raster document, all at once (for a few pages and for the tests)."""
    return b"RaS2" + b"".join(pwg_page(im, plan, n, len(pages), photo) for n, im in enumerate(pages))


async def pwg_stream(pages, plan: dict, total: int = 0, photo: bool = True):
    """The same document as it is made: each picture is drawn and packed in a thread, while the printer takes the page
    before. pages: an iterator of pictures, made one at a time."""
    yield b"RaS2"
    it, n = iter(pages), 0
    while True:
        im = await asyncio.to_thread(next, it, None)
        if im is None:
            return
        yield await asyncio.to_thread(pwg_page, im, plan, n, total, photo)
        n += 1


def jpeg(im: Image.Image) -> bytes:
    b = io.BytesIO()
    ImageOps.exif_transpose(im).convert("RGB").save(b, "JPEG", quality=90)
    return b.getvalue()
