"""What needs doing soon.

Cars: TÜV, oil change and other periodic work (gearbox oil, filters, brake fluid...,
by date or by km, with an estimate from how much the car is driven), any other
deadline (insurance, vignette, ITP...), jobs with a date or marked urgent, changing
to winter or summer tires, old or worn tires. Things: expiry dates (sprays, paints, first-aid
kit, ID cards, contracts), paint opened too long ago, warranties ending, filament running
out, frost-sensitive things kept in a cold place in winter. Papers: contracts to cancel or
renew, papers kept longer than they need to be.

Pure functions over the inventory. main.py shows the list on the home page and
sends the urgent ones ("soon", "overdue") to the phones chosen in the app.
"""
import calendar
import datetime as dt
import re

from .kinds import med_pieces
from .seasons import norm

SOON = 30            # days left: urgent, sent to the phone
LATER = 60           # days left: shown on the home page only
OIL_EVERY_KM = 15000
OIL_EVERY_MONTHS = 12
OIL_SOON_KM = 1000
OIL_LATER_KM = 2500
LEVELS = {"overdue": 0, "soon": 1, "later": 2}
MONTHS = ["", "ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie",
          "octombrie", "noiembrie", "decembrie"]
COLD = ("rece", "neincalzit", "frig", "inghet", "afara", "exterior", "kalt", "unbeheizt", "frost", "draussen",
        "unheated", "cold")
HUMID = ("umed", "igrasie", "mucegai", "feucht", "humid", "damp")


# ---------------- small helpers ----------------

def _date(v):
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except (TypeError, ValueError):
        return None


def _num(v):
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None


def _month_end(ym):
    m = re.match(r"^(\d{4})-(\d{1,2})", str(ym or ""))
    if not m:
        return None
    y, mo = int(m.group(1)), int(m.group(2))
    if not 1 <= mo <= 12:
        return None
    return dt.date(y, mo, calendar.monthrange(y, mo)[1])


def add_months(d: dt.date, n: int) -> dt.date:
    m = d.month - 1 + n
    y, m = d.year + m // 12, m % 12 + 1
    return dt.date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def plural(n, one, many):
    """Romanian: 1 zi, 5 zile, 25 de zile."""
    n = int(n)
    if abs(n) == 1:
        return f"{n} {one}"
    return f"{n} {'de ' if n % 100 >= 20 or (n and n % 100 == 0) else ''}{many}"


def fmt_date(d: dt.date) -> str:
    return f"{d.day:02d}.{d.month:02d}.{d.year}"


def dec(n) -> str:
    return f"{n:g}".replace(".", ",")


def fmt_km(n) -> str:
    return f"{int(round(n)):,}".replace(",", ".") + " km"


def when(d: dt.date, today: dt.date) -> str:
    n = (d - today).days
    if n == 0:
        return "azi"
    if n == 1:
        return "mâine"
    if n == -1:
        return "ieri"
    if n < 0:
        return f"de {plural(-n, 'zi', 'zile')}" if n > -60 else f"de {plural(round(-n / 30), 'lună', 'luni')}"
    return f"în {plural(n, 'zi', 'zile')}" if n < 60 else f"în {plural(round(n / 30), 'lună', 'luni')}"


def _level(days, soon=SOON, later=LATER):
    if days < 0:
        return "overdue"
    if days <= soon:
        return "soon"
    if later and days <= later:
        return "later"
    return None


def _most(*levels):
    levels = [lv for lv in levels if lv]
    return min(levels, key=LEVELS.get) if levels else None


def _r(key, level, title, text, link, due="", notify=None):
    return {"key": key, "level": level, "title": title, "text": text, "link": link, "due": str(due or ""),
            "notify": level in ("soon", "overdue") if notify is None else notify}


def car_name(car) -> str:
    plate = ((car.get("extra") or {}).get("plate") or "").strip()
    return f"{car['name']} ({plate})" if plate else car["name"]


