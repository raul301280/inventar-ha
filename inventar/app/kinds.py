"""Kinds of things that need more than a name and a place.

Car tires, 3D printer filament, electronics (monitors, PCs, chargers, simulator
controllers), sprays and paints, sport, fishing and camping gear. Each kind has
its own fields, kept in the item's `extra`. Every item also has a condition
(works, broken, for parts...), an owner, a size and an expiry date.

The app draws the forms from KINDS (sent with the snapshot, so it works
offline too) and the AI fills the fields from what it reads on labels.
"""
import datetime as dt
import re

KINDS = {
    "roti": {
        "label": "Roți, anvelope",
        "size_hint": "205/55 R16 91V",
        "fields": [
            {"k": "car", "label": "Mașina", "type": "car"},
            {"k": "season", "label": "Sezon", "type": "select",
             "options": [["vara", "vară"], ["iarna", "iarnă"], ["all", "toate anotimpurile"]]},
            {"k": "rims", "label": "Jante", "type": "select",
             "options": [["aliaj", "aliaj"], ["otel", "oțel"], ["fara", "fără jante"]]},
            {"k": "dot", "label": "DOT (săptămâna și anul)", "placeholder": "2321"},
            {"k": "tread", "label": "Profil (mm)", "type": "number", "step": "0.5"},
        ],
    },
    "filament": {
        "label": "Filament 3D",
        "size_hint": "1,75 mm",
        "fields": [
            {"k": "material", "label": "Material", "type": "select",
             "options": [[m, m] for m in ("PLA", "PLA+", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PVA", "altul")]},
            {"k": "color", "label": "Culoare", "placeholder": "negru mat"},
            {"k": "brand", "label": "Marcă", "placeholder": "Bambu, eSun, Sunlu…"},
            {"k": "weight", "label": "Greutate (g)", "type": "number", "step": "50"},
            {"k": "left", "label": "Rămas (%)", "type": "number", "step": "5"},
            {"k": "opened", "label": "Deschis pe", "type": "date"},
            {"k": "dry", "label": "Ținut la uscat (pungă sau cutie cu silicagel)", "type": "check"},
        ],
    },
    "electronic": {
        "label": "Electronice, PC, încărcătoare",
        "size_hint": "27 inch",
        "fields": [
            {"k": "specs", "label": "Specificații", "placeholder": "i5-8500, 16 GB, SSD 512 GB · 27\" 1440p"},
            {"k": "for_device", "label": "Merge cu", "placeholder": "Laptop Lenovo T480, PC, PS5"},
            {"k": "power", "label": "Alimentare, ieșire", "placeholder": "19,5 V 3,33 A · USB-C 65 W"},
        ],
    },
    "chimice": {
        "label": "Spray-uri, vopsele, chimicale",
        "size_hint": "400 ml, 2,5 l",
        "fields": [
            {"k": "opened", "label": "Deschis pe", "type": "date"},
            {"k": "pao", "label": "Bun după deschidere (luni)", "type": "number", "step": "1"},
            {"k": "frost", "label": "Se strică dacă îngheață (pe bază de apă, silicon, adeziv)", "type": "check"},
        ],
    },
    "sport": {
        "label": "Sport, pescuit, camping",
        "size_hint": "38, 4 persoane",
        "fields": [
            {"k": "activity", "label": "Pentru", "type": "select",
             "options": [["pescuit", "pescuit"], ["patinaj", "patinaj"], ["schi", "schi, sanie"], ["camping", "camping"],
                         ["bicicleta", "bicicletă"], ["apa", "apă, înot"], ["altul", "altceva"]]},
        ],
    },
}

CONDITIONS = [["", "funcționează"], ["de verificat", "de verificat"], ["de reparat", "de reparat"], ["defect", "defect"],
              ["pentru piese", "pentru piese"], ["de vândut", "de vândut"], ["de aruncat", "de aruncat"]]
NOT_USABLE = {"defect", "pentru piese", "de aruncat"}


def _date(v):
    """YYYY-MM-DD, or YYYY-MM (last day of that month), or '' when it is not a date."""
    s = str(v or "").strip()
    m = re.match(r"^(\d{4})-(\d{2})(?:-(\d{2}))?", s)
    if not m:
        return ""
    y, mo = int(m.group(1)), int(m.group(2))
    try:
        if m.group(3):
            return dt.date(y, mo, int(m.group(3))).isoformat()
        nxt = dt.date(y + (mo == 12), mo % 12 + 1, 1)
        return (nxt - dt.timedelta(days=1)).isoformat()
    except ValueError:
        return ""


def clean(kind, extra):
    """Keep only a known kind and the fields that belong to it, with the right types."""
    kind = kind if kind in KINDS else ""
    if not kind or not isinstance(extra, dict):
        return kind, {}
    out = {}
    for f in KINDS[kind]["fields"]:
        v = extra.get(f["k"])
        if v in (None, ""):
            continue
        t = f.get("type")
        if t == "number":
            try:
                v = float(str(v).replace(",", "."))
            except ValueError:
                continue
            v = int(v) if v == int(v) else v
        elif t == "check":
            v = v is True or str(v).lower() in ("1", "true", "da", "yes", "on")
            if not v:
                continue
        elif t == "date":
            v = _date(v)
            if not v:
                continue
        elif t == "select":
            v = str(v).strip()
            keys = {o[0] for o in f["options"]}
            if v not in keys:
                low = {o[0].lower(): o[0] for o in f["options"]} | {o[1].lower(): o[0] for o in f["options"]}
                v = low.get(v.lower(), "")
            if not v:
                continue
        elif t == "car":
            v = int(v) if str(v).isdigit() else str(v)
        else:
            v = str(v).strip()[:120]
        out[f["k"]] = v
    return kind, out


def words(item) -> str:
    """Searchable text from an item's kind, fields, condition, owner and size."""
    kind = item.get("kind") or ""
    x = item.get("extra") or {}
    parts = [item.get("cond") or "", item.get("owner") or "", item.get("size") or ""]
    if kind in KINDS:
        parts.append(KINDS[kind]["label"])
        for f in KINDS[kind]["fields"]:
            v = x.get(f["k"])
            if v in (None, "", False) or f.get("type") in ("car", "date", "number"):
                continue
            if f.get("type") == "select":
                v = next((o[1] for o in f["options"] if o[0] == v), v)
            elif f.get("type") == "check":
                v = f["label"].split(" (")[0]
            parts.append(str(v))
    if kind == "roti":
        parts += ["anvelope", "cauciucuri", "Reifen", "Räder"]
    elif kind == "filament":
        parts += ["filament", "3D"]
    return " ".join(p for p in parts if p)


def clean_car(extra):
    """A car's own data: plate, TÜV month, oil change, km readings, other deadlines."""
    out = {}
    if not isinstance(extra, dict):
        return out

    def num(v):
        try:
            return int(float(str(v).replace(".", "").replace(",", ".") if isinstance(v, str) else v))
        except (TypeError, ValueError):
            return None

    if str(extra.get("plate") or "").strip():
        out["plate"] = str(extra["plate"]).strip().upper()[:20]
    m = re.match(r"^(\d{4})-(\d{1,2})", str(extra.get("tuv") or ""))
    if m and 1 <= int(m.group(2)) <= 12:
        out["tuv"] = f"{m.group(1)}-{int(m.group(2)):02d}"
    for k in ("oil_date", "km_date"):
        v = _date(extra.get(k))
        if v and len(str(extra.get(k))) >= 10:
            out[k] = v
    for k in ("oil_km", "oil_every_km", "oil_every_months", "km"):
        v = num(extra.get(k))
        if v is not None and v >= 0:
            out[k] = v
    log = []
    for p in extra.get("km_log") or []:
        if isinstance(p, (list, tuple)) and len(p) == 2 and _date(p[0]) and num(p[1]) is not None:
            log.append([_date(p[0]), num(p[1])])
    if log:
        out["km_log"] = sorted(log)[-24:]
    dls = []
    for d in extra.get("deadlines") or []:
        if isinstance(d, dict) and str(d.get("name") or "").strip() and _date(d.get("due")):
            dls.append({"name": str(d["name"]).strip()[:40], "due": _date(d["due"])})
    if dls:
        out["deadlines"] = dls[:12]
    return out
