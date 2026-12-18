"""Seasonal boxes: which seasons matter now.

A season is "now" when today falls in its usual window (Christmas from late
November, garden from March, ...) or when one of the user's Home Assistant
calendars has a matching event in the next weeks (Easter, a birthday, a
camping holiday). Boxes are matched to a season by their "seasonal" field or,
when that is empty, by the words in their theme and name. Things that are not in
a seasonal box (skates, a fishing rod on the wall) are matched by their name,
search words and, for sport gear, what they are for.
"""
import datetime as dt
import re
import unicodedata

LEAD_DAYS = 21      # how early a calendar event brings its boxes forward
AFTER_DAYS = 30     # how long after a season the "put it back" hint stays


def norm(s: str) -> str:
    s = (s or "").lower().replace("ß", "ss")
    s = "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


# key, label, words in a box's theme/name, words in a calendar event, usual window ((m, d), (m, d))
SEASONS = [
    ("craciun", "Crăciun",
     ["craciun", "christmas", "weihnacht", "advent", "brad", "tannenbaum", "nikolaus", "revelion", "silvester"],
     ["craciun", "christmas", "weihnacht", "advent", "nikolaus", "mos nicolae"], ((11, 20), (1, 10))),
    ("paste", "Paște",
     ["ostern", "osterdeko", "easter", "pascal", "oua de paste", "decoratiuni paste", "decoratiuni de paste", "decor paste"],
     ["paste", "pastele", "pasti", "easter", "ostern", "inviere", "ostersonntag", "ostermontag"], None),
    ("halloween", "Halloween", ["halloween", "dovleac", "kurbis"], ["halloween"], ((10, 1), (11, 2))),
    ("iarna", "iarnă",
     ["iarna", "zapada", "sanie", "sanii", "saniut", "schlitten", "schnee", "winter", "lanturi", "schneeketten", "ski", "schi",
      "skischuh", "skibrille", "skihelm", "skistock", "skijacke", "patin", "schlittschuh", "eislauf"],
     ["schi", "ski", "skiurlaub", "patinaj", "patinoar", "eislauf"], ((11, 1), (3, 15))),
    ("gradina", "grădină",
     ["gradina", "garten", "gratar", "grill", "furtun", "schlauch", "seminte", "samen"], [], ((3, 15), (10, 15))),
    ("vara", "vară",
     ["vara", "plaja", "piscina", "pool", "strand", "sommer", "ventilator", "umbrela de soare", "sonnenschirm"],
     ["plaja", "strand", "mare", "meer"], ((5, 15), (9, 15))),
    ("camping", "camping",
     ["camping", "cort", "zelt", "drumetie", "wandern", "rucsac", "concediu", "vacanta", "urlaub"],
     ["camping", "cort", "zelt", "concediu", "vacanta", "urlaub"], ((5, 1), (9, 30))),
    ("pescuit", "pescuit",
     ["pescuit", "pescar", "undita", "undite", "lanset", "mulinet", "momeal", "naluc", "vobler", "minciog", "juvelnic",
      "angeln", "angelzeug", "angelrute", "angelrolle", "angelschnur", "angelkoffer", "angelausr", "fishing"],
     ["pescuit", "angeln", "fishing"], ((4, 1), (10, 31))),
    ("scoala", "școală", ["scoala", "schule", "ghiozdan", "rechizite", "schulranzen"], ["scoala", "schule", "schulanfang"],
     ((8, 20), (9, 20))),
    ("petrecere", "petrecere",
     ["petrecere", "party", "aniversare", "zi de nastere", "ziua de nastere", "geburtstag", "birthday", "baloane", "luftballon"],
     ["petrecere", "party", "aniversare", "zi de nastere", "ziua de nastere", "geburtstag", "birthday"], None),
]
BY_KEY = {s[0]: s for s in SEASONS}


ENDINGS = ("", "s", "e", "i", "a", "n", "ul", "le", "ri", "uri", "urile", "en", "er", "ern")
ACTIVITY = {"pescuit": "pescuit", "patinaj": "iarna", "schi": "iarna", "camping": "camping", "apa": "vara"}


def _hit(t: str, w: str) -> bool:
    """A word or its usual endings; long words also as the start of a compound (Angelrute)."""
    if len(w) >= 5:
        return t.startswith(w)
    return t == w or (t.startswith(w) and t[len(w):] in ENDINGS)  # "schi" but not "Schild"


