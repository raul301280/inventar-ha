"""1.5.17: print an act on the home printer (HP and the like) over IPP, the protocol every network printer speaks.

No driver and no CUPS: the app sends the PDF itself (Print-Job). A printer that does not take PDF gets the pages as
JPEG pictures, when it takes those. Only the standard library and httpx, which the app already has."""
import struct

import httpx

PRINT_JOB = 0x0002
GET_ATTRS = 0x000B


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
        u = f"ipp://{u}/ipp/print"
    scheme, rest = u.split("://", 1)
    host, _, path = rest.partition("/")
    path = "/" + (path or "ipp/print")
    secure = scheme.lower() in ("ipps", "https")
    if ":" not in host:
        host += ":443" if secure and scheme.lower() == "https" else ":631"
    return f"{'ipps' if secure else 'ipp'}://{host}{path}", f"{'https' if secure else 'http'}://{host}{path}"


def _head(op: int, printer_uri: str, rid: int = 1) -> bytes:
    return (struct.pack(">BBHI", 1, 1, op, rid) + b"\x01"
            + _attr(0x47, "attributes-charset", "utf-8")
            + _attr(0x48, "attributes-natural-language", "ro")
            + _attr(0x45, "printer-uri", printer_uri))


def _parse(body: bytes) -> tuple[int, dict]:
    """The status code and the attributes of an IPP answer (values as text, sets as lists)."""
    if len(body) < 8:
        raise RuntimeError("imprimanta a răspuns gol")
    status = struct.unpack(">H", body[2:4])[0]
    attrs, i, last = {}, 8, None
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
        val = raw.decode(errors="replace") if tag >= 0x40 else int.from_bytes(raw, "big") if len(raw) in (1, 2, 4) else raw
        if name:
            last = name
            attrs[name] = val
        elif last:   # one more value of the same attribute
            attrs[last] = (attrs[last] if isinstance(attrs[last], list) else [attrs[last]]) + [val]
    return status, attrs


async def _send(url: str, data: bytes, timeout: float = 120) -> bytes:
    async with httpx.AsyncClient(verify=False, timeout=timeout) as c:
        r = await c.post(url, content=data, headers={"Content-Type": "application/ipp"})
        r.raise_for_status()
        return r.content


async def info(uri: str) -> dict:
    """What the printer says about itself: its name, whether it is ready, the formats it takes."""
    puri, url = _urls(uri)
    req = (_head(GET_ATTRS, puri)
           + _attr(0x44, "requested-attributes", "printer-make-and-model")
           + _extra(0x44, "printer-state") + _extra(0x44, "document-format-supported")
           + _extra(0x44, "printer-state-message") + b"\x03")
    status, a = _parse(await _send(url, req, 15))
    if status >= 0x0100:
        raise RuntimeError(f"imprimanta a refuzat (cod {status:#06x})")
    fmts = a.get("document-format-supported") or []
    fmts = fmts if isinstance(fmts, list) else [fmts]
    return {"model": a.get("printer-make-and-model") or "", "state": {3: "liberă", 4: "tipărește", 5: "oprită"}.get(a.get("printer-state"), ""),
            "message": a.get("printer-state-message") or "", "formats": [str(f) for f in fmts]}


async def print_doc(uri: str, data: bytes, fmt: str, job: str, user: str = "Inventar", copies: int = 1) -> None:
    puri, url = _urls(uri)
    req = (_head(PRINT_JOB, puri)
           + _attr(0x42, "requesting-user-name", (user or "Inventar")[:60])
           + _attr(0x42, "job-name", (job or "Act")[:120])
           + _attr(0x49, "document-format", fmt))
    if copies > 1:
        req += b"\x02" + _attr(0x21, "copies", struct.pack(">i", min(copies, 9)))
    status, a = _parse(await _send(url, req + b"\x03" + data))
    if status >= 0x0100:
        raise RuntimeError(a.get("status-message") or f"imprimanta a refuzat lucrarea (cod {status:#06x})")