def km_rate(x: dict):
    """Kilometres per day from the readings the user entered (None until there are two, two weeks apart)."""
    pts = []
    for p in x.get("km_log") or []:
        try:
            d, k = _date(p[0]), _num(p[1])
        except (TypeError, IndexError):
            continue
        if d and k is not None:
            pts.append((d, k))
    for dk, kk in (("oil_date", "oil_km"), ("km_date", "km")):
        if _date(x.get(dk)) and _num(x.get(kk)) is not None:
            pts.append((_date(x[dk]), _num(x[kk])))
    pts = sorted(p for p in pts if p[0])
    if len(pts) < 2:
        return None
    (d0, k0), (d1, k1) = pts[0], pts[-1]
    days = (d1 - d0).days
    if days < 14 or k1 <= k0:
        return None
    return (k1 - k0) / days


# ---------------- cars ----------------

def interval_due(x: dict, last_date, last_km, every_km, every_months, today: dt.date):
    """When periodic work is due next, by date and/or by km: (date or None, km or None, km left or None,
    estimated date from how much the car is driven or None). None when there is nothing to go by."""
    od, okm = _date(last_date), _num(last_km)
    every_km, every_months = _num(every_km), int(_num(every_months) or 0)
    due_d = add_months(od, every_months) if od and every_months else None
    due_km = okm + every_km if okm is not None and every_km else None
    if due_d is None and due_km is None:
        return None
    km = _num(x.get("km"))
    left = due_km - km if due_km is not None and km is not None else None
    est = None
    rate = km_rate(x)
    if left is not None and left > 0 and rate:
        est = (_date(x.get("km_date")) or today) + dt.timedelta(days=int(left / rate))
    return due_d, due_km, left, est


def oil_due(x: dict, today: dt.date):
    """When the next oil change is due: (date or None, km or None, km left or None, estimated date or None)."""
    if not _date(x.get("oil_date")) and _num(x.get("oil_km")) is None:
        return None
    return interval_due(x, x.get("oil_date"), x.get("oil_km"), _num(x.get("oil_every_km")) or OIL_EVERY_KM,
                        _num(x.get("oil_every_months")) or OIL_EVERY_MONTHS, today)


def _interval_r(key, title, due, x, today, link):
    """A reminder for periodic work (oil, gearbox oil, filters...), or None when it is not due soon."""
    due_d, due_km, left, est = due
    lv_d = _level((due_d - today).days) if due_d else None
    # an estimate can make it urgent, but only a reading or a date makes it overdue
    lv_e = {"overdue": "soon"}.get(_level((est - today).days), _level((est - today).days)) if est else None
    lv_k = None
    if left is not None:
        lv_k = "overdue" if left <= 0 else "soon" if left <= OIL_SOON_KM else "later" if left <= OIL_LATER_KM else None
    lv = _most(lv_d, lv_k, lv_e)
    if not lv:
        return None
    parts = []
    if due_km is not None:
        if left is None:
            parts.append(f"la {fmt_km(due_km)}")
        elif left > 0:
            parts.append(f"la {fmt_km(due_km)}, mai ai {fmt_km(left)}")
        else:
            parts.append(f"trebuia la {fmt_km(due_km)}, ai trecut cu {fmt_km(-left)}")
    if due_d:
        parts.append(("sau " if parts else "") + (f"trebuia pe {fmt_date(due_d)}" if due_d < today else f"până pe {fmt_date(due_d)}"))
    if est and est <= today:
        parts.append("la cât mergi, probabil ai ajuns deja: notează km de acum")
    elif est and (not due_d or est < due_d):
        parts.append(f"la cât mergi, cam pe {fmt_date(est)}")
    kd = _date(x.get("km_date"))
    if due_km is not None and kd and (today - kd).days > 45:
        parts.append(f"km actualizați {when(kd, today)}")
    return _r(key, lv, title, "; ".join(parts), link, f"{due_d or ''}|{int(due_km) if due_km is not None else ''}")