def _has(text: str, words) -> bool:
    toks = text.split()
    for w in words:
        if " " in w:
            if f" {w} " in f" {text} ":
                return True
        elif any(_hit(t, w) for t in toks):
            return True
    return False


def box_season(loc: dict) -> str:
    """The season key of a box, or ''."""
    explicit = norm(loc.get("seasonal") or "")
    if explicit:
        for key, label, box_words, _, _ in SEASONS:
            if explicit in (key, norm(label)) or _has(explicit, box_words + [key]):
                return key
        return ""
    text = norm(f"{loc.get('theme') or ''} {loc.get('name') or ''}")
    for key, _, box_words, _, _ in SEASONS:
        if _has(text, box_words):
            return key
    return ""


def item_season(it: dict) -> str:
    """The season of a single thing, or ''. Tires have their own reminder (changing them), so none here."""
    if it.get("kind") == "roti":
        return ""
    act = (it.get("extra") or {}).get("activity")
    if act in ACTIVITY:
        return ACTIVITY[act]
    text = norm(f"{it.get('name') or ''} {it.get('set_name') or ''} {it.get('tags') or ''}")
    for key, _, box_words, _, _ in SEASONS:
        if key != "petrecere" and _has(text, box_words):
            return key
    return ""


def _easters(year: int):
    """Western (Gregorian) and Orthodox Easter Sunday of a year."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    western = dt.date(year, month, (h + l - 7 * m + 114) % 31 + 1)
    # Julian computus, then Julian -> Gregorian (13 days for 1900-2099)
    a2, b2, c2 = year % 4, year % 7, year % 19
    d2 = (19 * c2 + 15) % 30
    e2 = (2 * a2 + 4 * b2 - d2 + 34) % 7
    month2 = (d2 + e2 + 114) // 31
    day2 = (d2 + e2 + 114) % 31 + 1
    orthodox = dt.date(year, month2, day2) + dt.timedelta(days=13)
    return western, orthodox


def _windows(key, window, today):
    """(start, end) date ranges of a season around today."""
    out = []
    if key == "paste":
        for y in (today.year - 1, today.year, today.year + 1):
            w, o = _easters(y)
            out.append((min(w, o) - dt.timedelta(days=LEAD_DAYS), max(w, o) + dt.timedelta(days=2)))
    elif window:
        (m1, d1), (m2, d2) = window
        for y in (today.year - 1, today.year, today.year + 1):
            start = dt.date(y, m1, d1)
            end = dt.date(y + (1 if (m2, d2) < (m1, d1) else 0), m2, d2)
            out.append((start, end))
    return out


def _fmt(d: dt.date, today: dt.date) -> str:
    n = (d - today).days
    return "azi" if n == 0 else "mâine" if n == 1 else f"pe {d.day:02d}.{d.month:02d} (în {n} zile)"


def state(today: dt.date, events: list[dict]) -> dict:
    """events: [{"summary", "start" (date or datetime ISO), "calendar"}] from Home Assistant.
    Returns {"now": {key: {label, reason}}, "ended": {key: {label, reason}}}."""
    now, ended = {}, {}
    for key, label, _, cal_words, window in SEASONS:
        for start, end in _windows(key, window, today):
            if start <= today <= end:
                now[key] = {"label": label, "reason": f"sezonul de {label}" if key != "paste" else "se apropie Paștele"}
            elif end < today <= end + dt.timedelta(days=AFTER_DAYS):
                ended.setdefault(key, {"label": label, "reason": f"sezonul de {label} s-a terminat"})
    # calendar events make the reason specific ("Christmas Day pe 25.12") or start a season early
    for ev in sorted(events, key=lambda e: str(e.get("start"))):
        try:
            d = dt.date.fromisoformat(str(ev.get("start"))[:10])
        except ValueError:
            continue
        if not 0 <= (d - today).days <= LEAD_DAYS:
            continue
        text = norm(ev.get("summary", ""))
        is_birthday_cal = any(w in (ev.get("calendar") or "") for w in ("birthday", "nastere", "geburtstag"))
        for key, label, _, cal_words, _ in SEASONS:
            if (key == "petrecere" and is_birthday_cal) or (cal_words and _has(text, cal_words)):
                if key not in now or "sezonul" in now[key]["reason"] or "apropie" in now[key]["reason"]:
                    now[key] = {"label": label, "reason": f"{ev.get('summary', '').strip()} {_fmt(d, today)}"}
                ended.pop(key, None)
    return {"now": now, "ended": {k: v for k, v in ended.items() if k not in now}}