def car_reminders(car, items, today, path_of):
    x = car.get("extra") or {}
    name, link, cid = car_name(car), f"#loc/{car['id']}", car["id"]
    out = []

    tuv = _month_end(x.get("tuv"))
    if tuv:
        lv = _level((tuv - today).days)
        if lv:
            month = f"{MONTHS[tuv.month]} {tuv.year}"
            text = (f"a expirat la sfârșitul lui {month} ({when(tuv, today)})" if lv == "overdue"
                    else f"până la sfârșitul lui {month}, {when(tuv, today)}")
            out.append(_r(f"tuv:{cid}", lv, f"TÜV · {name}", text, link, tuv))

    oil = oil_due(x, today)
    if oil:
        r = _interval_r(f"oil:{cid}", f"Schimb de ulei · {name}", oil, x, today, link)
        if r:
            out.append(r)

    for sv in x.get("services") or []:
        what = (sv or {}).get("name") or ""
        due = what and interval_due(x, sv.get("last_date"), sv.get("last_km"), sv.get("every_km"), sv.get("every_months"), today)
        r = due and _interval_r(f"svc:{cid}:{norm(what)}", f"{what} · {name}", due, x, today, link)
        if r:
            out.append(r)

    for i, d in enumerate(x.get("deadlines") or []):
        due = _date((d or {}).get("due"))
        what = ((d or {}).get("name") or "").strip()
        if not due or not what:
            continue
        lv = _level((due - today).days)
        if lv:
            text = f"a expirat pe {fmt_date(due)} ({when(due, today)})" if lv == "overdue" else f"până pe {fmt_date(due)}, {when(due, today)}"
            out.append(_r(f"dl:{cid}:{norm(what)}", lv, f"{what} · {name}", text, link, due))

    # changing tires: winter from October ("din octombrie până la Paște"), summer from spring
    sets = [i for i in items if i.get("kind") == "roti" and str((i.get("extra") or {}).get("car")) == str(cid)]
    on_car = [s for s in sets if str(s.get("location_id")) == str(cid)]
    stored = [s for s in sets if str(s.get("location_id")) != str(cid)]
    season = lambda s: (s.get("extra") or {}).get("season")
    md = (today.month, today.day)
    swap = None
    if (10, 1) <= md <= (12, 15) and any(season(s) == "vara" for s in on_car):
        w = next((s for s in stored if season(s) in ("iarna", "all")), None)
        if w:
            swap = ("iarna", w, "soon" if md >= (10, 15) else "later",
                    "Pune-le când temperaturile scad sub 7 °C; regula e „din octombrie până la Paște”.")
    if (3, 20) <= md <= (5, 31) and any(season(s) == "iarna" for s in on_car):
        w = next((s for s in stored if season(s) in ("vara", "all")), None)
        if w:
            swap = ("vara", w, "soon" if md >= (4, 10) else "later", "După Paște, când nu mai e îngheț dimineața.")
    if swap:
        kind, s, lv, tip = swap
        where = path_of(s.get("location_id")) or "fără loc"
        out.append(_r(f"swap:{cid}:{kind}:{today.year}", lv, f"Roțile de {'iarnă' if kind == 'iarna' else 'vară'} · {name}",
                      f"Sunt în {where}. {tip}", link))
    return out


def task_reminders(it, today, cars):
    """A job for a car (a problem to fix, an idea): when it has a date, or when it is urgent."""
    x = it.get("extra") or {}
    if x.get("status") == "facut":
        return []
    car = cars.get(x.get("car")) or cars.get(it.get("location_id"))
    title = f"{it['name']} · {car_name(car)}" if car else it["name"]
    due, link = _date(x.get("due")), f"#item/{it['id']}"
    if due:
        lv = _level((due - today).days)
        if lv:
            text = f"trebuia făcut pe {fmt_date(due)} ({when(due, today)})" if lv == "overdue" else f"de făcut până pe {fmt_date(due)}, {when(due, today)}"
            return [_r(f"task:{it['id']}", lv, title, text, link, due)]
    if x.get("prio") == "urgent" and x.get("type") != "idee":
        return [_r(f"task:{it['id']}", "later", title, "Urgent, de rezolvat." + (f" Trebuie: {x['parts']}." if x.get("parts") else ""),
                   link, notify=False)]
    return []


def doc_reminders(it, today):
    """A paper with a date to cancel or renew a contract by (1.7.5: its expiry date only says until when it was valid)."""
    due = _date((it.get("extra") or {}).get("cancel_by"))
    if not due or (today - due).days > 30:
        return []
    lv = _level((due - today).days)
    if not lv:
        return []
    text = f"termenul a fost pe {fmt_date(due)} ({when(due, today)})" if lv == "overdue" else f"până pe {fmt_date(due)}, {when(due, today)}"
    return [_r(f"cancel:{it['id']}", lv, f"De reziliat sau prelungit · {it['name']}", text, f"#item/{it['id']}", due)]


def tire_reminders(s, today):
    x = s.get("extra") or {}
    out, link = [], f"#item/{s['id']}"
    dot = re.sub(r"\D", "", str(x.get("dot") or ""))
    if len(dot) == 4:
        week, year = int(dot[:2]), 2000 + int(dot[2:])
        if 1 <= week <= 53 and year <= today.year:
            made = dt.date(year, 1, 1) + dt.timedelta(weeks=week - 1)
            age = (today - made).days / 365.25
            if age >= 6:
                tip = "Au peste 10 ani: schimbă-le." if age >= 10 else "Cauciucul se întărește cu anii: verifică-le la vulcanizare."
                out.append(_r(f"tireage:{s['id']}", "later", f"Anvelope vechi · {s['name']}",
                              f"Fabricate în {year} ({plural(int(age), 'an', 'ani')}). {tip}", link, notify=False))
    tread = _num(x.get("tread"))
    if tread:
        need = 4 if x.get("season") in ("iarna", "all") else 3
        if tread < 1.6:
            out.append(_r(f"tread:{s['id']}", "overdue", f"Profil prea mic · {s['name']}",
                          f"{dec(tread)} mm, sub minimul legal de 1,6 mm.", link, notify=True))
        elif tread < need:
            out.append(_r(f"tread:{s['id']}", "later", f"Profil uzat · {s['name']}",
                          f"{dec(tread)} mm; recomandat cel puțin {need} mm.", link, notify=False))
    return out


# ---------------- things ----------------

def expiry(it):
    """The day an item expires: its own date, or opened + "good for N months after opening" (sprays, paints) or
    "N days after opening" (medicines), whichever comes first."""
    exp = _date(it.get("expires"))
    x = it.get("extra") or {}
    opened, pao = _date(x.get("opened")), _num(x.get("pao"))
    after = None
    if opened and pao and it.get("kind") == "chimice":
        after = add_months(opened, int(pao))
    days = _num(x.get("pao_days"))
    if opened and days and it.get("kind") == "medicament":
        after = opened + dt.timedelta(days=int(days))
    if after:
        exp = min(exp, after) if exp else after
    return exp


def count_note(it):
    """1.5.12: how many there are, for Jarvis: „4 bucăți”, „2 cutii” for a medicine (its boxes), „nicio bucată” when
    none is left; nothing for just one. Without it „câte pungi de cafea am?” counted the lines, not the pieces."""
    n = _num(it.get("qty"))
    if n is None or n == 1:
        return ""
    one, many = ("cutie", "cutii") if it.get("kind") == "medicament" else ("bucată", "bucăți")
    return f"nicio {one}" if n <= 0 else plural(n, one, many)


def shelf_note(it, today):
    """For Jarvis, after the place: how many there are when not just one („4 bucăți”), whether it is still good
    („expiră pe 31.05.2027”, „a expirat pe 30.11.2026”) and, for a medicine kept by its boxes, how many boxes and pills
    there are. Empty when there is nothing to say."""
    x = it.get("extra") or {}
    packs = x.get("packs") if it.get("kind") == "medicament" and isinstance(x.get("packs"), list) else None
    if packs is None:
        exp = expiry(it)
        when = ("" if not exp else f"valabil până pe {fmt_date(exp)}" if it.get("kind") == "act"   # 1.7.5: kept all the same
                else f"a expirat pe {fmt_date(exp)}" if exp < today else f"expiră pe {fmt_date(exp)}")
        return "; ".join(p for p in (count_note(it), when) if p)
    days = _num(x.get("pao_days"))

    def end(p):   # a box's last good day: its own date, or opened + the days it keeps after opening, the earlier one
        e, o = _date(p.get("exp")), _date(p.get("opened"))
        if o and days:
            a = o + dt.timedelta(days=int(days))
            e = min(e, a) if e else a
        return e

    pieces = med_pieces(it)   # 1.5.6: None for an ointment, a syrup or a spray: nothing counted
    left = [p for p in packs if isinstance(p, dict) and not (pieces and _num(p.get("n")) is not None and _num(p.get("n")) <= 0)]
    if not left:
        return f"nicio cutie cu {pieces[1]}" if pieces else "nicio cutie"
    head = plural(len(left), "cutie", "cutii")
    ns = [_num(p.get("n")) for p in left]
    if pieces and all(n is not None for n in ns):
        head += ", " + plural(int(sum(ns)), *pieces)
    ends = [end(p) for p in left]
    gone, good = sorted(e for e in ends if e and e < today), sorted(e for e in ends if e and e >= today)
    later = " sau mai târziu" if len(set(good)) > 1 else ""
    if gone and good:
        return (f"{head}; {'o cutie a' if len(gone) == 1 else plural(len(gone), 'cutie', 'cutii') + ' au'} expirat, "
                f"{'cealaltă' if len(good) == 1 else 'celelalte'} expiră pe {fmt_date(good[0])}{later}")
    if gone:
        return f"{head}; a expirat pe {fmt_date(gone[-1])}" if len(gone) == 1 else f"{head}; au expirat toate, ultima pe {fmt_date(gone[-1])}"
    if good:
        return f"{head}; {'prima ' if later else ''}expiră pe {fmt_date(good[0])}"
    return head


def item_reminders(it, today, path_of, cond_of):
    out, link = [], f"#item/{it['id']}"
    where = path_of(it.get("location_id")) or "fără loc"
    x = it.get("extra") or {}
    exp = expiry(it)
    if exp and it.get("kind") == "act":
        # 1.7.5: a paper whose validity ended is kept all the same (an old vignette is proof): no alarm, ever; only an ID,
        # a passport or another official paper gets a word before it ends, to make the new one in time
        if x.get("doctype") == "oficial" and exp >= today and _level((exp - today).days, later=0):
            out.append(_r(f"exp:{it['id']}", _level((exp - today).days, later=0), it["name"],
                          f"Valabil până pe {fmt_date(exp)}, {when(exp, today)}. Dacă îți mai trebuie, fă-l din timp pe cel nou. "
                          f"E în {where}.", link, exp))
        exp = None
    if exp:
        lv = _level((exp - today).days, later=0)
        if lv:
            if lv == "overdue":
                text = f"A expirat pe {fmt_date(exp)}. E în {where}."
                if it.get("kind") == "chimice":
                    text += " Se duce la centrul de colectare (Wertstoffhof), nu la gunoi."
                if it.get("kind") == "medicament":
                    text += " Nu se aruncă în chiuvetă sau la WC: întreabă la farmacie unde îl duci."
            else:
                text = f"Expiră pe {fmt_date(exp)}, {when(exp, today)}. E în {where}."
            out.append(_r(f"exp:{it['id']}", lv, it["name"], text, link, exp))
    w = _date(it.get("warranty_until"))
    if w and 0 <= (w - today).days <= SOON:
        out.append(_r(f"war:{it['id']}", "later", f"Garanția · {it['name']}",
                      f"Se termină pe {fmt_date(w)}, {when(w, today)}. Dacă ceva nu merge, reclamă acum.", link, w, notify=False))
    if it.get("kind") == "filament":
        left = _num(x.get("left"))
        if left is not None and left <= 15:
            what = " ".join(str(v) for v in (x.get("material"), x.get("color")) if v) or it["name"]
            out.append(_r(f"fil:{it['id']}", "later", f"Filament aproape gata · {what}",
                          f"Mai ai {dec(left)}%. E în {where}.", link, notify=False))
    if x.get("frost") and (today.month in (11, 12, 1, 2) or (today.month == 3 and today.day <= 15)):
        cond = cond_of(it.get("location_id"))
        if any(w in norm(cond) for w in COLD):
            winter = today.year if today.month >= 10 else today.year - 1
            out.append(_r(f"frost:{it['id']}:{winter}", "soon", f"Îngheț · {it['name']}",
                          f"E în {where} ({cond}) și se strică dacă îngheață. Mut-o la cald peste iarnă.", link))
    return out


def loan_reminders(it, today):
    """1.5: something lent (it comes back) or borrowed (it goes back) by a day: 3 days before, and when it is late."""
    ln = it.get("loan") or {}
    due = _date(ln.get("due"))
    if not ln.get("to") or not due:
        return []
    lv = _level((due - today).days, soon=3, later=0)
    if not lv:
        return []
    back = ln.get("dir") == "in"
    title = f"{'De dat înapoi' if back else 'Împrumutat'} · {it['name']}"
    who = f"{'De la' if back else 'La'} {ln['to']}"
    text = (f"{who}; termenul a trecut {when(due, today)} ({fmt_date(due)})." if lv == "overdue"
            else f"{who}; termenul e {when(due, today)}, pe {fmt_date(due)}.")
    return [_r(f"loan:{it['id']}:{due.isoformat()}", lv, title, text, f"#item/{it['id']}", due)]


def stock_reminders(items):
    """1.5: below its minimum, all its places together (it goes on the shopping list by itself)."""
    groups = {}
    for it in items:
        if it.get("kind") != "lucrare":
            groups.setdefault(it.get("grp") or f"id{it['id']}", []).append(it)
    out = []
    for k, its in groups.items():
        mins = [i["min_qty"] for i in its if i.get("min_qty")]
        if not mins:
            continue
        total, m = sum(int(i.get("qty") or 0) for i in its), max(mins)
        if total < m:
            listed = " E pe lista de cumpărături." if any(i.get("restock") for i in its) else ""
            out.append(_r(f"stock:{k}", "later", f"Stoc mic · {its[0]['name']}", f"Mai ai {total} din minim {m}.{listed}",
                          f"#item/{its[0]['id']}", notify=False))
    return out


def compute(locations, items, today: dt.date, path_of, cond_of):
    """Everything that needs doing, most urgent first."""
    out = []
    cars = {}
    for car in locations:
        if car.get("kind") == "car":
            cars[car["id"]] = car
            out += car_reminders(car, items, today, path_of)
    humid = []
    for it in items:
        if it.get("kind") == "lucrare":
            out += task_reminders(it, today, cars)
            continue
        if it.get("kind") == "roti":
            out += tire_reminders(it, today)
        if it.get("kind") == "act":   # 1.7.5: no „Acte care se pot arunca”: papers are kept (an old one can be proof)
            out += doc_reminders(it, today)
        out += item_reminders(it, today, path_of, cond_of)
        out += loan_reminders(it, today)
        x = it.get("extra") or {}
        if it.get("kind") == "filament" and x.get("opened") and not x.get("dry") and any(
                w in norm(cond_of(it.get("location_id"))) for w in HUMID):
            humid.append(it)
    out += stock_reminders(items)
    if humid:
        n = len(humid)
        out.append(_r("humid:filament", "later", "Filament în loc umed",
                      f"{plural(n, 'rolă deschisă stă', 'role deschise stau')} într-un loc umed. "
                      "Pune-le în pungă sau cutie cu silicagel, altfel printează prost.", f"#item/{humid[0]['id']}", notify=False))
    return sorted(out, key=lambda r: (LEVELS[r["level"]], r["due"].split("|")[0] or "9999", r["title"]))
