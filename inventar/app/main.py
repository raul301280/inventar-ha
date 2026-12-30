"""Inventar – home storage inventory. FastAPI backend + static PWA."""
import asyncio
import base64
import hashlib
import csv
import ipaddress
import socket
import subprocess
import tempfile
import datetime as dt
import html as html_mod
import imaplib
import io
import json
import os
import re
import shutil
import ssl
import time
import unicodedata
import uuid
from collections import Counter
from contextlib import asynccontextmanager
import email
import email.policy
from email.header import decode_header, make_header
from pathlib import Path
from urllib.parse import quote as urllib_quote

import httpx
import segno
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps

from . import ai as ai_mod
from . import already as already_mod
from . import dupes as dupes_mod
from . import kinds as kinds_mod
from . import mail as mail_mod
from . import phone
from . import printer as printer_mod
from . import reminders as rem_mod
from . import seasons as seasons_mod
from . import tags as tags_mod
from .db import DB

DATA = Path(os.environ.get("DATA_DIR", "/data"))
PHOTOS = DATA / "photos"
PHOTOS.mkdir(parents=True, exist_ok=True)
STATIC = Path(__file__).parent / "static"


def _asset_version() -> str:
    """A short hash of the app's own files. index.html asks for app.js?v=<hash>, so after an update the browser
    cannot keep running the old code from its cache; an open page compares it with the server's and reloads."""
    h = hashlib.sha1()
    for n in ("app.js", "style.css", "print.js", "holo.js", "holo.css", "vendor/qrcode.js", "vendor/niimbot.js", "index.html"):
        f = STATIC / n
        if f.exists():
            h.update(f.read_bytes())
    return h.hexdigest()[:10]


ASSET_V = _asset_version()


def load_options():
    p = DATA / "options.json"
    if p.exists():
        return json.loads(p.read_text())
    return {}


OPT = load_options()
db = DB(DATA / "inventar.db")
ai = ai_mod.AI(
    backend=OPT.get("ai_backend", os.environ.get("AI_BACKEND", "ha")),
    ai_task_entity=OPT.get("ai_task_entity", "ai_task.google_ai_task"),
    gemini_key=OPT.get("gemini_api_key", os.environ.get("GEMINI_API_KEY", "")),
    gemini_model=OPT.get("gemini_model") or ai_mod.GEMINI_MODEL,
)
JARVIS_TODO = OPT.get("jarvis_todo", "todo.unde_sunt_lucrurile")
SHOP_LISTS = OPT.get("liste_cumparaturi", "")  # comma separated todo entities; empty = find them by name
CALENDARS = OPT.get("calendare", "")          # comma separated; empty = all except personal account calendars
PRINTERS = printer_mod.parse_list(OPT.get("imprimanta") or "")   # 1.5.18: one or several
PRINTER = bool(PRINTERS)  # 1.5.17: ipp://IP/ipp/print of the home printer; empty = no button
SUPERVISOR_URL = os.environ.get("SUPERVISOR_URL", "http://supervisor")
NOTIFY_HOUR = 9                                # daily reminders on the phone, local time
TRASH_DAYS = 30                                # 1.5: deleted things and places stay this long in the bin
PRINT_PAGES = 100                              # 1.5.18: at most this many pages of an act go to the printer as pictures


def med_forms_once():
    """1.5.6: the medicines kept before get their form from their name (Salbe → unguent, Kapseln → capsule), so an
    ointment no longer says „25 de pastile”. Nothing else changes: the counted pieces stay, only hidden."""
    if db.setting("mig_med_form"):
        return
    for it in db.items():
        x = it.get("extra") or {}
        if it.get("kind") == "medicament" and not x.get("form"):
            form = kinds_mod.infer_form(it.get("name"), it.get("tags"))
            if form:
                db.set_extra(it["id"], {**x, "form": form})
    db.set_setting("mig_med_form", True)


def mail_requeue_once():
    """1.7.4: the mails 1.7.0–1.7.3 gave up on because the AI could not answer (most of them: its answer did not fit)
    are read again, with all their tries."""
    if db.setting("mig_mail_cut"):
        return
    db.mail_requeue_ai()
    db.set_setting("mig_mail_cut", True)


@asynccontextmanager
async def lifespan(_app):
    tasks = [asyncio.create_task(jarvis_sync_loop()), asyncio.create_task(phone.loop()),
             asyncio.create_task(calendar_loop()), asyncio.create_task(notify_loop()), asyncio.create_task(trash_loop()),
             asyncio.create_task(tags_mod.loop(on_tag, on_action)), asyncio.create_task(app_path()),
             asyncio.create_task(drops_loop()), asyncio.create_task(mail_loop()), asyncio.create_task(scans_resume()),
             asyncio.create_task(prints_loop())]
    med_forms_once()
    mail_requeue_once()
    changed()
    yield
    for t in tasks:
        t.cancel()


app = FastAPI(title="Inventar", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

# Who may talk to the app: Home Assistant's ingress proxy (the user is logged in
# to Home Assistant) and, inside the container, `tailscale serve` (the user is
# on the tailnet). Everything else, like other apps on the internal network, is refused.
INGRESS_IP = "172.30.32.2"
LOCAL_IPS = {"127.0.0.1", "::1"}
OPEN = os.environ.get("INVENTAR_OPEN") == "1"  # development only


@app.middleware("http")
async def guard(request: Request, call_next):
    host = request.client.host if request.client else ""
    if not OPEN and host != INGRESS_IP and host not in LOCAL_IPS:
        return PlainTextResponse("Inventar: acces doar prin Home Assistant sau Tailscale.", status_code=403)
    return await call_next(request)


# ---------------- helpers ----------------

def who(request: Request) -> str:
    """The person using the app. Each proxy sets its own headers and drops copies sent by the
    browser, so a header is only believed when the request came through that proxy."""
    host = request.client.host if request.client else ""
    if host == INGRESS_IP or OPEN:
        names = ("X-Remote-User-Display-Name", "X-Remote-User-Name")
    elif host in LOCAL_IPS:
        names = ("Tailscale-User-Name", "Tailscale-User-Login")
    else:
        names = ()
    for h in names:
        v = request.headers.get(h)
        if v:
            if v.startswith("=?"):  # Tailscale sends non-ASCII names RFC 2047 encoded
                v = str(make_header(decode_header(v)))
            return v
    return ""


def ha_user_id(request: Request) -> str:
    """The Home Assistant user, when the request came through Home Assistant (ingress)."""
    host = request.client.host if request.client else ""
    return request.headers.get("X-Remote-User-Id", "") if host == INGRESS_IP or OPEN else ""


_profile_names: dict = {}


def viewer(request: Request) -> str:
    """Whose inventory this request sees. Through Home Assistant it is the logged-in user; on the phone
    address (Tailscale) the app sends the profile chosen on that phone. '' = nobody in particular."""
    uid = ha_user_id(request)
    if uid:
        name = who(request)
        if _profile_names.get(uid) != name:
            db.ensure_profile(uid, name)
            _profile_names[uid] = name
        return uid
    # pages opened in a new tab (labels, insurance list, table) can't send a header: they carry ?p=
    pid = request.headers.get("X-Inv-Profile", "") or request.query_params.get("p", "")
    return pid if pid and any(p["id"] == pid for p in db.profiles()) else ""


def hidden_from(p: dict) -> set:
    """1.5.18: the people a person's shared places are kept from."""
    return {x for x in str(p.get("hide_from") or "").split(",") if x}


def shared_with(pid: str) -> set:
    """1.5.18: the people whose places pid sees too: those who share theirs, except with whom they chose not to.
    pid '' (Jarvis, whom anyone in the house can ask; a label sheet of nobody in particular) sees only what is shared
    with everybody."""
    return {p["id"] for p in db.profiles() if p["share"] and (pid not in hidden_from(p) if pid else not hidden_from(p))}


def scope(pid: str = ""):
    """What one person sees: everyone's places (Comun), their own, and the places of people who share theirs, except
    their private places (1.7.0: the acts from their mail) and the acts from their mail wherever they are (1.7.3), unless
    they let them be seen. pid '' = only what everybody sees (Jarvis, the label sheet of nobody in particular)."""
    locs = db.locations()
    by_id = {l["id"]: l for l in locs}
    shared = shared_with(pid)

    def owner(lid):
        seen = set()
        while lid and lid in by_id and lid not in seen:
            seen.add(lid)
            if by_id[lid].get("profile"):
                return by_id[lid]["profile"]
            lid = by_id[lid]["parent_id"]
        return ""

    ok = set()
    for l in locs:
        l["space"] = owner(l["id"])
        if l["space"] and l["space"] != pid and is_private(l["id"], by_id):   # 1.7.0: the acts from someone's mail
            continue
        if not l["space"] or l["space"] == pid or l["space"] in shared:
            ok.add(l["id"])
    # 1.7.3: an act that came from someone's mail, wherever it was put: only theirs, unless they let those who see their
    # places see them too (Setări › Acte din mail); never Jarvis
    accs = {a["id"]: a["profile"] for a in db.mail_accounts()}
    opened = {o for o in shared if mail_shared(o)} if pid else set()

    def hidden(i):
        if not is_mail_act(i):
            return False
        o = mail_owner(i, accs, by_id[i["location_id"]]["space"] if i["location_id"] in by_id else "")
        return not o or (o != pid and o not in opened)

    items = [i for i in db.items() if (not i["location_id"] or i["location_id"] in ok) and not hidden(i)]
    return [l for l in locs if l["id"] in ok], items, by_id


def is_mail_act(it) -> bool:
    """1.7.3: an act brought by the mail reading (Setări › Acte din mail)."""
    return it.get("kind") == "act" and isinstance((it.get("extra") or {}).get("mail"), dict)


def mail_shared(pid: str) -> bool:
    """1.7.3: whether the person lets those who see their places see the acts from their mail too (Setări › Acte din
    mail). Off at first: only theirs."""
    return bool(pid) and bool(db.setting("mail_share:" + pid))


def mail_owner(it, accs=None, place: str = "") -> str:
    """1.7.3: whose mailbox an act came from: kept on it (extra.mail.who); for one brought before 1.7.3, the person of
    its address; else whose place it is in. '' = nobody known."""
    m = (it.get("extra") or {}).get("mail") or {}
    if m.get("who"):
        return m["who"]
    if accs is None:
        accs = {a["id"]: a["profile"] for a in db.mail_accounts()}
    return accs.get(m.get("acc")) or place


def save_photo(raw: bytes, side: int = 1600) -> tuple[str, str]:
    """Store a normalised JPEG (max 1600px; 1.5.9: a paper 2400px, so that its small print can be read when zoomed in)
    and a small thumbnail. Returns (photo, thumb) names."""
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    name = uuid.uuid4().hex
    big = img.copy()
    big.thumbnail((side, side))
    big.save(PHOTOS / f"{name}.jpg", "JPEG", quality=85 if side > 1600 else 82)
    small = img.copy()
    small.thumbnail((240, 240))
    small.save(PHOTOS / f"{name}_t.jpg", "JPEG", quality=70)
    return f"{name}.jpg", f"{name}_t.jpg"


def ai_jpeg(raw: bytes, size=1024) -> bytes:
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    img.thumbnail((size, size))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=80)
    return out.getvalue()


def ctx(pid: str = ""):
    """Everything a prompt needs about the places this person sees."""
    locs, items, by_id = scope(pid)
    path = lambda i: db.path_of(i, by_id) if i else ""
    cond = lambda i, _l=None: db.conditions_of(i, by_id)
    site = lambda i: db.site_of(i, by_id)
    return locs, items, by_id, path, cond, site


def snapshot(pid: str = ""):
    locs, items, by_id = scope(pid)
    for l in locs:
        l["path"] = db.path_of(l["id"], by_id)
        site = db.site_of(l["id"], by_id)
        l["site_id"] = site["id"] if site else None
        l["season"] = seasons_mod.box_season(l) if l["kind"] == "box" else ""
    more = db.photos()
    uses = db.use_counts(time.time() - 180 * 86400)   # taken out or used in the last half year
    for it in items:
        it["uses"] = uses.get(it["id"], 0)
        it["path"] = db.path_of(it["location_id"], by_id) if it["location_id"] else ""
        site = db.site_of(it["location_id"], by_id)
        it["site_id"] = site["id"] if site else None
        it["season"] = seasons_mod.item_season(it)
        it["photos"] = more.get(it["id"], [])
    path = lambda i: db.path_of(i, by_id) if i else ""
    cond = lambda i: db.conditions_of(i, by_id)
    shared = shared_with(pid)
    trash = [t for t in db.trash() if trash_seen(t, pid, shared)]
    return {"locations": locs, "items": items, "ai": ai.available, "t": time.time(), "trash": trash, "trash_days": TRASH_DAYS,
            "favorites": db.favorites(pid), "shop_list": _shop["name"], "qr_pre": qr_data(""),
            "seasons": seasons_mod.state(dt.date.today(), _cal_events),
            "reminders": rem_mod.compute(locs, items, dt.date.today(), path, cond),
            "kinds": kinds_mod.KINDS, "conditions": kinds_mod.CONDITIONS, "people": _people,
            "profiles": [{"id": p["id"], "name": p["name"], "share": bool(p["share"]),
                          "hide_from": sorted(hidden_from(p))} for p in db.profiles()], "me": pid, "v": ASSET_V,
            "next_codes": db.next_codes(), "scans": scans_seen(locs), "drop": drop_view(pid),
            "mail": [mail_public(a) for a in db.mail_accounts(pid)] if pid else [],
            "ver": _slug.get("ver") or ""}


def tags_str(t):
    return ", ".join(t) if isinstance(t, list) else (t or "")


async def ask(prompt, images):
    """The AI's answer, or an error the person can read: Romanian, without codes or JSON (those go to the log).
    Busy (Google overloaded, Home Assistant restarting) comes with Retry-After, so the page offers to try again."""
    if not ai.available:
        raise HTTPException(503, "AI-ul nu e pus la punct: verifică setările aplicației (ai_backend).")
    try:
        return await ai.ask(prompt, images)
    except ai_mod.AIBusy as e:
        print("AI busy, gave up:", ai_mod.one_line(e), flush=True)
        raise HTTPException(503, e.human, headers={"Retry-After": "60"})
    except ai_mod.AIError as e:
        print("AI error:", ai_mod.one_line(e), flush=True)
        raise HTTPException(502, e.human)
    except httpx.HTTPError as e:
        print("AI error:", repr(e), flush=True)
        raise HTTPException(502, "AI-ul n-a putut răspunde acum. Mai încearcă o dată.")


# ---------------- Home Assistant: calendars (seasons) and shopping lists ----------------

_cal_events: list = []
_people: list = []  # names of the household (Home Assistant persons), offered as owners
_shop = {"entity": "", "name": ""}   # 1.5: the shopping list where low stock goes (the first one there is)


async def ha_get(path):
    async with httpx.AsyncClient(timeout=20, headers={"Authorization": f"Bearer {ai_mod.HA_TOKEN}"}) as c:
        r = await c.get(f"{ai_mod.HA_URL}{path}")
        r.raise_for_status()
        return r.json()


async def ha_service(domain, service, data, response=True):
    async with httpx.AsyncClient(timeout=30, headers={"Authorization": f"Bearer {ai_mod.HA_TOKEN}"}) as c:
        r = await c.post(f"{ai_mod.HA_URL}/api/services/{domain}/{service}{'?return_response' if response else ''}", json=data)
        r.raise_for_status()
        return r.json().get("service_response", {}) if response else r.json()


async def ha_entities(domain, option, keep):
    """Entities from the option, or else every entity of the domain that `keep` accepts."""
    if option:
        return [e.strip() for e in option.split(",") if e.strip()]
    return [s["entity_id"] for s in await ha_get("/api/states")
            if s["entity_id"].startswith(domain + ".") and keep(s["entity_id"], s.get("attributes", {}).get("friendly_name") or "")]


async def calendar_loop():
    """Every hour: the next weeks of the user's calendars, to bring seasonal boxes forward. Right after a reboot
    Home Assistant may not answer yet: then it tries again after a minute (two, four… up to the hour)."""
    if not ai_mod.HA_TOKEN:
        return
    fails = 0
    while True:
        ok = True
        try:
            states = await ha_get("/api/states")
            names = {s["entity_id"]: (s.get("attributes", {}).get("friendly_name") or s["entity_id"]) for s in states}
            shops = ([e.strip() for e in SHOP_LISTS.split(",") if e.strip()] if SHOP_LISTS else
                     [e for e in names if e.startswith("todo.") and already_mod.is_shopping(e, names[e])])
            _shop.update(entity=shops[0] if shops else "", name=names.get(shops[0], shops[0]) if shops else "")
            persons = [s for s in states if s["entity_id"].startswith("person.")]
            _people[:] = sorted({(s.get("attributes", {}).get("friendly_name") or s["entity_id"][7:]) for s in persons
                                 if s.get("attributes", {}).get("user_id") or s.get("attributes", {}).get("device_trackers")})
            for s in persons:  # everyone who can log in to Home Assistant can have their own inventory
                a = s.get("attributes", {})
                if a.get("user_id"):
                    db.ensure_profile(a["user_id"], a.get("friendly_name") or s["entity_id"][7:])
        except Exception as e:
            ok = False
            print("persons error:", e, flush=True)
        try:
            # calendars of a personal account (named like an e-mail address) stay private by default
            cals = await ha_entities("calendar", CALENDARS, lambda eid, name: "@" not in name)
            if cals:
                resp = await ha_service("calendar", "get_events",
                                        {"entity_id": cals, "duration": {"days": seasons_mod.LEAD_DAYS + 1}})
                _cal_events[:] = [{"summary": e.get("summary", ""), "start": e.get("start"), "calendar": cal}
                                  for cal, v in resp.items() for e in v.get("events", [])]
        except Exception as e:  # never kill the loop
            ok = False
            print("calendar error:", e, flush=True)
        fails = 0 if ok else fails + 1
        await asyncio.sleep(3600 if ok else min(3600, 60 * 2 ** (fails - 1)))


_already = {"t": 0.0, "data": None}


@app.get("/api/already")
async def api_already(request: Request):
    """Shopping-list entries the inventory already has (cached two minutes, per person)."""
    if not ai_mod.HA_TOKEN:
        return {"lists": [], "hits": []}
    pid = viewer(request)
    if _already["data"] is not None and _already.get("pid") == pid and time.time() - _already["t"] < 120:
        return _already["data"]
    lists = await ha_entities("todo", SHOP_LISTS, already_mod.is_shopping)
    entries = []
    if lists:
        resp = await ha_service("todo", "get_items", {"entity_id": lists, "status": "needs_action"})
        entries = [{"text": i.get("summary", ""), "list": ent} for ent, v in resp.items() for i in v.get("items", [])]
    usable = [{**i, "words": kinds_mod.words(i)} for i in snapshot(pid)["items"]
              if i.get("cond") not in kinds_mod.NOT_USABLE and not ((rem_mod.expiry(i) or dt.date.max) < dt.date.today())]
    data = {"lists": lists, "hits": already_mod.match(entries, usable)}
    _already.update(t=time.time(), data=data, pid=pid)
    return data


# ---------------- Jarvis (Home Assistant todo list) sync ----------------

_sync_pending = asyncio.Event()


_midnight = {"h": None}   # the next sync after midnight, so „expiră pe” turns into „a expirat pe” the day after


async def jarvis_sync_loop():
    """Mirror the items into the todo list Jarvis' script "Unde găsesc ceva" already searches. Only what the whole
    family sees goes there (the list is visible to everyone in Home Assistant): Comun and shared profiles."""
    token = ai_mod.HA_TOKEN
    if not token or not JARVIS_TODO:
        return
    hdr = {"Authorization": f"Bearer {token}"}
    fails = 0
    _sync_pending.set()   # once at start
    while True:
        await _sync_pending.wait()
        await asyncio.sleep(3)  # debounce bursts of edits
        _sync_pending.clear()
        try:
            snap = snapshot("")
            want = {}
            today = dt.date.today()
            pend = drops_all()
            for it in snap["items"]:
                if it.get("kind") == kinds_mod.TASK or it["name"] == PAGE_NAME:   # a job for a car; a page not read yet
                    continue
                where = it["path"] or "fără loc"
                if (it.get("extra") or {}).get("digital"):   # 1.5.9: it came by mail: only its PDF, in the app
                    where = "doar în aplicație (PDF din mail)" + (f", la {it['path']}" if it["path"] else "")
                note = rem_mod.shelf_note(it, today)   # 1.5.4: Jarvis can say whether it is still good; 1.5.12: and how many
                if note:
                    where += f" ({note})"
                if it["out_note"]:
                    where += f" (scos: {it['out_note']})"
                if it.get("note"):
                    where += f" (notă: {short_text(it['note'], 80)})"
                left = pend.get(str(it["id"]))
                if left and str(left.get("spot")) == str(it["location_id"]):   # 1.5.15
                    where += f" (lăsat de {left.get('by') or 'cineva'}, de pus la loc)"
                # description = key + search words, so Jarvis also finds "Bohrmaschine"
                words = " ".join(w for w in (it["tags"] or "", kinds_mod.words(it)) if w)
                want[f"inventar:{it['id']}"] = (f"{it['name']} → {where}", f"inventar:{it['id']} | {words}")
            async with httpx.AsyncClient(timeout=30, headers=hdr) as c:
                r = await c.post(
                    f"{ai_mod.HA_URL}/api/services/todo/get_items?return_response",
                    json={"entity_id": JARVIS_TODO, "status": "needs_action"},
                )
                r.raise_for_status()
                cur = r.json()["service_response"][JARVIS_TODO]["items"]
                have = {}
                for i in cur:
                    d = i.get("description") or ""
                    if d.startswith("inventar:"):
                        have[d.split(" |")[0]] = i
                for key, item in have.items():
                    if key not in want or want[key] != (item["summary"], item.get("description")):
                        await c.post(
                            f"{ai_mod.HA_URL}/api/services/todo/remove_item",
                            json={"entity_id": JARVIS_TODO, "item": item["uid"]},
                        )
                for key, (summary, desc) in want.items():
                    if key not in have or (have[key]["summary"], have[key].get("description")) != (summary, desc):
                        await c.post(
                            f"{ai_mod.HA_URL}/api/services/todo/add_item",
                            json={"entity_id": JARVIS_TODO, "item": summary, "description": desc},
                        )
            fails = 0
            # once more just after midnight: what expired today is said as expired from tomorrow on
            now = dt.datetime.now()
            nxt = dt.datetime.combine(now.date() + dt.timedelta(days=1), dt.time(0, 5))
            if _midnight["h"]:
                _midnight["h"].cancel()
            _midnight["h"] = asyncio.get_running_loop().call_later((nxt - now).total_seconds(), _sync_pending.set)
        except Exception as e:  # never kill the loop; Home Assistant may still be starting: try again a bit later
            fails += 1
            print("jarvis sync error:", e, flush=True)
            asyncio.get_running_loop().call_later(min(3600, 60 * 2 ** (fails - 1)), _sync_pending.set)


def short_text(t, n):
    """At most n characters, cut after a whole word, with „…” when something is left out (1.5.6: Jarvis's note)."""
    t = " ".join(str(t or "").split())
    if len(t) <= n:
        return t
    cut = t[:n - 1]
    if " " in cut and not t[n - 1].isspace():
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip(" ,;:.-–") + "…"


def changed():
    _sync_pending.set()
    _drops_wake.set()   # 1.5.15: something left in a spot may have been put away
    _already["t"] = 0.0  # the inventory changed: match the shopping list again
    _prints_wake.set()   # 1.7.7: a new act is read for what it holds


# ---------------- 1.5: low stock on the shopping list ----------------

async def add_to_shopping(name: str) -> bool:
    """Puts it on the shopping list, unless something with the same words is already there. True when it is there."""
    if not ai_mod.HA_TOKEN:
        return False
    ent = _shop["entity"]
    if not ent:
        lists = await ha_entities("todo", SHOP_LISTS, already_mod.is_shopping)
        ent = lists[0] if lists else ""
    if not ent:
        return False
    resp = await ha_service("todo", "get_items", {"entity_id": ent, "status": "needs_action"})
    want = already_mod.tokens(name)
    inside = lambda a, b: a and all(any(already_mod.close(x, y) for y in b) for x in a)
    for i in resp.get(ent, {}).get("items", []):
        have = already_mod.tokens(i.get("summary", ""))
        if inside(have, want) or inside(want, have):   # "Baterii AA" on the list covers "Baterii AA Varta", and back
            return True
    await ha_service("todo", "add_item", {"entity_id": ent, "item": name}, response=False)
    return True


def low_level(it) -> bool:
    """1.5.8: screws are not counted: the box is full, half full or nearly empty („puțin”)."""
    return (it.get("kind") or "") == "feronerie" and (it.get("extra") or {}).get("level") == "putin"


async def restock_check(iids):
    """Below its minimum (all its places together): on the shopping list, once, until there are enough again."""
    try:
        items, done = db.items(), set()
        for iid in iids:
            it = db.item(iid)
            if not it:
                continue
            grp = it.get("grp") or ""
            key = grp or f"id{it['id']}"
            if key in done:
                continue
            done.add(key)
            members = [i for i in items if (grp and i.get("grp") == grp) or i["id"] == it["id"]]
            mins = [i["min_qty"] for i in members if i.get("min_qty")]
            total = sum(int(i.get("qty") or 0) for i in members)
            flagged = any(i.get("restock") for i in members)
            low = any(low_level(i) for i in members)   # 1.5.8: a box of screws marked „puțin”
            if (mins and members and total < max(mins)) or low:
                if not flagged and await add_to_shopping(members[0]["name"]):
                    for i in members:
                        db.save_item({"id": i["id"], "restock": time.time()}, by="Inventar")
            elif flagged:
                for i in members:
                    db.save_item({"id": i["id"], "restock": None}, by="Inventar")
    except Exception as e:   # the list is a help, never a reason to fail a save
        print("restock error:", ai_mod.one_line(e), flush=True)


# ---------------- 1.5: the bin ----------------

def space_of(lid, it=None) -> str:
    """Whose place it is in ('' = Comun): the first place above it that belongs to someone; with „#” after it when
    the place is private (1.7.0), or when it is an act from their mail that only they see (1.7.3, it = the act, or the
    person whose acts from mail are in a place deleted with them): then only that person sees it in the bin."""
    by_id = {l["id"]: l for l in db.locations()}
    seen, start, p = set(), lid, ""
    while lid and lid in by_id and lid not in seen:
        seen.add(lid)
        if by_id[lid].get("profile"):
            p = by_id[lid]["profile"]
            break
        lid = by_id[lid]["parent_id"]
    private = bool(p) and is_private(start, by_id)
    o = mail_owner(it, place=p) if isinstance(it, dict) and is_mail_act(it) else (it if isinstance(it, str) else "")
    if o:   # 1.7.3: an act from mail (or a place with such acts in it): whose mailbox it came from
        return o + ("#" if private or not mail_shared(o) else "")
    return p + ("#" if private else "")


def unlink_photos(files):
    for f in files:
        (PHOTOS / Path(f).name).unlink(missing_ok=True)
    try:   # 1.7.6: the translation of an act deleted for good goes with it
        for f in TR_DIR.glob("*.json"):
            if f.stem.isdigit() and not db.item(int(f.stem)):
                f.unlink(missing_ok=True)
    except OSError:
        pass


def visible_trash(pid):
    shared = shared_with(pid)
    return {t["key"]: t for t in db.trash() if trash_seen(t, pid, shared)}


async def trash_loop():
    """Every six hours: what has been in the bin for 30 days goes for good, photos included."""
    while True:
        try:
            unlink_photos(db.purge(older_than=time.time() - TRASH_DAYS * 86400))
        except Exception as e:   # never kill the loop
            print("trash loop error:", e, flush=True)
        await asyncio.sleep(6 * 3600)


# ---------------- data API ----------------

@app.get("/api/snapshot")
def api_snapshot(request: Request):
    return snapshot(viewer(request))


@app.get("/api/scan")
def api_scan(request: Request):
    """1.5: the label this person just read with the phone's camera (once), for the page that opens or comes back."""
    return {"scan": scan_for(viewer(request))}


@app.get("/api/me")
def api_me(request: Request):
    return {"name": who(request), "profile": viewer(request), "ingress": bool(ha_user_id(request)), "printer": bool(PRINTER)}


@app.post("/api/profiles/share")
async def api_share(request: Request):
    """Whether the family also sees my places."""
    pid = viewer(request)
    if not pid:
        raise HTTPException(400, "Alege întâi cine ești")
    d = await request.json()
    ids = {p["id"] for p in db.profiles()}
    hide = [x for x in d["hide_from"] if x in ids and x != pid] if isinstance(d.get("hide_from"), list) else None
    db.set_share(pid, bool(d.get("share")), hide)   # 1.5.18: hide_from, the people who don't see them
    changed()
    return snapshot(pid)


@app.post("/api/codes/printed")
async def api_codes_printed(request: Request):
    """1.5.6: blank labels were printed. Their numbers are taken now, so a new box never gets one of them."""
    codes = (await request.json()).get("codes") or []
    db.reserve_codes([str(x) for x in codes if x][:500])
    return {"next_codes": db.next_codes()}


@app.get("/api/phone")
def api_phone():
    """State of the phone address (Tailscale), with the links the user still has to open."""
    return phone.state


@app.get("/api/qr.svg")
def api_qr(d: str):
    buf = io.BytesIO()
    # black on white with the full quiet zone: on the dark theme a transparent QR could not be scanned
    segno.make(d[:500], error="m").save(buf, kind="svg", scale=6, border=4, dark="#000", light="#fff")
    return Response(buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "max-age=86400"})


def clean_item(d: dict, old: dict | None = None) -> dict:
    """Kind and its fields consistent, dates well-formed, before anything is saved."""
    if old is None and not d.get("kind") and d.get("name"):
        x = kinds_mod.infer_cable(d["name"])
        if x:   # 1.5.7: „Cablu USB-C la Lightning, 1 m”, typed or said, is a cable with its two ends
            d["kind"], d["extra"] = "cablu", {**x, **(d.get("extra") or {})}
        else:   # 1.5.8: „Placă OSB 18 mm”, „Șuruburi 4x40 Torx”: a material or screws, with the size
            s = kinds_mod.infer_stock(d["name"])
            if s:
                d["kind"], d["extra"] = s[0], {**s[1], **(d.get("extra") or {})}
                if s[2] and not d.get("size"):
                    d["size"] = s[2]
    if "kind" in d or "extra" in d:
        kind = d.get("kind", (old or {}).get("kind") or "")
        extra = d.get("extra", (old or {}).get("extra") or {})
        d["kind"], d["extra"] = kinds_mod.clean(kind, extra)
    if "expires" in d:
        d["expires"] = kinds_mod._date(d["expires"])
    if d.get("kind") == "medicament" and isinstance(d.get("extra"), dict) and not d["extra"].get("form"):
        form = kinds_mod.infer_form(d.get("name", (old or {}).get("name")), d.get("tags", (old or {}).get("tags")))
        if form:   # 1.5.6: an ointment, a syrup or a spray is not counted in pills
            d["extra"]["form"] = form
    packs = d.get("extra", {}).get("packs") if d.get("kind") == "medicament" else None
    if isinstance(packs, list):   # 1.5.2: a medicine's boxes decide how many there are, when the first expires, when it was opened
        d["qty"] = len(packs)
        exps = sorted(p["exp"] for p in packs if p.get("exp"))
        if exps or not packs:
            d["expires"] = exps[0] if exps else ""
        opened = sorted(p["opened"] for p in packs if p.get("opened"))
        if opened:
            d["extra"]["opened"] = opened[0]
        else:
            d["extra"].pop("opened", None)
    for k in ("cond", "owner", "size"):
        if k in d:
            d[k] = str(d[k] or "").strip()[:60]
    if d.get("size") and d.get("kind", (old or {}).get("kind")) in kinds_mod.SIZE_KINDS:
        d["size"] = kinds_mod.clean_size(d["size"])   # 1.5.8: „20 x 20” and „20×20” are one size
    if "cond_note" in d:
        d["cond_note"] = str(d["cond_note"] or "").strip()[:120]
    if "note" in d:
        d["note"] = str(d["note"] or "").strip()[:500]
    if "ean" in d:
        d["ean"] = re.sub(r"\D", "", str(d["ean"] or ""))[:14]
    if "used" in d:   # when it was last used; None = nobody knows
        try:
            u = float(d["used"]) if d["used"] not in (None, "") else None
        except (TypeError, ValueError):
            u = None
        d["used"] = min(u, time.time() + 60) if u and u > 0 else None
    if "fate" in d:
        d["fate"] = d["fate"] if d["fate"] in FATES else ""
        d["fate_at"] = time.time()
    if "ad" in d:
        d["ad"] = clean_ad(d["ad"])
    if "grp" in d:
        d["grp"] = re.sub(r"[^\w-]", "", str(d["grp"] or ""))[:40]
    if "min_qty" in d:
        try:
            m = int(float(d["min_qty"])) if d["min_qty"] not in (None, "") else None
        except (TypeError, ValueError):
            m = None
        d["min_qty"] = m if m and 0 < m <= 100000 else None
    if "loan" in d:
        d["loan"] = clean_loan(d["loan"])
    d.pop("restock", None)   # set by the server when it puts the thing on the shopping list
    return d


def clean_loan(v) -> dict:
    """Lent to someone (dir "out") or borrowed from someone (dir "in"): who, since when, until when (optional)."""
    if not isinstance(v, dict) or not str(v.get("to") or "").strip():
        return {}
    out = {"to": " ".join(str(v["to"]).split())[:60], "dir": "in" if v.get("dir") == "in" else "out"}
    try:
        out["since"] = float(v.get("since") or time.time())
    except (TypeError, ValueError):
        out["since"] = time.time()
    due = kinds_mod._date(v.get("due"))
    if due:
        out["due"] = due
    return out


FATES = ("", "vand", "dau", "arunc", "pastrez")   # to sell, to give away, to throw away, to keep (not asked again for a year)
ZUSTAND = ("Neu", "Sehr Gut", "Gut", "In Ordnung", "Defekt")   # the conditions Kleinanzeigen offers
PRICE_TYPES = ("VB", "Festpreis", "Zu verschenken")


_DANGLING = {"und", "mit", "für", "oder", "inkl", "inkl.", "ohne", "von", "&", "+", "-", "–", "/"}


def ad_title(v, n: int = 65) -> str:
    """At most n characters; a title that is too long is cut after a whole word, not inside one."""
    s = " ".join(str(v or "").split())
    if len(s) <= n:
        return s
    words = s[:n + 1].split(" ")[:-1] if " " in s[:n + 1] else [s[:n]]
    while len(words) > 1 and words[-1].lower().strip(",;:") in _DANGLING:
        words.pop()
    t = " ".join(words).rstrip(" ,;:-–/")
    return t if len(t) >= n // 2 else s[:n]


def clean_ad(a) -> dict:
    """A Kleinanzeigen ad: the title has at most 65 characters, the text 4000; prices in whole euros."""
    a = a if isinstance(a, dict) else {}
    one = lambda v, n: " ".join(str(v or "").split())[:n]
    z = str(a.get("zustand") or "").strip().lower()
    out = {"title": ad_title(a.get("title")), "text": str(a.get("text") or "").strip()[:4000],
           "zustand": next((x for x in ZUSTAND if x.lower() == z), ""),
           "ptype": a.get("ptype") if a.get("ptype") in PRICE_TYPES else "VB",
           "category": one(a.get("category"), 80), "search": one(a.get("search"), 80), "note": one(a.get("note"), 240)}
    try:
        price = float(str(a.get("price")).replace("€", "").replace(",", ".").strip()) if a.get("price") not in (None, "") else None
    except ValueError:
        price = None
    out["price"] = int(round(price)) if price is not None and 0 <= price < 1e7 and out["ptype"] != "Zu verschenken" else None
    try:
        out["listed"] = float(a["listed"]) if a.get("listed") else None   # when the ad went online
    except (TypeError, ValueError):
        out["listed"] = None
    return out


def clean_ai_item(x: dict) -> dict:
    x["kind"], x["extra"] = kinds_mod.clean(x.get("kind"), x.get("extra"))
    x["expires"] = kinds_mod._date(x.get("expires"))
    x["size"] = str(x.get("size") or "").strip()[:60]
    if x["kind"] in kinds_mod.SIZE_KINDS:
        x["size"] = kinds_mod.clean_size(x["size"])
    return x


PLACE_KINDS = {"site", "room", "zone", "cupboard", "shelf", "drawer", "box", "folder", "car", "door", "vitrine"}   # 1.5.2: door, vitrine


def clean_place_extra(new, old) -> dict:
    """What a place keeps besides its columns: a bag or a case instead of a box ("form"), how a cupboard or a rack counts
    its shelves and drawers ("order": from the top or from the bottom), where exactly it stands, in words ("spot"),
    where it is on the front of its cupboard ("col", "row"), the letter of a rack ("rack"), the number of a bay of
    a long rack ("bay") and the side its bay 1 is on ("dir"), its size in cm ("dims": w, h, d),
    and where each of its shelves, drawers or boxes is on its photo ("marks": child id → [x %, y %]).
    Only the keys sent change."""
    out = dict(old) if isinstance(old, dict) else {}
    new = new if isinstance(new, dict) else {}
    if "form" in new:
        out["form"] = new["form"] if new["form"] in ("bag", "case") else ""
    if "order" in new:
        out["order"] = "bottom" if new["order"] == "bottom" else "top"
    if "spot" in new:   # where exactly, in words: "în spate, lângă ușa mare"
        out["spot"] = " ".join(str(new["spot"] or "").split())[:80]
    if "rack" in new:   # 1.5.8: the letter of a rack, for addresses as in a warehouse: A-2-3
        out["rack"] = re.sub(r"[^A-Z]", "", str(new["rack"] or "").upper())[:2]
    if "bay" in new:    # 1.5.8: the number of a bay of a long rack
        try:
            out["bay"] = int(new["bay"]) if 0 < int(new["bay"]) <= 50 else ""
        except (TypeError, ValueError):
            out["bay"] = ""
    if "dir" in new:    # 1.5.8: bay 1 on the right, looking at the rack (on the left when empty)
        out["dir"] = "right" if new["dir"] == "right" else ""
    if "virtual" in new:   # 1.5.17: a place that is only in the app (the acts that came by mail): no shelf, no binder
        out["virtual"] = bool(new["virtual"])
    for k in ("prev", "was_in"):   # 1.5.9: a folder that goes on another one („Facturi 2”); where a folder stood before it went away
        if k in new:
            out[k] = int(new[k]) if str(new[k] or "").isdigit() else ""
    if "moved_on" in new:   # 1.5.9: the day it went away from was_in
        out["moved_on"] = kinds_mod._date(new["moved_on"]) or ""
    if "inbox" in new:   # 1.5.9: the place where new papers gather until they go in their folders
        out["inbox"] = 1 if new["inbox"] in (1, True, "1", "true") else ""
    for k in ("col", "row"):   # 1.5.2: where a door, a drawer or a vitrine is on the front of a cupboard (column, from the top)
        if k in new:
            try:
                out[k] = int(new[k]) if 0 < int(new[k]) <= 20 else ""
            except (TypeError, ValueError):
                out[k] = ""
    if "dims" in new:   # 1.6.0: its size in cm (width, height, depth), for the 3D views at scale
        dims, src = {}, new["dims"] if isinstance(new["dims"], dict) else {}
        for k in ("w", "h", "d"):
            try:
                v = round(float(str(src.get(k, "")).replace(",", ".")))
            except (TypeError, ValueError):
                continue
            if 0 < v <= 3000:
                dims[k] = v
        out["dims"] = dims
    if "marks" in new:
        marks = {}
        for k, v in (new["marks"].items() if isinstance(new["marks"], dict) else []):
            try:
                x, y = float(v[0]), float(v[1])
            except (TypeError, ValueError, IndexError, KeyError):
                continue
            if str(k).isdigit() and 0 <= x <= 100 and 0 <= y <= 100:
                marks[str(k)] = [round(x, 1), round(y, 1)]
        out["marks"] = marks
    return {k: v for k, v in out.items() if v not in ("", None, {}, [])}


@app.post("/api/locations")
async def api_save_location(request: Request):
    data = await request.json()
    old = db.location(data["id"]) if data.get("id") else None
    if data.get("kind") and data["kind"] not in PLACE_KINDS:
        raise HTTPException(400, "Fel de loc necunoscut")
    if "extra" in data:
        if (data.get("kind") or (old or {}).get("kind")) == "car":
            data["extra"] = kinds_mod.clean_car(data["extra"])
        else:
            data["extra"] = clean_place_extra(data["extra"], (old or {}).get("extra"))
    if "profile" in data and data["profile"] not in {p["id"] for p in db.profiles()}:
        data["profile"] = ""  # Comun
    for k in ("level", "pos"):
        if k in data:
            data[k] = int(data[k]) if str(data[k]).isdigit() and 0 < int(data[k]) < 100 else None
    notes = []   # 1.5.6: the code sent was taken meanwhile: the place got another one, and the phone says so
    lid = db.save_location(data, notes)
    changed()
    return {"id": lid, "note": " ".join(notes), "snapshot": snapshot(viewer(request))}


@app.post("/api/locations/{lid}/photo")
async def api_location_photo(lid: int, photo: UploadFile = File(...)):
    big, _ = save_photo(await photo.read())
    db.save_location({"id": lid, "photo": big})
    return {"ok": True}


@app.delete("/api/locations/{lid}")
def api_delete_location(lid: int, request: Request, contents: str = "none", key: str = ""):
    """contents: "none" (what was inside stays without a place), "up" (moves into the place that held it),
    "all" (deleted with it)."""
    if contents not in ("none", "up", "all"):
        raise HTTPException(400, "contents: none, up sau all")
    pid = viewer(request)
    if lid not in {l["id"] for l in scope(pid)[0]}:
        raise HTTPException(404, "Locul nu există")
    l = db.location(lid)
    key = re.sub(r"[^\w-]", "", key)[:64] or uuid.uuid4().hex
    title = f"{l.get('code') or ''} {l['name']}".strip() if l["kind"] == "box" else l["name"]
    under, kids = {lid}, {}
    for x in db.locations():
        kids.setdefault(x.get("parent_id"), []).append(x["id"])
    todo = [lid]
    while todo and contents == "all":   # with everything inside
        for k in kids.get(todo.pop(), []):
            if k not in under:
                under.add(k)
                todo.append(k)
    held = next((mail_owner(i) for i in db.items() if i.get("location_id") in under and is_mail_act(i)), None)
    # 1.7.3: acts from someone's mail go with it: the bin entry is theirs, as the acts were
    db.delete_location(lid, contents, by=who(request), key=key, title=title, space=space_of(lid, held or None))
    changed()
    return {**snapshot(pid), "key": key}


@app.post("/api/items")
async def api_save_item(request: Request, data: str = Form(...), photo: UploadFile | None = File(None),
                        more: list[UploadFile] | None = File(None)):
    d = clean_item(json.loads(data))
    auto = bool(d.pop("auto", False))   # photographed in a row, nothing typed: the AI names it in the background
    read_all = bool(d.pop("read", False))   # 1.5.10: it has photos the AI has not seen yet (taken without signal)
    want_photo = d.pop("product_photo", True) is not False   # 1.5: from a scanned product, its picture unless declined
    pile = bool(d.pop("pile", False))   # 1.5.11: its photo shows the whole pile it came from: the AI reads only its name
    scan = clean_scan(d.pop("scan", None))   # 1.5.9: a page of papers photographed one after another
    raw = await photo.read() if photo is not None else None
    if raw is not None:
        d["photo"], d["thumb"] = save_photo(raw, 2400 if d.get("kind") == "act" else 1600)
    sugg = d.pop("suggested_location_id", None)
    again = not d.get("id") and d.get("client_id") and db.item_by_client(d["client_id"])   # sent again: the answer did not reach the phone
    iid = db.save_item(d, by=who(request))
    if scan:   # read with the other pages of its batch, once they are all here: not on its own
        sc = db.scan_page(scan["b"], scan["i"], scan["n"], iid, d.get("location_id"), scan["mode"], by=who(request))
        if sc and sc["got"] >= sc["n"] and sc["status"] == "":
            later(read_scan(scan["b"]))
        changed()
        return {"id": iid, "item": db.item(iid)}
    for f in [] if again else (more or [])[:AI_PHOTOS * 2]:   # 1.5.10: more photos of the same thing, taken with it (the label, the back)
        b, s = save_photo(await f.read(), 2400 if d.get("kind") == "act" else 1600)
        db.add_photo(iid, b, s)
    if auto and raw is not None:
        later(enrich(iid, item_images(iid), naming=True))
    elif raw is not None and pile and not d.get("tags") and not d.get("id") and not again:
        later(enrich(iid))
    elif raw is not None and not pile and (read_all or not d.get("tags")) and not d.get("id") and not again:
        later(enrich(iid, item_images(iid)))   # a photo but no search words yet (typed by hand, found by photo)
    if sugg and d.get("location_id") and str(sugg) != str(d["location_id"]):
        db.add_correction(d.get("name", ""), d.get("tags", ""), sugg, d["location_id"])
    if photo is None and d.get("ean") and want_photo:
        later(photo_from_barcode(iid, d["ean"]))
    if photo is None and not d.get("tags") and not d.get("id"):
        later(enrich(iid))  # added by voice or by hand: the AI adds search words in the background
    if d.get("grp") or d.get("min_qty") or low_level(d):
        later(restock_check([iid]))
    changed()
    return {"id": iid, "item": db.item(iid)}


@app.post("/api/items/{iid}/photo")
async def api_item_photo(iid: int, photo: UploadFile = File(...), read: int = Form(0)):
    """One more photo of an item (the first one becomes its main photo). read: the AI looks at all its photos again
    and fills what is still empty (1.5.10: a label or a rating plate photographed later)."""
    it = db.item(iid)
    if not it:
        raise HTTPException(404, "Obiectul nu există")
    raw = await photo.read()
    big, small = save_photo(raw, 2400 if it.get("kind") == "act" else 1600)
    db.add_photo(iid, big, small)
    if read or not it.get("tags") or not it.get("description") or not it.get("kind"):
        later(enrich(iid, item_images(iid), naming=stand_in(it)))
    changed()
    return {"item": db.item(iid), "photos": db.photos().get(iid, [])}


@app.post("/api/items/{iid}/reread")
async def api_item_reread(iid: int):
    """Read its photos again, all of them (1.5.10): what is still empty gets filled. Photographed in a row but not
    named (the AI was not reachable then): it gets its name too; a name the person gave stays."""
    it = db.item(iid)
    if not it or not it.get("photo"):
        raise HTTPException(404, "Obiectul nu are poză")
    imgs = item_images(iid)
    if not imgs:
        raise HTTPException(404, "Poza nu mai există")
    await enrich(iid, imgs, naming=stand_in(it))
    return {"item": db.item(iid)}


@app.delete("/api/items/{iid}/photos/{pid}")
def api_item_photo_delete(iid: int, pid: int):
    """pid 0 = the main photo."""
    for f in db.delete_photo(iid, pid):
        (PHOTOS / Path(f).name).unlink(missing_ok=True)
    changed()
    return {"item": db.item(iid), "photos": db.photos().get(iid, [])}


@app.post("/api/items/{iid}/photos/{pid}/main")
def api_item_photo_main(iid: int, pid: int):
    db.main_photo(iid, pid)
    changed()
    return {"item": db.item(iid), "photos": db.photos().get(iid, [])}


_bg: set = set()


def later(coro):
    """Run in the background; keep a reference so the task is not collected before it ends."""
    t = asyncio.create_task(coro)
    _bg.add(t)
    t.add_done_callback(_bg.discard)


AI_PHOTOS = 6          # 1.5.10: the photos of one thing the AI looks at together (front, label, rating plate, back)
NO_FACTS = ("medicament", "act", "roti")   # these have their own fields: nothing read on a label goes to the facts


def stand_in(it: dict) -> bool:
    """Photographed in a row while the AI was not reachable: it still has the name the phone gave it, so the AI names it."""
    return it.get("name") in (PAGE_NAME, "Lucru nou, de recunoscut") or bool(re.fullmatch(r"Lăsat de .{1,60}", it.get("name") or ""))   # 1.5.15


def item_images(iid: int) -> list:
    """1.5.10: the photos of a thing as the AI gets them, in their order, at most AI_PHOTOS: with more, the main one and
    the newest (a photo just added, often its label, is always read)."""
    it = db.item(iid) or {}
    files = [PHOTOS / Path(f).name for f in [it.get("photo")] + [p["file"] for p in db.photos().get(iid, [])] if f]
    files = [f for f in files if f.exists()]
    if len(files) > AI_PHOTOS:
        files = files[:1] + files[-(AI_PHOTOS - 1):]
    out = []
    for f in files:
        try:
            out.append(ai_jpeg(f.read_bytes()))
        except Exception as e:   # a damaged file: the others are still read
            print("photo for the AI:", f.name, ai_mod.one_line(e), flush=True)
    return out


async def enrich(iid: int, image: bytes | list | None = None, naming: bool = False):
    """Search words, description and kind for an item that has only a name (said or typed),
    from the name or from its photos (1.5.10: all of them, read together). Only fills what is still empty: the user's
    own words win; what the AI reads on a label or a rating plate is added to the facts, next to the person's own.
    naming: photographed in a row with a stand-in name, so the AI names it too (unless renamed meanwhile)."""
    if not ai.available:
        return
    imgs = [image] if isinstance(image, (bytes, bytearray)) else [i for i in (image or []) if i][:AI_PHOTOS]
    try:
        it = db.item(iid)
        if not it or (it.get("extra") or {}).get("no_ai"):   # 1.5: a paper kept away from the AI (talon, insurance)
            return
        locs, items, by_id, path, cond, site = ctx()
        more = f" (pus în {path(it['location_id'])})" if it.get("location_id") else ""
        if it.get("note"):
            more += f"; notă: {it['note']}"
        photo = ai_mod.photos_line(len(imgs), facts=it.get("kind") not in NO_FACTS) if imgs else ""
        first_name = it["name"]
        naming_txt = ("Numele de acum e doar provizoriu: pune în \"name\" un nume scurt și clar, cum l-ar căuta omul "
                      "(la acte: ce e și de la cine, ex. „Factură Telekom noiembrie 2026”).\n") if naming else ""
        # a paper about one of the cars (service invoice, insurance, tax, TÜV) is linked to it by plate or model
        cars = [l for l in locs if l.get("kind") == "car"]
        cars_txt = ""
        if cars and it.get("kind") in ("", "act", "roti"):
            def car_name(c):
                plate = str((c.get("extra") or {}).get("plate") or "")
                return f'{c["id"]} = {c["name"]}' + (f" ({plate})" if plate else "")
            cars_txt = ("Mașinile casei: " + "; ".join(car_name(c) for c in cars) + ". Dacă e un act despre una dintre ele "
                        "(după numărul de înmatriculare sau model: service, piese, asigurare, impozit, TÜV, talon) sau roți "
                        "pentru ea, pune id-ul ei în extra \"car\".\n")
        res = await ai.ask(ai_mod.ENRICH.format(name=it["name"], more=more, photo=photo, naming=naming_txt,
                                                kinds=ai_mod.kinds_prompt(kinds_mod.KINDS), cars=cars_txt), imgs)
        res = clean_ai_item(res if isinstance(res, dict) else {})
        x = res.get("extra") or {}
        if "car" in x and str(x["car"]) not in {str(c["id"]) for c in cars}:
            x.pop("car")
        it = db.item(iid)  # the user may have changed it meanwhile
        if not it:
            return
        upd = {"id": iid}
        if naming and it["name"] == first_name and str(res.get("name") or "").strip():
            upd["name"] = str(res["name"]).strip()[:120]
        if not it.get("tags") and res.get("tags"):
            upd["tags"] = tags_str(res["tags"])[:300]
        if not it.get("description") and res.get("description"):
            upd["description"] = str(res["description"])[:300]
        read = [] if (it.get("kind") or res.get("kind")) in NO_FACTS else (res.get("extra") or {}).get("facts") or []
        if res.get("kind") and (not it.get("kind") or it["kind"] == res["kind"]):
            # the kind it was filed as (a paper in a folder) keeps the user's fields; the AI fills the rest
            upd["kind"], upd["extra"] = res["kind"], {**res.get("extra", {}), **(it.get("extra") or {})}
        mine = (it.get("extra") or {}).get("facts") or []
        facts = kinds_mod.clean_facts(mine + read)   # 1.5.10: the person's own answers first; a key read again is not doubled
        if facts != mine:
            upd["extra"] = {**(upd.get("extra") or it.get("extra") or {}), "facts": facts}
        elif "extra" in upd and not mine:
            upd["extra"].pop("facts", None)
        for k in ("size", "expires"):
            if not it.get(k) and res.get(k):
                upd[k] = res[k]
        if len(upd) > 1:
            db.save_item(upd, by="AI")
            changed()
    except Exception as e:  # a missing search word is no reason to fail anything
        print("enrich error:", iid, ai_mod.one_line(e), flush=True)


# ---------------- 1.5.9: papers photographed one after another ----------------

SCAN_CHUNK = 6      # pages the AI reads at once: enough to see where an act ends, few enough for a quick answer
SCAN_DAYS = 14      # how long a batch is shown on the phone
PAGE_NAME = "Act nou, de citit"
_reading: set = set()


def clean_scan(x):
    """{b: the batch, chosen by the phone; i: this page, from 0; n: how many pages; mode: '' or 'sort'}, or None."""
    if not isinstance(x, dict):
        return None
    b = re.sub(r"[^\w-]", "", str(x.get("b") or ""))[:40]
    try:
        i, n = int(x.get("i")), int(x.get("n"))
    except (TypeError, ValueError):
        return None
    if not b or not 0 <= i < n <= 2000:
        return None
    return {"b": b, "i": i, "n": n, "mode": x.get("mode") if x.get("mode") in ("sort", "pdf") else ""}


def scans_seen(locs):
    """The batches of the last days, for the places this person sees."""
    ok = {l["id"] for l in locs}
    out = []
    for sc in db.scans(time.time() - SCAN_DAYS * 86400):
        if sc["place"] and sc["place"] not in ok:
            continue
        out.append({"b": sc["batch"], "n": sc["n"], "got": sc["got"], "place": sc["place"], "mode": sc["mode"], "status": sc["status"],
                    "err": sc["err"], "docs": sc["docs"], "pages": [p["item_id"] for p in sc["pages"]], "seen": bool(sc["seen"]), "at": sc["at"]})
    return out


def folder_of(lid, by_id):
    """The folder something is in: the place itself, or the nearest one around it."""
    x, n = by_id.get(lid), 0
    while x and n < 40:
        if x["kind"] == "folder":
            return x["id"]
        x, n = by_id.get(x.get("parent_id")), n + 1
    return None


def folders_info(locs, items, by_id):
    """Every folder, with what is in it (how many acts, from whom, of what kind), whether it is full, the folder that
    goes on it („Facturi 2” after „Facturi”) and where it stands."""
    folders = [l for l in locs if l["kind"] == "folder"]
    st = {f["id"]: {"n": 0, "from": Counter(), "types": Counter()} for f in folders}
    for it in items:
        if it.get("kind") != "act" or not it.get("location_id"):
            continue
        f = folder_of(it["location_id"], by_id)
        if f in st:
            x = it.get("extra") or {}
            st[f]["n"] += 1
            if str(x.get("from") or "").strip():
                st[f]["from"][str(x["from"]).strip()] += 1
            if x.get("doctype"):
                st[f]["types"][x["doctype"]] += 1
    nxt = {}
    for f in folders:
        p = (f.get("extra") or {}).get("prev")
        if p in st and p != f["id"]:
            nxt[p] = f["id"]
    return {f["id"]: {"id": f["id"], "name": f["name"], "path": db.path_of(f["parent_id"], by_id) if f.get("parent_id") else "",
                      "n": st[f["id"]]["n"], "from": st[f["id"]]["from"].most_common(4),
                      "types": [t for t, _ in st[f["id"]]["types"].most_common(3)], "full": bool(f.get("full")),
                      "next": nxt.get(f["id"])} for f in folders}


def series_end(fid, info):
    """The last folder of a series (Facturi → Facturi 2 → Facturi 3): where new papers go."""
    seen = set()
    while fid in info and info[fid].get("next") and fid not in seen:
        seen.add(fid)
        fid = info[fid]["next"]
    return fid


def series_of(fid, info):
    """Every folder of the series this one is in."""
    prev = {v["next"]: k for k, v in info.items() if v.get("next")}
    first, seen = fid, set()
    while first in prev and first not in seen:
        seen.add(first)
        first = prev[first]
    out, x = [], first
    while x in info and x not in out:
        out.append(x)
        x = info[x].get("next")
    return out


def virtual_root(lid, by_id):
    """1.5.17: the place only in the app (extra.virtual) that something is in, or None for the real ones."""
    x, n = by_id.get(lid), 0
    while x and n < 40:
        if (x.get("extra") or {}).get("virtual"):
            return x["id"]
        x, n = by_id.get(x.get("parent_id")), n + 1
    return None


def info_near(info, lid, by_id):
    """1.5.17: the folders the AI may choose for an act in lid: those of the same place only in the app (a person's
    mail, not the binders on the shelf), or only the real binders for a paper photographed. So a PDF from mail never
    lands in a binder, nor in somebody else's mail."""
    root = virtual_root(lid, by_id) if lid else None
    if root is None:
        return {k: v for k, v in info.items() if virtual_root(k, by_id) is None}
    part = digital_part(lid, by_id)   # 1.7.3: a person's part, also when several stand in one place only in the app
    return {k: v for k, v in info.items() if virtual_root(k, by_id) is not None and is_under(k, part, by_id)}


def digital_part(lid, by_id):
    """1.7.3: the part of the digital world something is in: itself, or the first place above it, that is not a folder
    (a person's „Acte” with their folders, also when the parts of several people stand in one place only in the app)."""
    x, n = by_id.get(lid), 0
    while x and n < 40:
        if x.get("kind") != "folder":
            return x["id"]
        x, n = by_id.get(x.get("parent_id")), n + 1
    return None


def is_under(lid, top, by_id) -> bool:
    """1.7.3: whether lid is top or is somewhere inside it."""
    x, n = by_id.get(lid), 0
    while x and n < 40:
        if x["id"] == top:
            return True
        x, n = by_id.get(x.get("parent_id")), n + 1
    return False


def folder_lines(info, skip=None):
    """The folders for the AI: id, name, where it stands and what is in it."""
    lines = []
    for f in sorted(info.values(), key=lambda f: f["name"].lower()):
        if f["id"] == skip:
            continue
        what = [f"{f['n']} acte" if f["n"] else "gol încă"]
        if f["from"]:
            what.append("de la: " + ", ".join(f"{k} ({v})" for k, v in f["from"]))
        if f["types"]:
            what.append("mai ales: " + ", ".join(kinds_mod.option_label("act", "doctype", t) for t in f["types"]))
        if f["full"]:
            what.append("PLIN")
        where = " › ".join(f["path"].split(" › ")[-2:]) if f["path"] else ""
        lines.append(f"- id={f['id']} „{f['name']}”" + (f" ({where})" if where else "") + ": " + "; ".join(what))
    return "\n".join(lines[:60])


def doc_brief(it):
    x = it.get("extra") or {}
    bits = [f"de la {x['from']}" if x.get("from") else "", f"nr. {x['ref']}" if x.get("ref") else "", f"din {x['date']}" if x.get("date") else ""]
    return f"„{it['name']}”" + (" (" + ", ".join(b for b in bits if b) + ")" if any(bits) else "")


async def read_scan(batch: str):
    """The pages of a batch, read by the AI a few at a time: which page starts an act and which one goes on the act
    before it (page 2 of an invoice, the terms on the back), what each act is, and the folder it goes in (papers to
    file), or the folder it should be in when it is not this one. The pages of an act become one act, with every page
    a photo of it. Pages read before (a second try) stay as they are."""
    if batch in _reading:
        return
    _reading.add(batch)
    try:
        sc = db.scan(batch)
        if not sc or sc["status"] in ("reading", "done"):
            return
        if not ai.available:
            db.scan_set(batch, status="failed", err="AI-ul nu e pus la punct: verifică setările aplicației.")
            return
        db.scan_set(batch, status="reading", err="")
        changed()
        sp = space_of(sc["place"]) if sc["place"] else ""   # 1.7.0: PDFs in someone's digital part: their folders
        locs, items, by_id, path, cond, site = ctx(sp.rstrip("#"))   # 1.7.2: as its owner sees it, shared or not
        info = folders_info(locs, items, by_id)
        here = folder_of(sc["place"], by_id) if sc["place"] else None
        mode = sc["mode"]
        if mode != "pdf":   # 1.5.17: paper photographed: only real binders
            info = info_near(info, sc["place"], by_id)
        cars = [l for l in locs if l.get("kind") == "car"]
        docs = [d for d in sc["docs"] if (db.item(d) or {}).get("deleted") is None and db.item(d)]
        pages = []
        for p in sc["pages"]:
            it = db.item(p["item_id"])
            if it and it.get("deleted") is None and it["name"] == PAGE_NAME and it.get("photo") and (PHOTOS / Path(it["photo"]).name).exists():
                pages.append(it)
        if mode == "pdf":   # each file is an act of its own, with its pages: read one by one, then put in its folder
            todo = []
            for p in sc["pages"]:
                it = db.item(p["item_id"])
                if not it or it.get("deleted") is not None or it["id"] in docs:
                    continue
                if any(it["id"] == x["id"] for x in pages):
                    todo.append(it)
                else:   # a PDF without pictures (locked with a password): shown with the others, not read
                    docs.append(it["id"])
            await read_files(batch, todo, docs, info, cars, by_id)
            db.scan_set(batch, status="done", docs=docs, err="")
            return
        cur = db.item(docs[-1]) if docs else None
        if here:
            where = f"Paginile sunt din dosarul „{by_id[here]['name']}” ({path(by_id[here].get('parent_id'))}), răsfoit de la început."
        else:
            place = by_id.get(sc["place"])
            where = "Sunt hârtii noi" + (f", adunate în „{place['name']}”" if place else "") + ", care trebuie puse în dosarele lor."
        if mode == "sort":
            rule = ("Dosarele (bibliorafturile) de acum și ce e în ele:\n" + folder_lines(info) + "\n"
                    "Pentru fiecare act alege dosarul în care merge, după cine l-a trimis și ce fel de act e, ca actele care "
                    "sunt deja acolo: \"folder\" = id-ul lui. Un dosar PLIN se poate alege: aplicația face continuarea lui. "
                    "Dacă niciunul nu se potrivește, \"folder\": null și \"new_folder\" = un nume scurt pentru un dosar nou "
                    "(„Asigurări”, „Bancă”).\n") if info else "\"folder\": null; \"new_folder\" = un nume scurt pentru dosarul în care ar merge.\n"
        else:
            others = folder_lines(info, skip=here)
            rule = ("Celelalte dosare și ce e în ele:\n" + others + "\n"
                    "Dacă un act nu are ce căuta în dosarul ăsta și se potrivește clar cu unul din listă (alt expeditor, alt "
                    "subiect), pune id-ul aceluia în \"folder\"; altfel \"folder\": null.\n") if others else "\"folder\": null.\n"
        car_txt = car_lines(cars)
        doctypes = "/".join(o[0] for o in next(f for f in kinds_mod.KINDS["act"]["fields"] if f["k"] == "doctype")["options"])
        car_ids = {c["id"] for c in cars}
        for k in range(0, len(pages), SCAN_CHUNK):
            part = pages[k:k + SCAN_CHUNK]
            prev = (f"Pagina dinaintea pozei 1 era din actul {doc_brief(cur)}: poza 1 poate fi continuarea lui.\n" if cur else "")
            imgs = [ai_jpeg((PHOTOS / Path(it["photo"]).name).read_bytes(), 1600) for it in part]
            res = await ai.ask(ai_mod.SCAN.format(n=len(part), where=where, prev=prev, doctypes=doctypes, car=car_txt, folders=rule), imgs)
            got = {}
            for r in (res.get("pages") if isinstance(res, dict) else None) or []:
                if isinstance(r, dict) and str(r.get("p", "")).isdigit():
                    got[int(r["p"])] = r
            for j, it in enumerate(part, 1):
                r = got.get(j) or {}
                if r.get("dup") is True and j > 1:   # the same sheet photographed twice: the bin keeps it 30 days
                    db.delete_item(it["id"], by="AI", title="Pagină fotografiată de două ori", space=space_of(it.get("location_id")))
                    continue
                if r.get("blank") is True and not (r.get("doc") or {}).get("name"):
                    db.delete_item(it["id"], by="AI", title="Pagină goală, din pozele unui dosar", space=space_of(it.get("location_id")))
                    continue
                if cur is None or r.get("new") is not False:
                    doc = r.get("doc") if isinstance(r.get("doc"), dict) else {}
                    scan_doc(it, doc, info, here, mode, car_ids)
                    cur = db.item(it["id"])
                    docs.append(it["id"])
                else:
                    db.move_photos(it["id"], cur["id"])
                    db.delete_item(it["id"], by="AI", trash=False)
            db.scan_set(batch, docs=docs)
            changed()
        db.scan_set(batch, status="done", docs=docs, err="")
    except ai_mod.AIBusy as e:
        print("scan: AI busy:", ai_mod.one_line(e), flush=True)
        db.scan_set(batch, status="failed", err=e.human)
    except ai_mod.AIError as e:
        print("scan: AI error:", ai_mod.one_line(e), flush=True)
        db.scan_set(batch, status="failed", err=e.human)
    except Exception as e:   # a page that cannot be read is no reason to lose the others: they wait for another try
        print("scan error:", batch, ai_mod.one_line(e), flush=True)
        db.scan_set(batch, status="failed", err="AI-ul n-a putut citi paginile acum. Mai încearcă o dată.")
    finally:
        _reading.discard(batch)
        changed()


def car_lines(cars):
    if not cars:
        return ""
    return ("- \"car\": id-ul mașinii, dacă actul e despre una dintre ele (după numărul de înmatriculare sau model: "
            "service, piese, asigurare, impozit, TÜV): " + "; ".join(
                f'{c["id"]} = {c["name"]}' + (f' ({(c.get("extra") or {}).get("plate")})' if (c.get("extra") or {}).get("plate") else "")
                for c in cars) + "; altfel null;\n")


async def read_files(batch, acts, docs, info, cars, by_id):
    """1.5.9: acts that came by mail (a PDF, or a picture): the AI reads each one (its first pages). Put in a folder
    already, it stays there (the AI only says when it belongs in another one); otherwise it goes in the folder the AI
    chose, when that folder has room, or waits with the proposal (that folder is full, a new folder)."""
    doctypes = "/".join(o[0] for o in next(f for f in kinds_mod.KINDS["act"]["fields"] if f["k"] == "doctype")["options"])
    car_ids = {c["id"] for c in cars}
    all_info = info
    for it in acts:
        files = [it["photo"]] + [p["file"] for p in db.photos().get(it["id"], [])]
        imgs = [ai_jpeg((PHOTOS / Path(f).name).read_bytes(), 1600) for f in files[:SCAN_CHUNK] if (PHOTOS / Path(f).name).exists()]
        if not imgs:
            docs.append(it["id"])
            continue
        here = folder_of(it["location_id"], by_id) if it.get("location_id") else None
        info = info_near(all_info, it.get("location_id"), by_id)   # 1.5.17
        root = virtual_root(it.get("location_id"), by_id) if it.get("location_id") else None
        part = digital_part(it["location_id"], by_id) if root else None   # 1.7.3: the person's part of it
        where = "Sunt paginile unui singur act venit pe mail (un PDF); scrie \"doc\" doar la poza 1, celelalte sunt \"new\": false."
        if here is None and root and info:   # 1.7.1: the digital part has its folders: one of them, never a new one
            rule = ("Dosarele părții digitale (doar în aplicație) și ce e în ele:\n" + folder_lines(info) + "\n"
                    "Alege OBLIGATORIU unul dintre ele: \"folder\" = id-ul lui, după numele dosarului chiar dacă e gol "
                    "(orice asigurare → Asigurări; mașina, auto, finanțarea sau service-ul mașinii → Mașină; programe, "
                    "abonamente, cumpărături → Facturi; impozite, ELSTER, Finanzamt → Impozite). Nu inventa dosare: dacă "
                    "nu se potrivește niciunul, alege dosarul „Altele”. \"new_folder\": null.\n")
        elif here:
            where += f" E pus în dosarul „{by_id[here]['name']}”."
            others = folder_lines(info, skip=here)
            rule = ("Celelalte dosare și ce e în ele:\n" + others + "\n"
                    "Dacă actul nu are ce căuta în dosarul ăsta și se potrivește clar cu unul din listă, pune id-ul aceluia "
                    "în \"folder\"; altfel \"folder\": null.\n") if others else "\"folder\": null.\n"
        elif info:
            rule = ("Dosarele (bibliorafturile) de acum și ce e în ele:\n" + folder_lines(info) + "\n"
                    "Alege dosarul în care ar sta actul, după cine l-a trimis și ce fel de act e, ca actele care sunt deja "
                    "acolo: \"folder\" = id-ul lui. Un dosar PLIN se poate alege. Dacă niciunul nu se potrivește, \"folder\": "
                    "null și \"new_folder\" = un nume scurt pentru un dosar nou („Asigurări”, „Bancă”).\n")
        else:
            rule = "\"folder\": null; \"new_folder\" = un nume scurt pentru dosarul în care ar merge.\n"
        res = await ai.ask(ai_mod.SCAN.format(n=len(imgs), where=where, prev="", doctypes=doctypes, car=car_lines(cars), folders=rule), imgs)
        doc = {}
        for r in (res.get("pages") if isinstance(res, dict) else None) or []:
            if isinstance(r, dict) and isinstance(r.get("doc"), dict):
                doc = r["doc"]
                break
        scan_doc(it, doc, info, here, "" if here else "sort", car_ids)
        new = db.item(it["id"])
        to = (new.get("extra") or {}).get("to")
        if here is None and root and isinstance(to, str) and to.startswith("new:"):   # 1.7.0: digital: the folder is made
            now = {l["id"]: l for l in db.locations()}
            mine = {f["id"]: {"id": f["id"], "name": f["name"], "n": 0, "next": None} for f in now.values()
                    if f["kind"] == "folder" and is_under(f["id"], part, now)}
            to = (near_folder(to[4:], info or mine, (new.get("extra") or {}).get("from"))   # 1.7.1: one he has first
                  or mail_folder(part, to[4:], binder_names(all_info, by_id)))
            if to not in info:   # 1.7.3: only a folder just made is new here
                info[to] = {"id": to, "name": to, "path": "", "n": 0, "from": [], "types": [], "full": False, "next": None}
        if here is None and isinstance(to, int) and to in info and not info[to]["full"]:   # a folder with room: there now
            x = dict(new["extra"])
            x.pop("to", None)
            db.save_item({"id": it["id"], "location_id": to, "extra": x}, by="AI")
            info[to]["n"] += 1
        docs.append(it["id"])
        db.scan_set(batch, docs=docs)
        changed()


def pdf_pages(raw: bytes, most: int = 30) -> list[bytes]:
    """1.5.9: the pages of a PDF as pictures (the longer side 2200 px), to see them and to read them with the AI."""
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "a.pdf"
        src.write_bytes(raw)
        subprocess.run(["pdftoppm", "-jpeg", "-jpegopt", "quality=85", "-scale-to", "2200", "-l", str(most), str(src), str(Path(d) / "p")],
                       check=True, timeout=180, capture_output=True)
        return [p.read_bytes() for p in sorted(Path(d).glob("p-*.jpg"), key=lambda p: int(p.stem.rsplit("-", 1)[-1]))]


@app.post("/api/acts/file")
async def api_act_file(request: Request, data: str = Form(...), file: UploadFile = File(...)):
    """1.5.9: an act that came by mail, put in the app: a PDF (or a picture). The PDF is kept; its pages become its
    photos. The AI reads it with the others sent together and puts it in its folder."""
    d = json.loads(data)
    cid = re.sub(r"[^\w-]", "", str(d.get("client_id") or ""))[:40]
    old = db.item_by_client(cid) if cid else None
    if old:   # sent again after a lost answer: it is already here
        return {"id": old["id"]}
    raw = await file.read()
    if len(raw) > 40_000_000:
        raise HTTPException(413, "Fișierul e prea mare (cel mult 40 MB).")
    pdf = raw[:5] == b"%PDF-"
    if not pdf:
        try:
            Image.open(io.BytesIO(raw)).verify()
        except Exception:
            raise HTTPException(400, "Pot pune aici doar PDF-uri și poze.")
    scan = clean_scan(d.get("scan"))
    place = int(d["location_id"]) if str(d.get("location_id") or "").isdigit() else None
    pid = viewer(request)
    if place is None and pid:   # 1.7.0: not in a binder on the shelf, but in the person's digital part (only theirs)
        place = mail_root(pid)
    sha = hashlib.sha256(raw).hexdigest()
    dup = same_file(sha, pid)
    pr = None
    if not dup and pdf:   # 1.7.7: the same act in another file (saved twice, downloaded again): the same words page by page
        pr = await asyncio.to_thread(dupes_mod.pdf_print_bytes, raw)
        dup = await asyncio.to_thread(same_print, pr, pid)
        if dup:
            db.add_mail_file(sha, dup)
    if dup:   # 1.7.0: already in the app (it came by itself from the mail, or was put in before): shown, not added again
        if scan:
            sc = db.scan_page(scan["b"], scan["i"], scan["n"], dup, place, "pdf", by=who(request))
            if sc and sc["got"] >= sc["n"] and sc["status"] == "":
                later(read_scan(scan["b"]))
        changed()
        return {"id": dup, "dup": True}
    title = " ".join(re.sub(r"\.(pdf|jpe?g|png|heic|webp)$", "", str(d.get("filename") or ""), flags=re.I).replace("_", " ").split())[:80]
    item = clean_item({"client_id": cid or None, "name": PAGE_NAME, "kind": "act", "qty": 1, "location_id": place, "tags": "",
                       "description": f"Venit pe mail: {title}" if title and pdf else "", "extra": {"digital": True}})
    pages = [raw]
    if pdf:
        item["file"] = uuid.uuid4().hex + ".pdf"
        (PHOTOS / item["file"]).write_bytes(raw)
        try:
            pages = await asyncio.to_thread(pdf_pages, raw)
        except Exception as e:   # locked with a password, or damaged: the file is kept, without pictures
            print("pdf pages:", ai_mod.one_line(e), flush=True)
            pages = []
    iid = db.save_item(item, by=who(request))
    db.add_mail_file(sha, iid)
    if pr:
        db.set_print(iid, item["file"], pr)
    for pg in pages:
        big, small = save_photo(pg, 2400)
        db.add_photo(iid, big, small)
    if not pages:
        db.save_item({"id": iid, "name": ("PDF: " + title) if title else "PDF fără poze"}, by=who(request))
    if scan:
        sc = db.scan_page(scan["b"], scan["i"], scan["n"], iid, place, "pdf", by=who(request))
        if sc and sc["got"] >= sc["n"] and sc["status"] == "":
            later(read_scan(scan["b"]))
    changed()
    return {"id": iid}


def act_pages_pdf(it) -> bytes | None:
    """1.5.17: what to print for an act: its PDF, or its photos (the pages) made into one PDF."""
    if it.get("file") and (PHOTOS / Path(it["file"]).name).exists():
        return (PHOTOS / Path(it["file"]).name).read_bytes()
    names = [it.get("photo")] + [p["file"] for p in db.photos().get(it["id"], [])]
    imgs = []
    for n in names:
        if n and (PHOTOS / Path(n).name).exists():
            imgs.append(Image.open(PHOTOS / Path(n).name).convert("RGB"))
    if not imgs:
        return None
    out = io.BytesIO()
    imgs[0].save(out, "PDF", save_all=True, append_images=imgs[1:], resolution=200)
    return out.getvalue()


def act_photo_files(it) -> list:
    """1.5.18: the pictures of an act's pages, in order: its photo, then the others (a PDF's pages, since 1.5.9)."""
    names = [it.get("photo")] + [p["file"] for p in db.photos().get(it["id"], [])]
    return [PHOTOS / Path(n).name for n in names if n and (PHOTOS / Path(n).name).exists()]


def pdf_count(f) -> int:
    """How many pages a PDF has (0 when it can't be read: locked with a password, or damaged)."""
    try:
        out = subprocess.run(["pdfinfo", str(f)], capture_output=True, timeout=30, text=True, errors="replace")
        m = re.search(r"^Pages:\s+(\d+)", out.stdout, re.M)
        return int(m.group(1)) if m else 0
    except Exception as e:
        print("pdfinfo:", ai_mod.one_line(e), flush=True)
        return 0


def act_sources(it) -> tuple:
    """1.5.18: what an act's pages are made of: ('pdf', its file, pages) or ('photos', [files], pages); ('', None, 0)."""
    f = PHOTOS / Path(it["file"]).name if it.get("file") else None
    if f and f.exists():
        n = pdf_count(f)
        if n:
            return "pdf", f, n
    files = act_photo_files(it)
    return ("photos", files, len(files)) if files else ("", None, 0)


def act_images(kind: str, src, pages: int, side: int):
    """1.5.18: the pages of an act as pictures, made one at a time: a page of the PDF drawn with its longer side `side`
    pixels (the sheet at the printer's resolution: sharp letters), or a photo of a page."""
    if kind == "pdf":
        for n in range(1, pages + 1):
            with tempfile.TemporaryDirectory() as d:
                subprocess.run(["pdftoppm", "-f", str(n), "-l", str(n), "-scale-to", str(side), "-singlefile", str(src), str(Path(d) / "p")],
                               check=True, timeout=180, capture_output=True)
                with Image.open(Path(d) / "p.ppm") as im:
                    im.load()
                    yield im
    else:
        for f in src[:pages]:
            with Image.open(f) as im:
                im.load()
                yield im


async def printer_state(i: int, timeout: float = 5) -> dict:
    """1.5.18: whether a printer of the list answers now and can print: on, with paper. The app runs at home, so this
    works from anywhere: at the hall, the printer at home still gets the act."""
    p = PRINTERS[i]
    try:
        x = await printer_mod.info(p["uri"], timeout)
        return {"i": i, "name": p["name"], "ok": True, "ready": x["state"] != "oprită" and not x["problems"], **x}
    except Exception as e:
        return {"i": i, "name": p["name"], "ok": False, "ready": False, "error": ai_mod.one_line(e),
                "why": "Nu răspunde: e oprită, doarme adânc sau și-a schimbat adresa în rețea (IP fix în router)."}


@app.get("/api/printers")
async def api_printers():
    """1.5.18: the printers of the house, each checked now: on and ready, without paper, or not answering; whether
    they print on both sides and how many copies they make."""
    return {"printers": list(await asyncio.gather(*(printer_state(i) for i in range(len(PRINTERS)))))}


def print_mode(st: dict, sides: str) -> tuple:
    """1.5.18: how this printer gets an act: its PDF; the pages as PWG raster pictures (HP ENVY), all in one job; or as
    JPEG, a page a job. ('', None) when it takes none of them."""
    fmts = st.get("formats") or []
    if not fmts or "application/pdf" in fmts:
        return "pdf", None
    plan = printer_mod.pwg_plan(st, sides)
    if plan:
        return "pwg", plan
    return ("jpeg", None) if "image/jpeg" in fmts else ("", None)


def my_acts(request: Request) -> dict:
    """1.5.18: the acts this person sees (theirs, the shared ones, the common ones): only these are printed."""
    return {x["id"]: x for x in scope(viewer(request))[1] if x.get("kind") == "act"}


@app.post("/api/print/acts")
async def api_print_acts(request: Request):
    """1.5.17: one act or several, sent to a printer of the house. {ids, copies, sides, printer: index, force}
    1.5.18: the printer is asked first whether it is on and ready; if not, nothing is sent and he is told why.
    1 to 99 copies, in order; on both sides of the sheet when the printer can; only acts this person sees."""
    if not PRINTERS:
        raise HTTPException(400, "Nu e pusă nicio imprimantă: Home Assistant › Aplicații › Inventar › Configurare › Imprimantă.")
    d = await request.json()
    i = int(d.get("printer") or 0) if str(d.get("printer") or "0").isdigit() else 0
    i = i if i < len(PRINTERS) else 0
    st = await printer_state(i)
    if not st["ok"]:
        raise HTTPException(503, f"„{st['name']}” {st['why'][0].lower() + st['why'][1:]}")
    if not st["ready"] and not d.get("force"):
        raise HTTPException(409, f"„{st['name']}” " + (", ".join(st["problems"]) or "e oprită") + ". Rezolvă și mai încearcă.")
    try:
        copies = int(d.get("copies") or 1)
    except (TypeError, ValueError):
        copies = 1
    copies = max(1, min(copies, st.get("copies_max") or 99, 99))
    sides = str(d.get("sides") or "one-sided")
    if sides not in printer_mod.SIDES or (sides != "one-sided" and sides not in st.get("sides", [])):
        sides = "one-sided"
    mode, plan = print_mode(st, sides)
    if not mode:
        raise HTTPException(415, f"„{st['name']}” nu primește nici PDF, nici poze. Tipărește de pe telefon.")
    if mode == "jpeg":
        sides = "one-sided"   # a page a job: no backs
    side_attr = sides if st.get("sides") else ""   # a printer that says nothing about sides is not told either
    collate = copies > 1 and bool(st.get("collate"))
    acts = my_acts(request)
    uri, user = PRINTERS[i]["uri"], who(request) or "Inventar"
    done, failed, cut = [], [], []
    for iid in [int(x) for x in (d.get("ids") or []) if str(x).isdigit()][:200]:
        it = acts.get(iid)
        if not it:
            failed.append({"id": iid, "name": "Un act", "error": "nu e printre actele pe care le vezi"})
            continue
        try:
            if mode == "pdf":
                pdf = await asyncio.to_thread(act_pages_pdf, it)
                if not pdf:
                    raise RuntimeError("actul n-are PDF sau poze")
                await printer_mod.print_doc(uri, pdf, "application/pdf", it["name"], user, copies, side_attr, collate=collate)
            else:
                kind, src, pages = await asyncio.to_thread(act_sources, it)
                if not pages:
                    raise RuntimeError("actul n-are PDF sau poze")
                if pages > PRINT_PAGES:
                    cut.append(it["name"])
                    pages = PRINT_PAGES
                if mode == "pwg":   # HP ENVY: the pages as pictures, all in one job, drawn while the printer takes them
                    w, h = printer_mod.sheet_px(plan)
                    doc = printer_mod.pwg_stream(act_images(kind, src, pages, max(w, h)), plan, pages, photo=kind == "photos")
                    await printer_mod.print_doc(uri, doc, "image/pwg-raster", it["name"], user, copies, side_attr, collate=collate)
                else:
                    if kind == "pdf":
                        jpgs = await asyncio.to_thread(pdf_pages, Path(src).read_bytes(), pages)
                    else:
                        jpgs = [f.read_bytes() for f in src[:pages]]
                    for n, pg in enumerate(jpgs, 1):
                        await printer_mod.print_doc(uri, pg, "image/jpeg", f"{it['name']} ({n})", user, copies)
            done.append(it["id"])
        except Exception as e:
            failed.append({"id": it["id"], "name": it["name"], "error": ai_mod.one_line(e)})
    return {"printed": done, "failed": failed, "printer": st["name"], "copies": copies, "sides": sides, "cut": cut,
            "pages_max": PRINT_PAGES}


@app.get("/tipar", response_class=HTMLResponse)
def print_view(request: Request, ids: str = ""):
    """1.5.18: „De pe telefon”: the acts chosen, as pages, for the print menu of the phone or of the computer. That menu
    finds the printers near it (at somebody else's too), asks for a password when one needs it and has the copies and
    both sides. In Chrome on the phone (the Home Assistant app can't print) or in a tab on the computer."""
    acts = my_acts(request)
    esc = html_mod.escape
    figs, pdfs, none = [], [], []
    for iid in [int(x) for x in ids.split(",") if x.strip().isdigit()][:200]:
        it = acts.get(iid)
        if not it:
            continue
        files = act_photo_files(it)
        f = PHOTOS / Path(it["file"]).name if it.get("file") else None
        if f and f.exists() and ((it.get("extra") or {}).get("mail") or pdf_count(f) > len(files)):
            # a long PDF has pictures of its first 30 pages only; 1.7.0: an act from mail has one small picture
            pdfs.append((it["name"], f.name))
        elif not files:
            none.append(it["name"])
        else:
            figs += [f'<figure class="pg"><img src="photos/{esc(pf.name)}" alt="{esc(it["name"])}, pagina {k}"></figure>'
                     for k, pf in enumerate(files, 1)]
    n = len(figs)
    notes = "".join(f'<p class="note">„{esc(a)}” are mai multe pagini: <a href="photos/{esc(b)}" target="_blank" rel="noopener">deschide PDF-ul întreg</a> și tipărește-l de acolo.</p>' for a, b in pdfs)
    notes += "".join(f'<p class="note">„{esc(a)}” n-are poze sau PDF de tipărit.</p>' for a in none)
    what = f"{n} {'pagină' if n == 1 else 'pagini'}" if n else "nicio pagină"
    return HTMLResponse(f"""<!doctype html><html lang="ro"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Acte de tipărit</title>
<style>
@page {{ size: A4; margin: 6mm }}
body {{ margin: 0; font: 16px/1.4 system-ui, sans-serif; background: #e9ecea; color: #17201d }}
.bar {{ position: sticky; top: 0; background: #fff; padding: 12px 14px; display: flex; flex-wrap: wrap; gap: 8px 14px;
  align-items: center; box-shadow: 0 1px 6px #0002 }}
.bar b {{ font-size: 18px }}
.bar button {{ min-height: 48px; padding: 0 22px; border: 0; border-radius: 12px; background: #0F6E61; color: #fff;
  font: 600 17px system-ui, sans-serif; cursor: pointer }}
.bar small {{ flex-basis: 100%; color: #45524d }}
.note {{ margin: 10px 14px; padding: 10px 12px; background: #fff7e0; border-radius: 10px }}
.pg {{ margin: 14px auto; max-width: 820px; background: #fff; box-shadow: 0 1px 6px #0003 }}
.pg img {{ display: block; width: 100%; height: auto }}
@media print {{
  .bar, .note {{ display: none }}
  body {{ background: #fff }}
  .pg {{ margin: 0; max-width: none; box-shadow: none; height: 284mm; display: flex; align-items: center; justify-content: center;
    break-after: page; page-break-after: always; break-inside: avoid }}
  .pg:last-of-type {{ break-after: auto; page-break-after: auto }}
  .pg img {{ width: auto; height: auto; max-width: 100%; max-height: 100%; object-fit: contain }}
}}
</style></head><body>
<div class="bar"><b>Acte de tipărit: {what}</b>{'<button type="button" onclick="print()">Tipărește</button>' if n else ''}
<small>În meniul care se deschide alegi imprimanta de lângă tine (și la alții acasă), câte copii vrei și „Față-verso”.
Dacă imprimanta are parolă, ți-o cere acolo.</small></div>
{notes}{''.join(figs)}
{'<script>addEventListener("load", () => setTimeout(() => print(), 500));</script>' if n else ''}
</body></html>""", headers={"Cache-Control": "no-store"})


def scan_doc(it, doc, info, here, mode, car_ids):
    """The first page of an act, with what the AI read on its pages; the folder it goes in, when it is another one."""
    x = {k: v for k, v in (it.get("extra") or {}).items() if k != "to"}   # what it has already (came by mail)
    x.update({k: doc.get(k) for k in ("doctype", "from", "date", "amount", "ref", "keep", "cancel_by") if doc.get(k) not in (None, "")})
    if str(doc.get("car") or "").isdigit() and int(doc["car"]) in car_ids:
        x["car"] = int(doc["car"])
    f = int(doc["folder"]) if str(doc.get("folder") or "").isdigit() and int(doc["folder"]) in info else None
    if f is not None:
        f = series_end(f, info)
        if mode == "sort" or (here is None or f not in series_of(here, info)):
            x["to"] = f
    elif mode == "sort" and str(doc.get("new_folder") or "").strip():
        x["to"] = "new:" + " ".join(str(doc["new_folder"]).split())[:36]
    kind, extra = kinds_mod.clean("act", x)
    upd = {"id": it["id"], "kind": kind, "extra": extra}
    name = " ".join(str(doc.get("name") or "").split())[:120]
    if not name and extra.get("from"):   # no name, but the AI saw who sent it: „Factură Telekom”
        name = " ".join(w for w in (kinds_mod.option_label("act", "doctype", extra.get("doctype")).split(",")[0].capitalize()
                                    if extra.get("doctype") else "Act", extra["from"]) if w)
    if name:
        upd["name"] = name
    if str(doc.get("description") or "").strip():
        upd["description"] = str(doc["description"]).strip()[:300]
    if doc.get("tags"):
        upd["tags"] = tags_str(doc["tags"])[:300]
    exp = kinds_mod._date(doc.get("expires"))
    if exp:
        upd["expires"] = exp
    db.save_item(upd, by="AI")


def scan_docs_edit(iid, fn):
    """The acts of the batches an act was read in, after it was joined to another one or split in two."""
    for sc in db.scans(time.time() - SCAN_DAYS * 86400):
        if iid in sc["docs"]:
            db.scan_set(sc["batch"], docs=fn(sc["docs"]))


@app.get("/api/scans")
def api_scans(request: Request):
    return {"scans": scans_seen(scope(viewer(request))[0])}


@app.post("/api/scans/{batch}/read")
async def api_scan_read(batch: str):
    """Read again what is still unread (the AI was busy, or not reachable)."""
    sc = db.scan(batch)
    if not sc:
        raise HTTPException(404, "Pozele astea nu mai sunt")
    if batch in _reading:   # 1.7.4: "reading" with nobody reading it (the app stopped meanwhile) is read again
        return {"ok": True}
    db.scan_set(batch, status="", err="")
    later(read_scan(batch))
    return {"ok": True}


async def scans_resume():
    """1.7.4: the batches the AI was reading when the app stopped (an update, a restart) go on by themselves, the oldest
    first; what was read stays read."""
    await asyncio.sleep(float(os.environ.get("SCAN_RESUME", "30")))
    for sc in reversed(db.scans(time.time() - 30 * 86400)):
        if sc["status"] == "reading" and sc["batch"] not in _reading:
            print("scan: going on with", sc["batch"], flush=True)
            db.scan_set(sc["batch"], status="")
            await read_scan(sc["batch"])


@app.post("/api/scans/{batch}/seen")
def api_scan_seen(batch: str):
    db.scan_set(batch, seen=1)
    changed()
    return {"ok": True}


# ---------------- 1.7.0: the acts that come by mail, added by themselves ----------------

MAIL_ROOT = "Acte din mail"      # each person's place for them: only in the app, and only theirs
MAIL_AI_DAY = 30                 # questions to the AI a day for the mails, when there is a backup AI (they go only to it)
MAIL_AI_DAY_ALONE = 8            # with one AI only: Jarvis and the photos use the same daily limit of the free Gemini
MAIL_BATCH = 12                  # mails in one question, at most (1.7.4: fewer while the AI's answers did not fit)
MAIL_GROW = 4                    # 1.7.4: answers in a row that fit, then a lot may take one mail more again
MAIL_LOTS = 3                    # questions in one go; then the other mailbox and the rest of the app get their turn
MAIL_EVERY = 15 * 60             # how often a mailbox is looked at for new mails
MAIL_SOON = 90                   # while old mails are left and the AI has room today, the next lot comes after this
MAIL_HEADERS = 3000              # mails looked at in one go (only who sent them and the subject)
MAIL_WINDOW = 5000               # old mails are searched this many numbers at a time
MAIL_BIG = 40_000_000            # a mail bigger than this is not downloaded
MAIL_FREE = 1_500_000_000        # with less free space on the disk, no new acts from mail
MAIL_TRIES = 3
MAIL_IMAGES = 4                  # first pages of scanned PDFs (no text in them) shown to the AI in one question
MAIL_LEARNED = 300               # senders remembered as „sends acts”
DOC_FOLDERS = {"factura": "Facturi", "bon": "Facturi", "contract": "Contracte", "asigurare": "Asigurări", "banca": "Bancă",
               "taxe": "Taxe", "salariu": "Salariu și pensie", "medical": "Sănătate", "oficial": "Acte oficiale",
               "garantie": "Garanții", "scrisoare": "Scrisori", "talon": "Mașini", "carte": "Mașini"}
FOLDER_NAMES = ("Facturi", "Contracte", "Asigurări", "Bancă", "Taxe", "Salariu și pensie", "Sănătate", "Mașini", "Casă",
                "Acte oficiale", "Garanții", "Scrisori")
MAIL_CONN_ERRORS = (OSError, ssl.SSLError, imaplib.IMAP4.error, EOFError)
_mail_wake = asyncio.Event()
_mail_busy: set = set()


def is_private(lid, by_id) -> bool:
    """1.7.0: inside a place only its owner sees, whoever they share their places with (their acts from mail)."""
    x, n = by_id.get(lid), 0
    while x and n < 40:
        if (x.get("extra") or {}).get("private"):
            return True
        x, n = by_id.get(x.get("parent_id")), n + 1
    return False


def trash_seen(t, pid, shared) -> bool:
    """Whether pid sees a bin entry: everyone's, theirs, of those who share with them; one from a private place
    (its space ends in „#”) only its owner."""
    s = t.get("space") or ""
    if s.endswith("#"):
        return s[:-1] == pid
    return not s or s == pid or s in shared


def same_file(sha: str, pid: str):
    """1.7.0: an act this person sees that already has this PDF (put in by hand, or come from mail), or None."""
    ids = db.mail_files(sha)
    if not ids:
        return None
    seen = {i["id"] for i in scope(pid)[1]}
    return next((i for i in ids if i in seen), None)


# ---------------- 1.7.7: the same act put in twice, found by what it holds ----------------

_prints = {"busy": False}
_prints_wake = asyncio.Event()


def act_src(it: dict, more: dict) -> str:
    """What an act is read from: its PDF, else its photos (read again when they change)."""
    if it.get("file"):
        return it["file"]
    return ",".join(n for n in [it.get("photo") or ""] + [p["file"] for p in more.get(it["id"], [])] if n)


def act_print(it: dict, more: dict) -> dict:
    src = act_src(it, more)
    if not src:
        return {}
    if it.get("file"):
        return dupes_mod.pdf_print(PHOTOS / Path(it["file"]).name)
    return dupes_mod.photos_print([PHOTOS / Path(n).name for n in src.split(",")])


def prints_update():
    """Reads what each act holds, for the acts not read yet or changed since, one after another."""
    acts = [i for i in db.items() if i.get("kind") == "act"]
    more, have = db.photos(), db.prints()
    todo = [i for i in acts if (have.get(i["id"]) or {}).get("src") != act_src(i, more)]
    _prints["busy"] = bool(todo)
    for it in todo:
        try:
            p = act_print(it, more)
        except Exception as e:   # one act that cannot be read is no reason to stop
            print("act print:", it["id"], ai_mod.one_line(e), flush=True)
            p = {}
        db.set_print(it["id"], act_src(it, more), p)
    _prints["busy"] = False
    if todo:
        db.prints_gone()


async def prints_loop():
    await asyncio.sleep(float(os.environ.get("PRINTS_START", "40")))
    while True:
        _prints_wake.clear()
        try:
            await asyncio.to_thread(prints_update)
        except Exception as e:   # never kill the loop
            print("prints error:", ai_mod.one_line(e), flush=True)
        try:
            await asyncio.wait_for(_prints_wake.wait(), 1800)
            await asyncio.sleep(3)   # several changes together
        except asyncio.TimeoutError:
            pass


def same_print(p, pid: str):
    """An act in the app only (a PDF, an act from mail) this person sees that surely holds the same: the same file,
    the same words page by page, or the same scanned pages. None when there is none."""
    if not p:
        return None
    prints = db.prints()
    for it in scope(pid)[1]:
        if it.get("kind") == "act" and (it.get("extra") or {}).get("digital") and dupes_mod.same(p, prints.get(it["id"])):
            return it["id"]
    return None


def dupes_view(pid: str) -> dict:
    """The acts this person sees that hold the same, for „Acte la fel”; while some acts are still being read, how many."""
    acts = [i for i in scope(pid)[1] if i.get("kind") == "act"]
    more, have = db.photos(), db.prints()
    fresh = {i["id"]: have[i["id"]] for i in acts if i["id"] in have and have[i["id"]].get("src") == act_src(i, more)}
    gs = dupes_mod.groups(acts, fresh, set(db.setting("dup_no", []) or []), PAGE_NAME)
    for g in gs:
        g["pages"] = {str(i): fresh[i].get("pages") or 0 for i in g["ids"]}
    return {"groups": gs, "busy": len(fresh) < len(acts), "done": len(fresh), "total": len(acts)}


@app.get("/api/acts/dupes")
async def api_dupes(request: Request):
    pid = viewer(request)
    out = await asyncio.to_thread(dupes_view, pid)
    if out["busy"] and not _prints["busy"]:
        _prints_wake.set()
    return out


@app.post("/api/acts/dupes/not")
async def api_dupes_not(request: Request):
    """„Nu sunt la fel”: these acts are not shown together again (for everyone: they are different acts)."""
    pid = viewer(request)
    d = await request.json()
    seen = {i["id"] for i in scope(pid)[1]}
    ids = sorted({int(x) for x in d.get("ids") or [] if str(x).isdigit() and int(x) in seen})
    if len(ids) < 2:
        raise HTTPException(400, "Alege cel puțin două acte")
    no = set(db.setting("dup_no", []) or [])
    no.update(dupes_mod.pair(a, b) for k, a in enumerate(ids) for b in ids[k + 1:])
    db.set_setting("dup_no", sorted(no)[-20000:])
    return await asyncio.to_thread(dupes_view, pid)


def mail_root(pid: str) -> int:
    """The person's place for the acts from their mail: their digital part (1.7.3: the one they already have, only in
    the app, so the acts go in their own folders: one with folders, theirs before one of everybody, named after them
    when each person has one, with the most folders, made by them before the „Acte din mail” the app made), else one
    made the first time: only in the app, and only theirs."""
    locs = db.locations()
    by_id = {l["id"]: l for l in locs}

    def whose(l):
        seen = set()
        while l and l["id"] not in seen:
            seen.add(l["id"])
            if l.get("profile"):
                return l["profile"]
            l = by_id.get(l.get("parent_id"))
        return ""

    parts = [l for l in locs if l["kind"] != "folder" and virtual_root(l["id"], by_id) is not None and whose(l) in (pid, "")]
    if parts:
        n = Counter(digital_part(f["id"], by_id) for f in locs if f["kind"] == "folder" and virtual_root(f["id"], by_id))
        me = next((_fold(p["name"]).split()[0] for p in db.profiles() if p["id"] == pid and _fold(p["name"]).split()), "")
        own = lambda l: not (by_id[virtual_root(l["id"], by_id)].get("extra") or {}).get("mail")   # not made by the app
        named = lambda l: len(me) > 2 and re.search(r"\b" + re.escape(me) + r"\b", _fold(l["name"])) is not None
        best = max(parts, key=lambda l: (own(l) and n[l["id"]] > 0, whose(l) == pid, named(l), n[l["id"]], own(l), -l["id"]))
        if n[best["id"]] or whose(best) == pid:
            return best["id"]
    return db.save_location({"parent_id": None, "kind": "zone", "name": MAIL_ROOT, "profile": pid,
                             "extra": {"virtual": True, "private": True, "mail": True}})


FOLDER_WORDS = {   # 1.7.1: a folder the AI would make, and the one he already has for it
    "masin": ["auto", "kfz", "pkw", "fahrzeug", "masin", "vehicul", "leasing", "tuv", "itp"],
    "asigur": ["asigur", "versicher", "huk", "allianz", "police"],
    "banc": ["banc", "bank", "konto", "cont ", "credit", "kredit", "finant", "sparkasse", "paypal"],
    "factur": ["factur", "rechnung", "software", "abonament", "abo", "cumpar", "comand", "bestell", "amazon", "steam"],
    "contract": ["contract", "vertrag", "kundig"],
    "impozit": ["impozit", "steuer", "elster", "finanzamt", "anaf", "taxe"],
    "salari": ["salari", "lohn", "gehalt", "fluturas", "adeverinta de venit"],
    "medical": ["medic", "arzt", "kranken", "spital", "reteta", "aok", "tk "],
    "garant": ["garant", "gewahr", "warranty"],
    "locuint": ["locuint", "wohnung", "miete", "chirie", "nebenkost", "strom", "gas", "utilit", "casa"],
    "scoal": ["scoal", "schule", "school", "ausbild", "universit", "curs"],
}


def near_folder(name: str, info: dict, sender: str = "", last: bool = True):
    """1.7.1: the folder of the digital part that a new name means: „Asigurări Auto” → Asigurări, „Mașini” → Mașină,
    „Software” → Facturi; 1.7.3: else the one where the acts of the same sender already are; otherwise „Altele”
    (last=False: None). None when the part has no folders yet."""
    if not info:
        return None
    want = _fold(name)
    folders = sorted(info.values(), key=lambda f: f.get("n") or 0, reverse=True)
    for f in folders if want else []:   # the same name, or one in the other („Asigurări auto” has „Asigurări”)
        fn = re.sub(r"\s*\(.*?\)|\s+\d+$", "", _fold(f["name"])).strip()
        if fn and (fn in want or (len(want) > 2 and want in fn) or fn[:5] == want[:5]):
            return series_end(f["id"], info)
    for stem, words in FOLDER_WORDS.items() if want else []:
        if any(w in want + " " for w in words):
            f = next((f for f in folders if _fold(f["name"]).startswith(stem)), None)
            if f:
                return series_end(f["id"], info)
    who = _fold(sender)
    if len(who) > 2:   # 1.7.3: where his acts from the same sender are
        for f in folders:
            if any(_fold(k) == who or (len(who) > 4 and (who in _fold(k) or _fold(k) in who)) for k, _ in f.get("from") or []):
                return series_end(f["id"], info)
    if not last:
        return None
    f = next((f for f in folders if _fold(f["name"]).startswith("altele")), None)
    return series_end(f["id"], info) if f else None


def digital_dest(root: int, info: dict, to, x: dict, binders=()) -> int:
    """1.7.3: the folder of a person's digital part for an act from their mail. The folder the AI chose; otherwise, when
    the part has its folders, one of them, as for the PDFs put there by hand (1.7.1): the one the new name means, where
    the acts of the same sender are, the one for its kind, „Altele”. A folder is made only when none fits and there is
    no „Altele” (a part that is only beginning)."""
    if isinstance(to, int) and to in info:
        return to
    name = to[4:] if isinstance(to, str) and to.startswith("new:") else ""
    kind = DOC_FOLDERS.get(x.get("doctype") or "", "Altele")
    if info:
        f = ((near_folder(name, info, last=False) if name else None) or near_folder("", info, x.get("from"), last=False)
             or near_folder(kind, info, last=False) or near_folder("", info))
        if f:
            return f
    return mail_folder(root, name or kind, binders)


def mail_folder(root: int, name: str, binders=()) -> int:
    """A folder of the digital part, by its name (capitals and diacritics do not matter), made when it is missing.
    A name like one of his paper binders gets the binder's spelling."""
    name = " ".join(str(name or "").split())[:36] or "Altele"
    name = name[:1].upper() + name[1:]   # „contracte casă” → „Contracte casă”
    want = _fold(name)
    name = next((b for b in binders if _fold(b) == want), name)
    by_id = {l["id"]: l for l in db.locations()}
    for l in by_id.values():
        if l["kind"] == "folder" and is_under(l["id"], root, by_id) and _fold(l["name"]) == want:
            return l["id"]
    return db.save_location({"parent_id": root, "kind": "folder", "name": name})


def binder_names(info, by_id) -> list:
    """The names of his paper binders (the folders that are not only in the app), without „2”, „3” of a series."""
    out = []
    for f in info.values():
        if virtual_root(f["id"], by_id) is None:
            n = re.sub(r"\s+\d+$", "", f["name"]).strip()
            if n and n not in out:
                out.append(n)
    return sorted(out, key=str.lower)[:40]


def mail_lot() -> int:
    """1.7.4: how many mails go in one question now."""
    d = db.setting("mail_lot", {}) or {}
    return max(1, min(MAIL_BATCH, int(d.get("n") or MAIL_BATCH)))


def mail_lot_fit(sent: int, fit: bool):
    """1.7.4: Google stops an answer at the most words the model may write (its thinking counts too), so a lot whose
    answer did not fit is halved; after MAIL_GROW full lots whose answers fit, it takes one mail more."""
    n = mail_lot()
    if not fit:
        d = {"n": max(1, min(n, sent) // 2), "ok": 0}
    elif sent >= n and n < MAIL_BATCH:
        k = ((db.setting("mail_lot", {}) or {}).get("ok") or 0) + 1
        d = {"n": n + 1, "ok": 0} if k >= MAIL_GROW else {"n": n, "ok": k}
    else:
        return
    db.set_setting("mail_lot", d)


def mail_day_cap() -> int:
    return MAIL_AI_DAY if ai.has_spare else MAIL_AI_DAY_ALONE


def mail_budget() -> int:
    """How many more questions the mails may ask the AI today."""
    d = db.setting("mail_ai", {}) or {}
    if time.time() < (d.get("stop_until") or 0):
        return 0
    used = d.get("n", 0) if d.get("d") == dt.date.today().isoformat() else 0
    return max(0, mail_day_cap() - used)


def mail_spent(n=1):
    d = db.setting("mail_ai", {}) or {}
    today = dt.date.today().isoformat()
    if d.get("d") != today:
        d["d"], d["n"] = today, 0
    d["n"] = d.get("n", 0) + n
    db.set_setting("mail_ai", d)


def mail_quota(detail: str):
    """The AI said its limit is reached. A limit per minute passes in an hour; a daily one, or the second time in a
    day, waits until tomorrow morning."""
    d = db.setting("mail_ai", {}) or {}
    today = dt.date.today().isoformat()
    hits = d.get("hits", 0) + 1 if d.get("hits_d") == today else 1
    d.update(hits=hits, hits_d=today)
    d["stop_until"] = next_morning() if hits >= 2 or re.search(r"(?i)per.?day|daily", detail) else time.time() + 3600
    db.set_setting("mail_ai", d)


def next_morning() -> float:
    """09:30 here: the free Gemini counts its daily requests anew at midnight in California, 09:00 in Germany."""
    now = dt.datetime.now()
    t = now.replace(hour=9, minute=30, second=0, microsecond=0)
    return (t if t > now else t + dt.timedelta(days=1)).timestamp()


def mail_progress(st) -> int:
    """How far the first reading of the old mails got, in %."""
    fs = list((st.get("folders") or {}).values())
    if not fs:
        return 0
    if all(f.get("done") for f in fs):
        return 100
    top = sum(max(0, f.get("top") or 0) for f in fs)
    got = sum(max(0, (f.get("top") or 0) - (f.get("lo") or 0) + 1) if not f.get("done") else max(0, f.get("top") or 0) for f in fs)
    return max(0, min(99, round(100 * got / top))) if top else 0


def mail_public(a: dict) -> dict:
    """A mailbox as a page sees it: never its password."""
    st = a.get("state") or {}
    c = db.mail_counts(a["id"])
    wait = st.get("wait", "")
    if wait == "ai" and mail_budget() > 0:
        wait = ""
    return {"id": a["id"], "address": a["address"], "host": a["host"], "port": a["port"],
            "user": a["user"] if a["user"] != a["address"] else "", "since": a.get("since") or "", "enabled": bool(a["enabled"]),
            "provider": mail_mod.provider(a["address"]), "last": st.get("last"), "next": st.get("next"),
            "error": st.get("error", ""), "auth": bool(st.get("auth")), "wait": wait, "busy": a["id"] in _mail_busy,
            "seen": st.get("seen", 0), "acts": c.get("act", 0), "none": c.get("none", 0), "todo": c.get("cand", 0),
            "err": c.get("err", 0), "made": st.get("made", 0), "progress": mail_progress(st),
            "done": bool(st.get("folders")) and all(f.get("done") for f in st["folders"].values())}


def mail_head(m: dict) -> list:
    when = dt.datetime.fromtimestamp(m["date"]).strftime("%d.%m.%Y, %H:%M") if m.get("date") else ""
    who_ = f"{m['from_name']} <{m['from']}>" if m.get("from_name") and m.get("from") else (m.get("from") or m.get("from_name") or "")
    return [("De la:", who_), ("Data:", when), ("Subiect:", m.get("subject") or "(fără subiect)")]


# ---- reading a mailbox (these run in a thread: imaplib waits for the server) ----

def mail_headers_scan(conn, a, folder, uidv, uids, gmail, st) -> int:
    """Looks at these mails by their headers; those that may be acts are remembered, to be read. Returns how many."""
    learned = set(st.get("learned") or [])
    for i in range(0, len(uids), 250):
        rows = []
        for h in mail_mod.headers(conn, uids[i:i + 250], gmail):
            verdict, why = mail_mod.rule(h, learned)
            st["seen"] = st.get("seen", 0) + 1
            if verdict == "cand":
                rows.append({"mkey": mail_mod.key_of(h, folder, uidv), "folder": folder, "uidv": uidv, "uid": h["uid"],
                             "date": h["date"], "sender": h["from"][:200], "subject": h["subject"][:300], "size": h["size"], "why": why})
        if rows:
            db.mail_add(a["id"], rows)
    return len(uids)


def mail_list(conn, a, st, gmail):
    """What may be an act: the new mails since the last look (the oldest of them first), then the old ones, the newest
    first, MAIL_HEADERS at a time, until all were looked at. Only their headers are read."""
    fst = st.setdefault("folders", {})
    names = mail_mod.folders(conn, gmail)
    for gone in [f for f in fst if f not in names]:
        fst.pop(gone)
    budget = MAIL_HEADERS
    for f in names:
        try:
            uidv, uidnext = mail_mod.examine(conn, f)
        except mail_mod.MailError as e:
            if e.gone:
                continue
            raise
        s = fst.get(f)
        if not s or s.get("v") != uidv:   # first look, or the server numbered its mails anew: all of them again
            top = uidnext - 1 if uidnext else max(mail_mod.search(conn, gmail, "", 1) or [0])
            s = fst[f] = {"v": uidv, "top": top, "hi": top, "lo": top + 1, "done": top <= 0}
        new = mail_mod.search(conn, gmail, a.get("since") or "", s["hi"] + 1)
        if new:
            take = new[:max(budget, 300)]
            budget -= mail_headers_scan(conn, a, f, uidv, take, gmail, st)
            s["hi"] = take[-1]
        while not s["done"] and budget > 0:
            hi = s["lo"] - 1
            if hi < 1:
                s["done"] = True
                break
            lo = max(1, hi - MAIL_WINDOW + 1)
            old = mail_mod.search(conn, gmail, a.get("since") or "", lo, hi)
            take = old[::-1][:budget]
            if take:
                budget -= mail_headers_scan(conn, a, f, uidv, take, gmail, st)
            s["lo"] = take[-1] if len(take) < len(old) else lo
            if s["lo"] <= 1:
                s["done"] = True


def mail_fetch(conn, row, cur):
    """A whole mail (bytes), "moved" when it is not where it was, None when it is gone."""
    if cur.get("folder") != row["folder"]:
        try:
            cur["uidv"] = mail_mod.examine(conn, row["folder"])[0]
        except mail_mod.MailError as e:
            if e.gone:
                return "moved"
            raise
        cur["folder"] = row["folder"]
    if cur["uidv"] != row["uidv"]:
        return "moved"
    return mail_mod.fetch_raw(conn, row["uid"])


# ---------------- 1.7.6: the mail an act came from, opened again; an act translated when asked ----------------

_mail_raw: dict = {}   # item id → (when, the mail's bytes): its files open without asking the mailbox again


def sees_item(iid: int, pid: str) -> bool:
    """1.7.6: the person sees this thing in the app (scope: their places, the shared ones; an act from mail only its
    owner, or those the owner lets see them)."""
    return any(i["id"] == iid for i in scope(pid)[1])


def mail_act_of(iid: int, request: Request) -> dict:
    it = db.item(iid)
    if not it or not is_mail_act(it):
        raise HTTPException(404, "Actul acesta n-a venit din mail.")
    if not sees_item(iid, viewer(request)):
        raise HTTPException(403, "Mailul îl vede doar cel căruia i-a venit.")
    return it


async def mail_raw_of(it) -> tuple:
    """(the mailbox, the whole mail) of an act from mail, read again from the mailbox (read-only: it stays as it was)."""
    m = it["extra"]["mail"]
    a = db.mail_account(m.get("acc")) if m.get("acc") is not None else None
    if not a:
        raise HTTPException(404, "Adresa de mail de la care a venit nu mai e în aplicație. Actul rămâne.")
    got = _mail_raw.get(it["id"])
    if got and time.time() - got[0] < 600:
        return a, got[1]
    row = db.mail_row_for(a["id"], it["id"], m.get("subj") or "")
    if not row:
        raise HTTPException(404, "Nu mai știu din ce mail a venit actul acesta.")

    def work():
        conn = mail_mod.connect(a["host"], a["port"], a["user"], a["secret"])
        try:
            gmail = mail_mod.is_gmail(conn)
            raw, here = None, False
            try:
                uidv = mail_mod.examine(conn, row["folder"])[0]
                here = True
            except mail_mod.MailError as e:
                if not e.gone:
                    raise
                uidv = None   # that folder is not there any more: look in the others
            if here and uidv == row["uidv"] and row["uid"]:
                raw = mail_mod.fetch_raw(conn, row["uid"])
            if raw is not None and row["mkey"].startswith("m"):   # the number may now be another mail's: check it is this one
                h = email_mid(raw)
                if h and "m" + hashlib.sha1(h.encode("utf-8", "replace")).hexdigest()[:24] != row["mkey"]:
                    raw = None
            if raw is None:   # moved, or the folder numbered anew: here, then in the other folders the app reads
                look = ([row["folder"]] if here else []) + [f for f in mail_mod.folders(conn, gmail) if f != row["folder"]]
                for k, f in enumerate(look[:25]):
                    fuidv = uidv
                    if k or not here:
                        try:
                            fuidv = mail_mod.examine(conn, f)[0]
                        except mail_mod.MailError:
                            continue
                    uids = mail_mod.find_msgid(conn, m["mid"]) if m.get("mid") else mail_near(conn, row, f, fuidv, gmail)
                    raw = mail_mod.fetch_raw(conn, uids[-1]) if uids else None
                    if raw is not None:
                        break
            return raw
        finally:
            mail_mod.close(conn)

    try:
        raw = await asyncio.to_thread(work)
    except mail_mod.MailError as e:
        print("mail open:", a["id"], ai_mod.one_line(e), flush=True)
        raise HTTPException(502, e.human)
    except (OSError, imaplib.IMAP4.error) as e:
        print("mail open:", a["id"], ai_mod.one_line(e), flush=True)
        raise HTTPException(502, "Nu ajung acum la serverul de mail. Mai încearcă o dată.")
    if raw is None:
        raise HTTPException(404, "Mailul nu mai e unde era în căsuța de mail (mutat sau șters). Actul rămâne în aplicație.")
    for k in [k for k, v in _mail_raw.items() if time.time() - v[0] > 600] + list(_mail_raw)[:-3]:
        _mail_raw.pop(k, None)
    _mail_raw[it["id"]] = (time.time(), raw)
    return a, raw


def mail_near(conn, row, folder: str, uidv, gmail: bool) -> list:
    """1.7.6: an act brought before 1.7.6 does not keep its mail's Message-ID: the mails of those days in the open folder,
    and of them the one whose key is the one the app wrote down for it."""
    if row["mkey"][:1] not in ("m", "g") or not row["date"]:
        return []
    d = dt.datetime.fromtimestamp(row["date"]).date()
    day = lambda x: f"{x.day:02d}-{mail_mod.MONTHS[x.month - 1]}-{x.year}"
    uids = mail_mod._search(conn, ["SINCE", day(d - dt.timedelta(days=2)), "BEFORE", day(d + dt.timedelta(days=3))])[-200:]
    for k in range(0, len(uids), 50):
        for h in mail_mod.headers(conn, uids[k:k + 50], gmail):
            if mail_mod.key_of(h, folder, uidv or 0) == row["mkey"]:
                return [h["uid"]]
    return []


def email_mid(raw: bytes) -> str:
    try:
        return mail_mod._msgid(mail_mod._hdr(email.message_from_bytes(raw, policy=email.policy.default), "message-id"))
    except Exception:
        return ""


@app.get("/api/items/{iid}/mail")
async def api_item_mail(iid: int, request: Request):
    """The mail an act came from, to look at: from, to, when, the subject, its text and its files (and the Gmail link)."""
    it = mail_act_of(iid, request)
    a, raw = await mail_raw_of(it)
    out = await asyncio.to_thread(mail_mod.read_mail, raw)
    out.pop("msgid", None)
    out["address"] = a["address"]
    out["gmail"] = (it["extra"]["mail"] or {}).get("link") or ""
    return out


@app.get("/api/items/{iid}/mail/file/{n}")
async def api_item_mail_file(iid: int, n: int, request: Request):
    """One file of that mail, opened in the browser (a PDF, a picture) or saved."""
    it = mail_act_of(iid, request)
    _, raw = await mail_raw_of(it)
    f = await asyncio.to_thread(mail_mod.mail_file, raw, n)
    if not f:
        raise HTTPException(404, "Fișierul nu mai e în mail.")
    name, ctype, data = f
    safe = ctype if ctype in ("application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif", "text/plain") else "application/octet-stream"
    how = "inline" if safe != "application/octet-stream" else "attachment"
    return Response(data, media_type=safe, headers={"Content-Disposition": f"{how}; filename*=UTF-8''{urllib_quote(name)}",
                                                    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=600"})


TR_DIR = DATA / "traduceri"
TR_CHARS = int(os.environ.get("TR_CHARS") or 6000)   # the text of the pages translated in one question
TR_IMAGES = 3                                          # a scanned paper: pages in one question
TR_ROUNDS = 2                                          # questions for one press of the button


def act_source(it) -> dict:
    """What can be translated of an act: the text of its PDF page by page, or the pictures of its pages (a scanned PDF,
    a paper photographed)."""
    f = PHOTOS / Path(it["file"]).name if it.get("file") else None
    if f and f.exists() and f.suffix.lower() == ".pdf":
        try:
            out = subprocess.run(["pdftotext", "-layout", str(f), "-"], capture_output=True, timeout=60).stdout.decode("utf-8", "replace")
        except Exception:
            out = ""
        pages = [mail_mod.clean_text(p, 20000) for p in out.split("\f")]
        while pages and not pages[-1]:
            pages.pop()
        if pages and sum(len(p) for p in pages) >= 60 * len(pages):
            return {"sig": f"pdf:{f.name}:{f.stat().st_size}", "kind": "text", "pages": pages}
        try:
            n = int(re.search(r"Pages:\s+(\d+)", subprocess.run(["pdfinfo", str(f)], capture_output=True, timeout=30)
                                .stdout.decode("utf-8", "replace")).group(1))
        except Exception:
            n = max(1, len(pages))
        return {"sig": f"pdfimg:{f.name}:{f.stat().st_size}", "kind": "pdf", "file": f, "n": n}
    files = [PHOTOS / Path(x).name for x in [it.get("photo")] + [p["file"] for p in db.photos().get(it["id"], [])] if x]
    files = [x for x in files if x.exists()]
    return {"sig": "img:" + ",".join(x.name for x in files), "kind": "img", "files": files, "n": len(files)}


def pdf_page_images(f: Path, first: int, last: int) -> list:
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["pdftoppm", "-r", "150", "-jpeg", "-f", str(first), "-l", str(last), str(f), f"{d}/p"],
                       capture_output=True, timeout=120)
        return [ai_jpeg(Path(x).read_bytes(), 1600) for x in sorted(Path(d).glob("p*.jpg"))]


def tr_load(iid: int, sig: str) -> dict:
    f = TR_DIR / f"{iid}.json"
    try:
        st = json.loads(f.read_text())
        if st.get("sig") == sig:
            return st
    except (OSError, ValueError):
        pass
    return {"sig": sig, "parts": [], "next": 0, "off": 0, "ro": False, "lang": ""}


def tr_cut(page: str, a: int, b: int) -> int:
    """Where a piece of a long page ends: at the end of a line (or a word) before b, not before the middle."""
    for sep in ("\n", " "):
        k = page.rfind(sep, a + (b - a) // 2, b)
        if k > a:
            return k + 1
    return b


@app.post("/api/items/{iid}/translate")
async def api_item_translate(iid: int, request: Request, more: int = 0):
    """1.7.6: an act in another language, translated into Romanian when the person asks for it. The original stays as it
    is; the translation is kept apart (not on the act), so it opens at once the next time. A long one goes a few pages
    at a time (more=1: the next ones)."""
    it = db.item(iid)
    if not it or it.get("kind") != "act":
        raise HTTPException(404, "Nu e un act.")
    if not sees_item(iid, viewer(request)):
        raise HTTPException(403, "Actul acesta îl vede doar cel căruia i-a venit." if is_mail_act(it) else "Actul acesta nu e într-un loc al tău.")
    if (it.get("extra") or {}).get("no_ai"):
        raise HTTPException(400, "Actul acesta e „Fără AI”: nu pleacă din Home Assistant, deci nu-l pot traduce.")
    src = await asyncio.to_thread(act_source, it)
    total = len(src["pages"]) if src["kind"] == "text" else src["n"]
    if not total:
        raise HTTPException(404, "Actul n-are PDF sau poze de tradus.")
    st = tr_load(iid, src["sig"])
    if (st["parts"] or st["ro"]) and not (more and st["next"] < total and not st["ro"]):
        return {**tr_out(st, total), "cached": True}
    if not ai.available:
        raise HTTPException(503, "AI-ul nu e pus la punct: verifică setările aplicației (ai_backend).")
    chars, imgs, answered, halved = TR_CHARS, TR_IMAGES, 0, 0
    while st["next"] < total and not st["ro"] and answered < TR_ROUNDS:
        a, off, piece = st["next"], st.get("off") or 0, None
        if src["kind"] == "text":
            page = src["pages"][a]
            if off or len(page) > chars:   # one page alone too long for one answer: in pieces, line by line
                end = len(page) if len(page) - off <= chars else tr_cut(page, off, off + chars)
                b, piece = (a + 1 if end >= len(page) else a), (0 if end >= len(page) else end)
                text = (f"[Pagina {a + 1}]\n" if not off else f"[Pagina {a + 1}, continuare]\n") + page[off:end]
                what = f"pagina {a + 1}" + (", începutul ei" if not off and piece else ", continuarea ei" if off else "")
            else:
                b, size = a, 0
                while b < total and (b == a or size + len(src["pages"][b]) <= chars):
                    size += len(src["pages"][b])
                    b += 1
                text = "\n\n".join(f"[Pagina {k + 1}]\n{src['pages'][k]}" for k in range(a, b))
                what = f"paginile {a + 1}–{b}" if b - a > 1 else f"pagina {a + 1}"
            prompt, images = ai_mod.TRANSLATE.format(what=what, body="Textul actului:\n<<<\n" + text + "\n>>>"), []
        else:
            b = min(total, a + imgs)
            images = await asyncio.to_thread(pdf_page_images, src["file"], a + 1, b) if src["kind"] == "pdf" \
                else [await asyncio.to_thread(ai_jpeg, x.read_bytes(), 1600) for x in src["files"][a:b]]
            prompt = ai_mod.TRANSLATE.format(what=(f"paginile {a + 1}–{b}" if b - a > 1 else f"pagina {a + 1}") + ", din pozele lor",
                                             body="Pozele paginilor sunt atașate, în ordine.")
        try:
            ans = await ai.ask(prompt, images)
        except ai_mod.AIError as e:
            if getattr(e, "cut", False) and halved < 3 and (b - a > 1 or (src["kind"] == "text" and chars > 1500)):   # did not fit: less at a time
                chars, imgs, halved = max(1500, chars // 2), max(1, imgs // 2), halved + 1
                continue
            print("translate:", iid, ai_mod.one_line(e), flush=True)
            if st["parts"]:
                break
            busy = isinstance(e, ai_mod.AIBusy)
            raise HTTPException(503 if busy else 502, e.human, headers={"Retry-After": "60"} if busy else None)
        except httpx.HTTPError as e:
            print("translate:", iid, repr(e), flush=True)
            if st["parts"]:
                break
            raise HTTPException(502, "AI-ul n-a putut răspunde acum. Mai încearcă o dată.")
        ans = ans if isinstance(ans, dict) else {}
        if ans.get("ro") is True and a == 0 and not off:
            st["ro"] = True
            break
        t = str(ans.get("text") or "").strip()
        if not t:
            if st["parts"]:
                break
            raise HTTPException(502, "AI-ul n-a dat traducerea. Mai încearcă o dată.")
        st["parts"].append({"pages": f"{a + 1}–{b}" if b - a > 1 else str(a + 1), "text": t[:60000]})
        st["lang"] = str(ans.get("lang") or st["lang"] or "")[:40]
        st["next"], st["off"] = b, piece or 0
        answered += 1
    TR_DIR.mkdir(parents=True, exist_ok=True)
    (TR_DIR / f"{iid}.json").write_text(json.dumps(st, ensure_ascii=False))
    return {**tr_out(st, total), "cached": False}


def tr_out(st: dict, total: int) -> dict:
    return {"ro": st["ro"], "lang": st["lang"], "parts": st["parts"], "pages": total, "left": 0 if st["ro"] else max(0, total - st["next"])}


def mail_prepare(raw: bytes) -> dict:
    """A mail ready for the AI: its text, and for each PDF its first pages as text (a scanned one: a picture)."""
    m = mail_mod.parse(raw)
    for att in m["atts"]:
        att["sha"] = hashlib.sha256(att["data"]).hexdigest()
        if att["kind"] == "pdf":
            att["text"], att["pages"], att["locked"] = mail_mod.pdf_info(att["data"])
            if len(att["text"]) < 60 and not att["locked"]:
                att["preview"] = mail_mod.pdf_preview(att["data"])
    return m


def mail_block(k: int, m: dict, images: list) -> str:
    """One mail, as the AI reads it."""
    when = dt.datetime.fromtimestamp(m["date"]).date().isoformat() if m.get("date") else ""
    lines = [f"--- Mailul {k} ---", f"De la: {m['from_name']} <{m['from']}>".replace(" <>", ""), f"Data: {when}",
             f"Subiect: {m['subject'] or '(fără subiect)'}"]
    if m["atts"]:
        lines.append("Atașamente:")
        for i, att in enumerate(m["atts"], 1):
            if att["kind"] == "image":
                lines.append(f"[{i}] {att['name']} (o poză)")
                continue
            what = "PDF cu parolă" if att.get("locked") else f"PDF, {att.get('pages') or '?'} pagini"
            text = short_text(att.get("text") or "", 900)
            if not text and att.get("preview") and len(images) < MAIL_IMAGES:
                images.append(ai_jpeg(att["preview"], 1024))
                lines.append(f"[{i}] {att['name']} ({what}, fără text: prima lui pagină e poza {len(images)})")
            else:
                lines.append(f"[{i}] {att['name']} ({what})" + (f": „{text}”" if text else ""))
    if m["others"]:
        lines.append("Alte fișiere: " + ", ".join(m["others"]))
    lines.append("Text:")
    lines.append(short_text(m["text"], 1500) if m["text"] else "(fără text)")
    return "\n".join(lines)


def mail_prompt(a: dict, mails: list) -> tuple:
    pid = a["profile"]
    root = mail_root(pid)
    locs, items, by_id = scope(pid)
    all_info = folders_info(locs, items, by_id)
    info = info_near(all_info, root, by_id)
    binders = binder_names(all_info, by_id)
    cars = [l for l in locs if l["kind"] == "car"]
    doctypes = "/".join(o[0] for o in next(f for f in kinds_mod.KINDS["act"]["fields"] if f["k"] == "doctype")["options"])
    if info:   # 1.7.3: as for the PDFs put there by hand (1.7.1): one of the folders the part has, never a new one
        folders = ("Dosarele părții digitale (doar în aplicație) și ce e în ele:\n" + folder_lines(info) + "\n"
                   "Alege OBLIGATORIU unul dintre ele: \"folder\" = id-ul lui, după cine a trimis actul și ce fel de act e, ca "
                   "actele care sunt deja acolo, sau după numele dosarului, chiar dacă e gol. Nu inventa dosare: dacă nu se "
                   "potrivește niciunul, alege dosarul „Altele”, dacă există. \"new_folder\": \"\".\n")
    else:
        folders = ("\"folder\": null; \"new_folder\" = numele dosarului în care ar merge: un nume scurt și general, după "
                   "felul actului, nu după firmă: " + ", ".join(FOLDER_NAMES)
                   + (f". Omul are bibliorafturi de hârtie cu numele: {', '.join(binders)}; când unul se potrivește, folosește "
                      "exact numele lui" if binders else "") + ".\n")
    images = []
    blocks = [mail_block(k, m, images) for k, (_, m) in enumerate(mails, 1)]
    pics = (f"Pozele ({len(images)}) sunt primele pagini ale unor PDF-uri scanate, fără text; la fiecare scrie care e.\n"
            if images else "")
    return ai_mod.MAIL.format(n=len(mails), pics=pics, doctypes=doctypes, car=car_lines(cars), folders=folders,
                              mails="\n\n".join(blocks)), images


def mail_act(a: dict, row: dict, m: dict, att, doc: dict, gmail: bool):
    """One act from a mail: the PDF sent (or the picture of the paper), else the mail's text made into a small PDF. It
    goes in the folder the AI chose, in the person's digital part (made when missing), marked „De verificat”.
    Returns (the act, whether it is new): a PDF already in the app is not added again, its act is returned."""
    if att is not None:
        dup = same_file(att["sha"], a["profile"])
        if dup:
            return dup, False
    file, prev = "", None
    if att is not None and att["kind"] == "pdf":
        file = uuid.uuid4().hex + ".pdf"
        (PHOTOS / file).write_bytes(att["data"])
        prev = att.get("preview") or mail_mod.pdf_preview(att["data"])
    elif att is not None:
        prev = att["data"]
    else:
        pdf, prev = mail_mod.mail_pdf(mail_head(m), m["text"])
        file = uuid.uuid4().hex + ".pdf"
        (PHOTOS / file).write_bytes(pdf)
    # 1.7.7: the same act already in the app in another file (the same words page by page, the same scanned pages,
    # the same mail come again): it is not added a second time
    pr = dupes_mod.pdf_print(PHOTOS / file) if file else None
    dup = same_print(pr, a["profile"])
    if dup:
        (PHOTOS / file).unlink(missing_ok=True)
        if att is not None:
            db.add_mail_file(att["sha"], dup)
        return dup, False
    if prev is None:   # a PDF locked with a password, or damaged: a picture of the mail shows what it is
        prev = mail_mod.mail_pdf(mail_head(m), m["text"])[1]
    try:
        big, small = save_photo(prev, 2000 if att is not None and att["kind"] == "image" else 1200)
    except Exception as e:   # a picture that cannot be opened: the mail's text instead
        print("mail act picture:", ai_mod.one_line(e), flush=True)
        big, small = save_photo(mail_mod.mail_pdf(mail_head(m), m["text"])[1], 1200)
    pid = a["profile"]
    root = mail_root(pid)
    when = dt.datetime.fromtimestamp(m.get("date") or row.get("date") or time.time()).date().isoformat()
    extra = {"digital": True, "review": True,
             "mail": {"acc": a["id"], "who": pid, "addr": a["address"], "from": m["from_name"] or m["from"], "subj": m["subject"], "date": when,
                      "link": mail_mod.gmail_link(a["address"], m["msgid"]) if gmail else "",
                      "mid": m["msgid"] or "",   # 1.7.6: to find the mail again when it was moved
                      "file": att["name"] if att is not None else ""}}
    iid = db.save_item(clean_item({"name": PAGE_NAME, "kind": "act", "qty": 1, "location_id": root, "tags": "", "description": "",
                                   "extra": extra, "file": file}), by="Mail")
    db.add_photo(iid, big, small)
    if att is not None:
        db.add_mail_file(att["sha"], iid)
    if pr:
        db.set_print(iid, file, pr)
    locs, items, by_id = scope(pid)
    all_info = folders_info(locs, items, by_id)
    info = info_near(all_info, root, by_id)
    scan_doc(db.item(iid), doc if isinstance(doc, dict) else {}, info, None, "sort", {l["id"] for l in locs if l["kind"] == "car"})
    it = db.item(iid)
    x = dict(it.get("extra") or {})
    to = x.pop("to", None)
    dest = digital_dest(root, info, to, x, binder_names(all_info, by_id))   # 1.7.3: in the folders the part has
    upd = {"id": iid, "location_id": dest, "extra": x}
    if it["name"] == PAGE_NAME:   # the AI gave no name: the mail's subject
        upd["name"] = short_text(m["subject"], 100) or "Act din mail"
    db.save_item(upd, by="Mail")
    return iid, True


def mail_apply(a: dict, mails: list, res, gmail: bool, st: dict) -> int:
    """The AI's answer: the acts made, the other mails marked as not acts. Returns how many acts were made."""
    rows = (res.get("mails") if isinstance(res, dict) else res) or []
    answers = {}
    for r in rows if isinstance(rows, list) else []:
        if isinstance(r, dict) and str(r.get("m") or "").isdigit():
            answers[int(r["m"])] = r
    made = 0
    for k, (row, m) in enumerate(mails, 1):
        ans = answers.get(k)
        if ans is None:   # left out by the AI: asked again next time
            t = row["tries"] + 1
            db.mail_set(a["id"], row["mkey"], tries=t, status="err" if t >= MAIL_TRIES else "cand", why="AI-ul nu l-a citit")
            continue
        if ans.get("act") is not True and str(ans.get("act")).lower() != "true":
            db.mail_set(a["id"], row["mkey"], status="none", why="nu e act")
            continue
        docs = [d for d in ans.get("docs") or [] if isinstance(d, dict)][:6]
        if not docs:   # an act, but which file was not said: the first PDF, else the text of the mail
            docs = [{"file": next((i for i, t in enumerate(m["atts"], 1) if t["kind"] == "pdf"), 0)}]
        acts, used, new = [], set(), 0
        for d in docs:
            fi = int(d["file"]) if str(d.get("file") or "").isdigit() else 0
            att = m["atts"][fi - 1] if 1 <= fi <= len(m["atts"]) else None
            if (att["sha"] if att else "text") in used:
                continue
            used.add(att["sha"] if att else "text")
            try:
                iid, fresh = mail_act(a, row, m, att, d, gmail)
            except Exception as e:   # one act that cannot be made is no reason to lose the others
                print("mail act error:", a["id"], ai_mod.one_line(e), flush=True)
                continue
            if iid and iid not in acts:
                acts.append(iid)
                new += fresh
        if not acts:
            t = row["tries"] + 1
            db.mail_set(a["id"], row["mkey"], tries=t, status="err" if t >= MAIL_TRIES else "cand", why="actul n-a putut fi făcut")
            continue
        db.mail_set(a["id"], row["mkey"], status="act", acts=acts, why="")
        made += new   # an act already in the app (the same PDF again) is not counted twice
        dom = mail_mod.base_domain(mail_mod.domain(m["from"]))
        learned = st.setdefault("learned", [])
        if dom and mail_mod.domain(m["from"]) not in mail_mod.PERSONAL and dom not in learned:
            learned.append(dom)
            del learned[:-MAIL_LEARNED]
    st["made"] = st.get("made", 0) + made
    return made


async def mail_read(conn, a: dict, st: dict, gmail: bool) -> int:
    """The mails that may be acts, read by the AI a lot at a time, as many lots as today's share allows."""
    await ai._targets()   # whether there is a backup AI decides how much the mails may use
    made, cur = 0, {}
    for _ in range(MAIL_LOTS):
        if mail_budget() <= 0:
            st["wait"] = "ai"
            break
        todo = db.mail_todo(a["id"], mail_lot(), MAIL_TRIES)
        if not todo:
            break
        mails = []
        for r in todo:
            if (r.get("size") or 0) > MAIL_BIG:
                db.mail_set(a["id"], r["mkey"], status="none", why="mail prea mare (peste 40 MB)")
                continue
            raw = await asyncio.to_thread(mail_fetch, conn, r, cur)
            if raw == "moved":   # it is read again from where it is now, at the next look
                db.mail_delete(a["id"], r["mkey"])
                continue
            if not raw:
                db.mail_set(a["id"], r["mkey"], status="none", why="nu mai e în căsuță")
                continue
            try:
                mails.append((r, await asyncio.to_thread(mail_prepare, raw)))
            except Exception as e:
                print("mail parse error:", a["id"], r["mkey"], ai_mod.one_line(e), flush=True)
                db.mail_set(a["id"], r["mkey"], status="err", why="mailul n-a putut fi citit", tries=MAIL_TRIES)
        if not mails:
            continue
        prompt, images = await asyncio.to_thread(mail_prompt, a, mails)
        try:
            res = await ai.ask(prompt, images, spare=True)
        except ai_mod.AIBusy as e:
            mail_spent()
            print("mail AI busy:", a["id"], ai_mod.one_line(e), flush=True)
            if "limita de cereri" in e.human or re.search(r"(?i)per.?day|daily", str(e)):   # the AI's own limit
                mail_quota(str(e))
                st["wait"] = "ai"
            else:   # overloaded for now
                st["wait"] = "busy"
                st["next"] = time.time() + 20 * 60
            break
        except (ai_mod.AIError, httpx.HTTPError) as e:
            mail_spent()
            cut = getattr(e, "cut", False)
            print("mail AI error:", a["id"], f"{len(mails)} mails", ai_mod.one_line(e), flush=True)
            if cut and len(mails) > 1:   # 1.7.4: the answer did not fit: the same mails again, fewer at a time, no try lost
                mail_lot_fit(len(mails), False)
                continue
            for r, _ in mails:
                t = r["tries"] + 1
                db.mail_set(a["id"], r["mkey"], tries=t, status="err" if t >= MAIL_TRIES else "cand",
                            why="mailul e prea lung pentru AI" if cut else (getattr(e, "human", "") or "AI-ul n-a putut răspunde"))
            continue
        mail_spent()
        mail_lot_fit(len(mails), True)
        n = await asyncio.to_thread(mail_apply, a, mails, res, gmail, st)
        if n:
            made += n
            changed()
    return made


async def mail_sync(aid: int):
    """One look at a mailbox: what is new, a part of the old mails, and the AI reads those that may be acts."""
    a = db.mail_account(aid)
    if not a or aid in _mail_busy:
        return
    _mail_busy.add(aid)
    st = dict(a.get("state") or {})
    st.pop("wait", None)
    conn = None
    try:
        if shutil.disk_usage(DATA).free < MAIL_FREE:
            st.update(wait="disk", next=time.time() + 3600)
            return
        try:
            conn = await asyncio.to_thread(mail_mod.connect, a["host"], a["port"], a["user"], a["secret"])
            gmail = mail_mod.is_gmail(conn)
            st["gmail"] = gmail
            await asyncio.to_thread(mail_list, conn, a, st, gmail)
            await mail_read(conn, a, st, gmail)
            st.pop("error", None)
            st.pop("auth", None)
        except mail_mod.MailError as e:
            print("mail:", aid, ai_mod.one_line(e), flush=True)
            st.update(error=e.human, auth=e.auth, next=time.time() + (6 * 3600 if e.auth else 30 * 60))
            return
        except MAIL_CONN_ERRORS as e:
            print("mail connection:", aid, repr(e)[:300], flush=True)
            st.update(error="Legătura cu serverul de mail s-a rupt. Mai încerc peste o jumătate de oră.", auth=False,
                      next=time.time() + 30 * 60)
            return
        st["last"] = time.time()
        left = db.mail_counts(aid).get("cand", 0) or not all(f.get("done") for f in (st.get("folders") or {}).values())
        if st.get("wait") == "busy":
            pass
        elif left and st.get("wait") == "ai":
            st["next"] = max(time.time() + MAIL_EVERY, (db.setting("mail_ai", {}) or {}).get("stop_until") or 0)
        else:
            st["next"] = time.time() + (MAIL_SOON if left else MAIL_EVERY)
    except Exception as e:   # never stop the loop, and never forget how far it got
        print("mail sync error:", aid, ai_mod.one_line(e), flush=True)
        st.update(error="Ceva n-a mers la citirea mailurilor. Mai încerc peste o jumătate de oră.", next=time.time() + 30 * 60)
    finally:
        if conn is not None:
            await asyncio.to_thread(mail_mod.close, conn)
        if db.mail_account(aid):
            db.save_mail_account({"id": aid, "state": st})
        _mail_busy.discard(aid)


async def mail_loop():
    """1.7.0: each mailbox is read by itself: the old mails a lot at a time, as much as the AI allows in a day, and the
    new ones every quarter of an hour. Nothing in the mailbox changes: it is only read."""
    await asyncio.sleep(float(os.environ.get("MAIL_START", "20")))
    while True:
        try:
            for a in db.mail_accounts():
                if a["enabled"] and time.time() >= ((a.get("state") or {}).get("next") or 0):
                    await mail_sync(a["id"])
        except Exception as e:
            print("mail loop error:", ai_mod.one_line(e), flush=True)
        _mail_wake.clear()
        try:
            await asyncio.wait_for(_mail_wake.wait(), 60)
        except asyncio.TimeoutError:
            pass


def mail_owned(request: Request, aid: int) -> dict:
    a = db.mail_account(aid)
    if not a or a["profile"] != viewer(request):
        raise HTTPException(404, "Adresa asta nu e la tine.")
    return a


def mail_test(host, port, user, password):
    conn = mail_mod.connect(host, port, user, password)
    try:
        mail_mod.folders(conn, mail_mod.is_gmail(conn))
    finally:
        mail_mod.close(conn)


def clean_since(v) -> str:
    d = kinds_mod._date(v)
    return d if d and d <= dt.date.today().isoformat() else ""


@app.get("/api/mail")
def api_mail(request: Request):
    pid = viewer(request)
    review = sum(1 for i in scope(pid)[1] if i.get("kind") == "act" and (i.get("extra") or {}).get("review")) if pid else 0
    return {"me": pid, "accounts": [mail_public(a) for a in db.mail_accounts(pid)] if pid else [], "review": review,
            "share": mail_shared(pid), "ai": {"day": mail_day_cap(), "left": mail_budget(), "spare": ai.has_spare}}


@app.post("/api/mail/share")
async def api_mail_share(request: Request):
    """1.7.3: whether those who see the person's places see the acts from their mail too (never Jarvis)."""
    pid = viewer(request)
    if not pid:
        raise HTTPException(403, "Deschide aplicația cu contul tău din Home Assistant: actele din mail sunt doar ale tale.")
    d = await request.json()
    db.set_setting("mail_share:" + pid, bool(d.get("share")))
    changed()
    return {"share": mail_shared(pid)}


@app.post("/api/mail/accounts")
async def api_mail_add(request: Request):
    """A mailbox whose acts come by themselves. The login is tried first; the password stays in Home Assistant."""
    pid = viewer(request)
    if not pid:
        raise HTTPException(403, "Deschide aplicația cu contul tău din Home Assistant: actele din mail sunt doar ale tale.")
    d = await request.json()
    address = " ".join(str(d.get("address") or "").split()).lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", address):
        raise HTTPException(400, "Scrie adresa de mail întreagă, de exemplu nume@gmail.com.")
    prov = mail_mod.provider(address)
    if prov in mail_mod.NO_PASSWORD:
        raise HTTPException(400, "Outlook și Hotmail nu mai primesc parola în aplicații ca asta (cer logarea Microsoft). "
                                 "Poți trimite de acolo actele mai departe, pe adresa de Gmail, sau le pui cu „PDF din mail”.")
    password = str(d.get("password") or "")
    if prov == "gmail":
        password = password.replace(" ", "")   # Google shows the app password in four groups
    password = password.strip()
    if not password:
        raise HTTPException(400, "Scrie parola (la Gmail: parola de aplicație).")
    host = " ".join(str(d.get("host") or "").split()).lower() or mail_mod.guess_host(address)
    if not re.fullmatch(r"[a-z0-9.-]+", host or ""):
        raise HTTPException(400, "Serverul de mail nu e bun.")
    try:
        port = int(d.get("port") or 993)
    except (TypeError, ValueError):
        port = 993
    user = " ".join(str(d.get("user") or "").split()) or address
    try:
        await asyncio.to_thread(mail_test, host, port, user, password)
    except mail_mod.MailError as e:
        print("mail add:", ai_mod.one_line(e), flush=True)
        raise HTTPException(400, e.human)
    except MAIL_CONN_ERRORS as e:
        print("mail add:", repr(e)[:300], flush=True)
        raise HTTPException(400, "Nu ajung la serverul de mail acum. Verifică adresa serverului sau mai încearcă o dată.")
    old = next((a for a in db.mail_accounts(pid) if a["address"] == address), None)
    if old:   # the same address again: a new password
        aid = db.save_mail_account({"id": old["id"], "host": host, "port": port, "user": user, "secret": password, "enabled": 1,
                                    "state": {**(old.get("state") or {}), "error": "", "auth": False, "next": 0}})
    else:
        aid = db.save_mail_account({"profile": pid, "address": address, "host": host, "port": port, "user": user,
                                    "secret": password, "since": clean_since(d.get("since")), "enabled": 1, "state": {}})
        mail_root(pid)
    _mail_wake.set()
    changed()
    return mail_public(db.mail_account(aid))


@app.patch("/api/mail/accounts/{aid}")
async def api_mail_patch(aid: int, request: Request):
    a = mail_owned(request, aid)
    d = await request.json()
    upd = {"id": aid}
    st = dict(a.get("state") or {})
    if "password" in d:
        password = str(d.get("password") or "")
        if mail_mod.provider(a["address"]) == "gmail":
            password = password.replace(" ", "")
        password = password.strip()
        try:
            await asyncio.to_thread(mail_test, a["host"], a["port"], a["user"], password)
        except mail_mod.MailError as e:
            raise HTTPException(400, e.human)
        except MAIL_CONN_ERRORS:
            raise HTTPException(400, "Nu ajung la serverul de mail acum. Mai încearcă o dată.")
        upd["secret"] = password
        st.update(error="", auth=False, next=0)
    if "since" in d:
        since = clean_since(d.get("since"))
        if since != (a.get("since") or ""):
            if aid in _mail_busy:
                raise HTTPException(409, "Tocmai citesc mailurile de la adresa asta. Mai încearcă peste un minut.")
            upd["since"] = since
            st.update(folders={}, next=0)   # looked at again from the newest mail, with the new date
    if "enabled" in d:
        upd["enabled"] = 1 if d["enabled"] else 0
        if d["enabled"]:
            st["next"] = 0
    upd["state"] = st
    if aid in _mail_busy and set(upd) - {"id", "enabled", "state"}:
        raise HTTPException(409, "Tocmai citesc mailurile de la adresa asta. Mai încearcă peste un minut.")
    if aid in _mail_busy:   # only on or off: the look in progress writes its own state when it ends
        upd.pop("state")
    db.save_mail_account(upd)
    _mail_wake.set()
    return mail_public(db.mail_account(aid))


@app.delete("/api/mail/accounts/{aid}")
def api_mail_delete(aid: int, request: Request):
    """The address is no longer read; the acts it brought stay."""
    a = mail_owned(request, aid)
    if aid in _mail_busy:
        raise HTTPException(409, "Tocmai citesc mailurile de la adresa asta. Mai încearcă peste un minut.")
    for it in db.items():   # 1.7.3: its acts stay whose they were, wherever they were put
        m = (it.get("extra") or {}).get("mail")
        if is_mail_act(it) and m.get("acc") == aid and not m.get("who"):
            db.save_item({"id": it["id"], "extra": {**it["extra"], "mail": {**m, "who": a["profile"]}}}, by="Mail")
    db.delete_mail_account(aid)
    changed()
    return {"ok": True}


@app.post("/api/mail/accounts/{aid}/run")
def api_mail_run(aid: int, request: Request):
    """„Verifică acum”: a look right away; the mails that could not be read get three more tries."""
    a = mail_owned(request, aid)
    db.mail_retry_errors(aid)
    if aid not in _mail_busy:
        db.save_mail_account({"id": aid, "state": {**(a.get("state") or {}), "next": 0}})
    _mail_wake.set()
    return mail_public(db.mail_account(aid))


@app.post("/api/mail/reviewed")
async def api_mail_reviewed(request: Request):
    """„E bine” / „Toate sunt bune”: these acts came from mail and he looked at them."""
    d = await request.json()
    ids = {int(x) for x in d.get("ids") or [] if str(x).isdigit()}
    n = 0
    for it in scope(viewer(request))[1]:
        x = it.get("extra") or {}
        if it["id"] in ids and it.get("kind") == "act" and x.get("review"):
            db.save_item({"id": it["id"], "extra": {k: v for k, v in x.items() if k != "review"}}, by=who(request))
            n += 1
    if n:
        changed()
    return {"ok": True, "n": n}


@app.post("/api/items/{iid}/join")
async def api_item_join(iid: int, request: Request):
    """1.5.9: this act's pages go after those of another act (two photos of one paper were read as two acts)."""
    d = await request.json()
    into = d.get("into")
    a, b = db.item(iid), db.item(into) if str(into).isdigit() else None
    if not a or not b or a.get("deleted") or b.get("deleted") or iid == b["id"]:
        raise HTTPException(404, "Actul nu mai există")
    db.move_photos(iid, b["id"])
    db.delete_item(iid, by=who(request), trash=False)
    scan_docs_edit(iid, lambda docs: [d for d in docs if d != iid])
    changed()
    return {"id": b["id"]}


@app.post("/api/items/{iid}/split")
async def api_item_split(iid: int, request: Request):
    """1.5.9: the pages from the at-th one on (counted from 0) are another act: the AI reads it in the background."""
    d = await request.json()
    it = db.item(iid)
    try:
        at = int(d.get("at"))
    except (TypeError, ValueError):
        at = 0
    n = 1 + len(db.photos().get(iid, []))
    if not it or it.get("deleted") or not 1 <= at < n:
        raise HTTPException(400, "Nu am ce despărți")
    new = db.save_item({"name": PAGE_NAME, "kind": "act", "location_id": it["location_id"], "qty": 1, "extra": {}}, by=who(request))
    db.split_photos(iid, at, new)
    scan_docs_edit(iid, lambda docs: [y for d in docs for y in ((d, new) if d == iid else (d,))])
    first = db.item(new)
    if first and first.get("photo") and (PHOTOS / Path(first["photo"]).name).exists():
        later(enrich(new, ai_jpeg((PHOTOS / Path(first["photo"]).name).read_bytes(), 1600), naming=True))
    changed()
    return {"id": new}


@app.patch("/api/items/{iid}")
async def api_patch_item(iid: int, request: Request):
    d = await request.json()
    d["id"] = iid
    old = db.item(iid)
    clean_item(d, old)
    if old and is_mail_act(old) and isinstance(d.get("extra"), dict):   # 1.7.3: where it came from (whose mail) stays
        d["extra"]["mail"] = old["extra"]["mail"]
    db.save_item(d, by=who(request))
    if old and d.get("learn") and d.get("location_id") and old["location_id"] != d["location_id"]:
        # a move right after filing is a correction of where it should go
        db.add_correction(old["name"], old["tags"], old["location_id"], d["location_id"])
    it = db.item(iid)
    if it and it.get("grp"):   # the same thing in its other places: same name, words, kind and minimum
        same = {k: it[k] for k in GROUP_SHARED if k in d}
        if same:
            for sib in db.group(it["grp"]):
                if sib["id"] != iid:
                    s = dict(same)
                    if isinstance(s.get("extra"), dict):   # 1.5.3: each place keeps its own boxes and its opening day
                        own = sib.get("extra") or {}
                        s["extra"] = {**{k: v for k, v in s["extra"].items() if k not in PLACE_OWN},
                                      **{k: own[k] for k in PLACE_OWN if k in own}}
                    db.save_item({"id": sib["id"], **s}, by=who(request))
    later(restock_check([iid, *([old["id"]] if old else [])]))
    changed()
    return db.item(iid)


GROUP_SHARED = ("name", "description", "tags", "kind", "extra", "ean", "min_qty")
PLACE_OWN = ("packs", "opened")   # in extra, but of this place: a medicine's boxes here and when one of them was opened


@app.delete("/api/items/{iid}")
async def api_delete_item(iid: int, request: Request, key: str = "", why: str = ""):
    """Into the bin, for 30 days. key: chosen by the phone, so "Anulează" works offline too. why "merge" (two places of
    the same thing became one) or "undo" ("Anulează" right after adding it): not a delete to keep in the bin."""
    it = db.item(iid)
    if it:
        db.delete_item(iid, by=who(request), key=re.sub(r"[^\w-]", "", key)[:64] or None, title=it["name"],
                       space=space_of(it.get("location_id"), it), trash=why not in ("merge", "undo"))
        later(restock_check([iid]))
        changed()
    return {"ok": True}


@app.post("/api/trash/{key}/restore")
async def api_trash_restore(key: str, request: Request):
    pid = viewer(request)
    if key not in visible_trash(pid):
        raise HTTPException(404, "Nu mai e în coșul de gunoi")
    t = db.restore(key)
    d = json.loads(t["data"] or "{}") if t else {}
    later(restock_check(d.get("items") or []))
    changed()
    return snapshot(pid)


@app.delete("/api/trash/{key}")
def api_trash_purge(key: str, request: Request):
    """Gone for good now: one entry, or the whole bin (key "all": everything this person sees in it)."""
    pid = viewer(request)
    vis = visible_trash(pid)
    keys = list(vis) if key == "all" else [key] if key in vis else []
    if not keys:
        raise HTTPException(404, "Nu mai e în coșul de gunoi")
    unlink_photos(db.purge(keys=keys))
    return snapshot(pid)


@app.post("/api/trash/purge")
def api_trash_old():
    """What has been in the bin longer than 30 days goes for good (the app also does it every six hours)."""
    files = db.purge(older_than=time.time() - TRASH_DAYS * 86400)
    unlink_photos(files)
    return {"ok": True, "files": len(files)}


@app.post("/api/favorites")
async def api_favorites(request: Request):
    """A star on a thing (i:<id>) or a place (l:<id>), for the person using the app."""
    d = await request.json()
    ref = str(d.get("ref") or "")
    if not re.fullmatch(r"[il]:\d+", ref):
        raise HTTPException(400, "ref: i:<id> sau l:<id>")
    pid = viewer(request)
    db.set_favorite(pid, ref, bool(d.get("on", True)))
    return {"favorites": db.favorites(pid)}


@app.post("/api/items/{iid}/restore")
def api_restore_item(iid: int):
    db.restore_item(iid)
    changed()
    return db.item(iid)


def _plus_years(d: dt.date, years: int) -> dt.date:
    try:
        return d.replace(year=d.year + years)
    except ValueError:  # 29 February
        return d.replace(year=d.year + years, day=28)


@app.post("/api/items/{iid}/receipt")
async def api_receipt(iid: int, request: Request, photo: UploadFile = File(...)):
    """Photo of the receipt; the AI reads shop, date and price and fills what is still empty.
    The warranty runs two years from the purchase unless the receipt says otherwise."""
    it = db.item(iid)
    if not it:
        raise HTTPException(404, "Obiectul nu există")
    raw = await photo.read()
    big, _ = save_photo(raw)
    upd = {"id": iid, "receipt": big}
    read = {}
    if ai.available:
        try:
            read = await ai.ask(ai_mod.RECEIPT.format(item=it["name"]), [ai_jpeg(raw, 1600)])
        except Exception as e:  # the photo is kept either way
            read = {"error": str(e)[:200]}
    if read.get("date") and not it.get("bought"):
        try:
            upd["bought"] = dt.date.fromisoformat(str(read["date"])[:10]).isoformat()
        except ValueError:
            pass
    if isinstance(read.get("price"), (int, float)) and not it.get("price"):
        upd["price"] = float(read["price"])
    if read.get("shop") and not it.get("shop"):
        upd["shop"] = str(read["shop"])[:60]
    bought = upd.get("bought") or it.get("bought")
    if bought and not it.get("warranty_until"):
        years = read.get("warranty_years") if isinstance(read.get("warranty_years"), int) else 2
        upd["warranty_until"] = _plus_years(dt.date.fromisoformat(bought), max(1, min(years, 10))).isoformat()
    db.save_item(upd, by=who(request))
    changed()
    return {"item": db.item(iid), "read": read}


@app.post("/api/items/bulk")
async def api_bulk(request: Request):
    """Several items into one place at once (pile, box photo, shelf video)."""
    d = await request.json()
    by = who(request)
    ids = []
    for it in d["items"]:
        it = clean_item({**it, "tags": tags_str(it.get("tags"))})
        it.setdefault("location_id", d.get("location_id"))
        sugg = it.pop("suggested_location_id", None)
        ids.append(db.save_item(it, by=by))
        if sugg and it.get("location_id") and str(sugg) != str(it["location_id"]):
            db.add_correction(it.get("name", ""), it["tags"], sugg, it["location_id"])
    later(restock_check([i for i, it in zip(ids, d["items"]) if it.get("grp") or it.get("min_qty") or low_level(it)]))
    changed()
    return {"ids": ids}


@app.get("/api/history/{iid}")
def api_history(iid: int):
    return db.history(iid)


# ---------------- AI ----------------

def _site_hint(site_id, by_id):
    if site_id and site_id in by_id:
        return f"Utilizatorul se află acum în locația „{by_id[site_id]['name']}”: preferă locuri de acolo dacă se potrivesc."
    return ""


def _count(v, most: int = 30) -> int:
    """A number of things the AI counted: 2-30, else 0 (one thing, or nonsense)."""
    try:
        n = int(float(v))
    except (TypeError, ValueError):
        return 0
    return n if 2 <= n <= most else 0


def _pieces(v, most: int = 999) -> int:
    """1.5.16: how many pieces of the same thing the AI counted in the photo (3 batteries → 3): 1 to 999, else 1."""
    try:
        n = int(float(v))
    except (TypeError, ValueError):
        return 1
    return n if 1 <= n <= most else 1


def _box(v):
    """1.5.11: where one thing is on the photo, as the AI gives it: [ymin, xmin, ymax, xmax] from 0 to 1000.
    A box that is too small, upside down or the whole photo is dropped (the thing then gets the whole photo)."""
    if not isinstance(v, (list, tuple)) or len(v) != 4:
        return None
    try:
        y0, x0, y1, x1 = (max(0, min(1000, int(round(float(n))))) for n in v)
    except (TypeError, ValueError):
        return None
    if y1 - y0 < 30 or x1 - x0 < 30 or (y1 - y0) * (x1 - x0) > 960_000:
        return None
    return [y0, x0, y1, x1]


def _item_id(v, items):
    """An item id the model gave, if it is one of the things this person sees."""
    try:
        v = int(v)
    except (TypeError, ValueError):
        return None
    return v if any(i["id"] == v for i in items) else None


@app.post("/api/ai/identify")
async def api_identify(request: Request, photo: UploadFile | None = File(None), photos: list[UploadFile] | None = File(None),
                       site_id: int | None = Form(None)):
    """What is this, and where does it go. 1.5.10: several photos of the same thing (its label, the rating plate, the back)
    are read together."""
    files = ([photo] if photo is not None else []) + list(photos or [])
    if not files:
        raise HTTPException(400, "Lipsește poza")
    imgs = [ai_jpeg(await f.read()) for f in files[:AI_PHOTOS]]
    return await identify_core(imgs, viewer(request), site_id)


async def identify_core(imgs: list, pid: str = "", site_id=None) -> dict:
    """The question behind „Adaugă” with a photo: what it is, its fields, and the places it fits best (seen by pid)."""
    locs, items, by_id, path, cond, site = ctx(pid)
    prompt = ai_mod.IDENTIFY.format(
        photos=ai_mod.photos_line(len(imgs)) if len(imgs) > 1 else ai_mod.LABEL_FACTS,
        boxes=ai_mod.boxes_context(locs, items, path, cond, with_ids=True),
        sites=ai_mod.sites_context(locs, cond),
        site_hint=_site_hint(site_id, by_id),
        kinds=ai_mod.kinds_prompt(kinds_mod.KINDS),
        rules=ai_mod.RULES,
        learned=ai_mod.corrections_context(db.corrections(), path),
    )
    res = await ask(prompt, imgs)
    sugg = []
    for s in res.get("suggestions", [])[:3]:
        lid = s.get("location_id")
        if lid in by_id and not by_id[lid]["full"] and by_id[lid]["kind"] != "site":
            sugg.append({"location_id": lid, "reason": s.get("reason", "")})
    res["suggestions"] = sugg
    res["tags"] = tags_str(res.get("tags"))
    clean_ai_item(res)
    if res["kind"] in NO_FACTS:   # 1.5.10: read on a label: only for things without a form of their own
        (res.get("extra") or {}).pop("facts", None)
    res["ask"] = kinds_mod.clean_ask(res.get("ask"), res["kind"])   # 1.5.7: questions about this very thing
    res["ean"] = re.sub(r"\D", "", str(res.get("ean") or ""))[:14]
    res["same_id"] = _item_id(res.get("same_id"), items)
    # 1.5.16: things of the same kind kept already (the same batteries, the same screws), and the pieces in the photo
    like = res.get("like_ids") if isinstance(res.get("like_ids"), list) else []
    res["like_ids"] = [x for x in dict.fromkeys(_item_id(v, items) for v in like[:6]) if x and x != res["same_id"]][:3]
    res["qty"] = _pieces(res.get("qty"))
    # 1.5.11: several different things in one photo: the app offers to add each of them on its own
    res["several"] = _count(res.get("several")) if len(imgs) == 1 else 0
    nb = res.get("new_box")
    if nb and nb.get("parent_id") not in by_id:
        nb["parent_id"] = site_id
    return res


@app.post("/api/ai/triage")
async def api_triage(request: Request, photos: list[UploadFile] = File(...), site_id: int | None = Form(None)):
    """One photo of a pile of things → every item with the place it should go."""
    locs, items, by_id, path, cond, site = ctx(viewer(request))
    prompt = ai_mod.TRIAGE.format(
        boxes=ai_mod.boxes_context(locs, items, path, cond, with_ids=True),
        sites=ai_mod.sites_context(locs, cond),
        site_hint=_site_hint(site_id, by_id),
        kinds=ai_mod.kinds_prompt(kinds_mod.KINDS),
        rules=ai_mod.RULES,
        learned=ai_mod.corrections_context(db.corrections(), path),
    )
    res = await ask(prompt, [ai_jpeg(await p.read(), 1400) for p in photos[:4]])
    new_boxes = {}
    for nb in res.get("new_boxes", []) or []:
        if nb.get("parent_id") not in by_id:
            nb["parent_id"] = site_id
        new_boxes[str(nb.get("key"))] = nb
    known = {i["id"]: i for i in items}
    items = []
    for it in res.get("items", []) or []:
        kid = _item_id(it.get("known_id"), known.values())
        lid = it.get("location_id")
        if kid:   # already in the inventory: its place is where it is registered
            lid = known[kid]["location_id"]
        elif lid not in by_id or by_id[lid]["full"] or by_id[lid]["kind"] == "site":
            lid = None
        key = it.get("new_box")
        key = str(key) if key is not None and str(key) in new_boxes and not kid else None
        if not lid and not key and not kid:
            key = "?"
        items.append(clean_ai_item({**it, "location_id": lid, "new_box": key, "known_id": kid,
                                    "advice": str(it.get("advice") or "")[:120], "tags": tags_str(it.get("tags")),
                                    "box": _box(it.get("box_2d") or it.get("box")) if len(photos) == 1 else None}))
        items[-1].pop("box_2d", None)
    if any(i["new_box"] == "?" for i in items):
        new_boxes["?"] = {"key": "?", "theme": "Diverse", "size": "M", "parent_id": site_id}
    return {"items": items, "new_boxes": list(new_boxes.values())}


@app.post("/api/ai/scan")
async def api_ai_scan(request: Request, photos: list[UploadFile] = File(...), location_id: int | None = Form(None),
                   site_id: int | None = Form(None)):
    """Photos of one box (location_id) → what is still there, what is new.
    Frames of a whole shelf (no location_id) → the same per box, by reading the codes on the labels."""
    locs, items, by_id, path, cond, site = ctx(viewer(request))
    frames = [ai_jpeg(await p.read(), 1024) for p in photos[:12]]
    if location_id:
        known = [i for i in items if i["location_id"] == location_id and not i["out_note"]]
        listing = "\n".join(f"- id={i['id']}: {i['name']} ×{i['qty']}" for i in known) or "(nimic înregistrat)"
        res = await ask(ai_mod.RECONCILE.format(place=path(location_id), known=listing), frames)
        seen = {int(x) for x in res.get("seen", []) if str(x).isdigit()}
        return {
            "mode": "box",
            "boxes": [{
                "location_id": location_id,
                "seen": [i["id"] for i in known if i["id"] in seen],
                "unseen": [i["id"] for i in known if i["id"] not in seen],
                "new": [{**n, "tags": tags_str(n.get("tags"))} for n in res.get("new", [])],
            }],
            "unassigned": [],
        }
    # shelf video: boxes of the site the user is in (or all), with their contents
    boxes = [l for l in locs if l["kind"] == "box" and l["code"] and (not site_id or (site(l["id"]) or {}).get("id") == site_id)]
    lines = []
    for b in boxes[:80]:
        content = "; ".join(f"id={i['id']} {i['name']}" for i in items if i["location_id"] == b["id"] and not i["out_note"])
        lines.append(f"- {b['code']} ({b['theme'] or b['name']}): {content or 'gol'}")
    res = await ask(ai_mod.SHELF.format(known="\n".join(lines) or "(nicio cutie încă)"), frames)
    by_code = {b["code"].upper(): b for b in boxes}
    out = []
    for bx in res.get("boxes", []) or []:
        code = str(bx.get("code", "")).upper().strip()
        b = by_code.get(code) or db.location_by_code(code)
        known = [i for i in items if b and i["location_id"] == b["id"] and not i["out_note"]]
        seen = {int(x) for x in bx.get("seen", []) if str(x).isdigit()}
        out.append({
            "location_id": b["id"] if b else None,
            "code": code,
            "seen": [i["id"] for i in known if i["id"] in seen],
            # in a video we only glimpse boxes from the outside: "unseen" is a hint, never applied automatically
            "unseen": [i["id"] for i in known if i["id"] not in seen],
            "new": [{**n, "tags": tags_str(n.get("tags"))} for n in bx.get("new", [])],
        })
    return {"mode": "shelf", "boxes": out,
            "unassigned": [{**n, "tags": tags_str(n.get("tags"))} for n in res.get("unassigned", []) or []]}


@app.post("/api/ai/search-photo")
async def api_search_photo(request: Request, photo: UploadFile | None = File(None), photos: list[UploadFile] | None = File(None)):
    """A photo (or a few frames of a short film) of one thing → what it is, whether it is one of the things in the
    inventory (then its place is known), and if not, where it would belong."""
    locs, items, by_id, path, cond, site = ctx(viewer(request))
    shots = ([photo] if photo else []) + list(photos or [])
    if not shots:
        raise HTTPException(400, "Lipsește poza")
    listing = "\n".join(f"- id={i['id']}: {i['name']} ({i['set_name'] or i['tags'][:60]}) · în {path(i['location_id']) or 'fără loc'}"
                        for i in [i for i in items if i.get("kind") != kinds_mod.TASK][:400])
    res = await ask(ai_mod.SEARCH_PHOTO.format(items=listing or "(nimic încă)", rules=ai_mod.RULES,
                                               boxes=ai_mod.boxes_context(locs, items, path, cond)),
                    [ai_jpeg(await p.read(), 800) for p in shots[:6]])
    ids = {i["id"] for i in items}
    res["related_ids"] = [int(x) for x in res.get("related_ids", []) or [] if str(x).isdigit() and int(x) in ids]
    res["same_id"] = _item_id(res.get("same_id"), items)
    pl = res.get("place_id")
    res["place_id"] = pl if not res["same_id"] and pl in by_id and by_id[pl]["kind"] not in ("site", "car") and not by_id[pl]["full"] else None
    res["reason"] = str(res.get("reason") or "")[:200] if res["place_id"] else ""
    res["terms"] = [str(t) for t in res.get("terms", []) or []][:12]
    return res


@app.post("/api/ai/plan")
async def api_plan(request: Request, photos: list[UploadFile] = File(...)):
    """Before buying boxes: what categories, how many boxes of which size, where each category goes."""
    locs, items, by_id, path, cond, site = ctx(viewer(request))
    existing = ""
    n_boxes = sum(1 for l in locs if l["kind"] == "box")
    if n_boxes:
        existing = f"Există deja {n_boxes} cutii înregistrate; planul e pentru lucrurile din poze."
    res = await ask(ai_mod.PLAN.format(sites=ai_mod.sites_context(locs, cond), existing=existing),
                    [ai_jpeg(await p.read(), 1024) for p in photos[:12]])
    return res


def item_facts(it: dict, by_id: dict) -> str:
    """What the app knows about a thing, as lines for a prompt (no person's name, no place in the house)."""
    k = kinds_mod.KINDS.get(it.get("kind") or "")
    lines = [f"Nume: {it['name']}"]
    if it.get("description"):
        lines.append(f"Descriere: {it['description']}")
    if it.get("tags"):
        lines.append(f"Cuvinte: {it['tags']}")
    if k:
        lines.append(f"Tip: {k['label']}")
        for f in k["fields"]:
            v = (it.get("extra") or {}).get(f["k"])
            if v in (None, "", False) or f.get("type") in ("car", "ref"):
                continue
            if f.get("type") == "select":
                v = next((o[1] for o in f.get("options", []) if o[0] == v), v)
            lines.append(f"{f['label']}: {'da' if v is True else v}")
    if it.get("size"):
        lines.append(f"Mărime: {it['size']}")
    if it.get("qty", 1) > 1:
        lines.append(f"Bucăți: {it['qty']}")
    cond = it.get("cond") or ""
    lines.append(f"Stare: {cond or 'funcționează'}" + (f" ({it['cond_note']})" if it.get("cond_note") else ""))
    if it.get("bought") or it.get("price"):
        lines.append("Cumpărat: " + ", ".join(x for x in (it.get("bought") or "", f"{it['price']} €" if it.get("price") else "",
                                                           it.get("shop") or "") if x))
    if it.get("warranty_until"):
        lines.append(f"Garanție până pe: {it['warranty_until']}")
    if it.get("set_name"):
        mates = [x["name"] for x in db.items() if x["set_name"] == it["set_name"] and x["id"] != it["id"]]
        if mates:
            lines.append("Merge împreună cu (din același set): " + ", ".join(mates[:12]))
    return "\n".join(lines)


@app.post("/api/cars/{cid}/talon")
async def api_car_talon(cid: int):
    """1.5.1: the AI reads the technical data from the photos of the talon, on the user's request only (the talon
    is otherwise kept away from the AI). Nothing is saved here: the app shows what was read and saves it after „Da”."""
    car = db.location(cid)
    if not car or car.get("kind") != "car":
        raise HTTPException(404, "Mașina nu există")
    tal = next((i for i in db.items() if i.get("kind") == "act" and (i.get("extra") or {}).get("doctype") == "talon"
                and str((i.get("extra") or {}).get("car")) == str(cid)), None)
    if not tal:
        raise HTTPException(404, "Fotografiază întâi talonul")
    files = ([tal["photo"]] if tal.get("photo") else []) + [p["file"] for p in db.photos().get(tal["id"], [])]
    imgs = [ai_jpeg((PHOTOS / Path(f).name).read_bytes(), 1600) for f in files[:3] if (PHOTOS / Path(f).name).exists()]
    if not imgs:
        raise HTTPException(404, "Talonul nu are poze")
    res = await ask(ai_mod.TALON, imgs)
    tech = kinds_mod.clean_tech(res if isinstance(res, dict) else {})
    if not tech:
        raise HTTPException(422, "Nu am putut citi talonul. Încearcă o poză mai clară, fără reflexii.")
    return {"tech": tech}


FRONT_KINDS = ("door", "drawer", "vitrine")


def clean_front(res) -> list:
    """The columns of a cupboard as the AI read them: [[{"k": door|drawer|vitrine, "drawers": n, "shelves": n}]]."""
    cols = res.get("cols") if isinstance(res, dict) else res
    out = []
    for col in (cols if isinstance(cols, list) else [])[:8]:
        row = []
        for f in (col if isinstance(col, list) else [])[:10]:
            if not isinstance(f, dict) or f.get("k") not in FRONT_KINDS:
                continue
            g = {"k": f["k"]}
            if f["k"] != "drawer":
                for n in ("drawers", "shelves"):
                    try:
                        v = int(f.get(n) or 0)
                    except (TypeError, ValueError):
                        v = 0
                    if 0 < v <= 12:
                        g[n] = v
            row.append(g)
        if row:
            out.append(row)
    return out


@app.post("/api/front/read")
async def api_front_read(text: str = Form(""), photo: UploadFile | None = File(None)):
    """1.5.2: how a cupboard looks from the front (columns of doors, drawers, a vitrine), from what the person wrote or
    from a photo, on the person's request. Nothing is saved here: the app draws it and creates the places after „Creează”."""
    text = " ".join(str(text or "").split())[:800]
    imgs = [ai_jpeg(await photo.read(), 1600)] if photo is not None else []
    if not text and not imgs:
        raise HTTPException(400, "Scrie cum arată dulapul sau fă o poză")
    cols = clean_front(await ask(ai_mod.FRONT.format(text=text or "(nimic scris: citește din poză)"), imgs))
    if not cols:
        raise HTTPException(422, "Nu am înțeles cum arată. Spune-o pe coloane, de la stânga la dreapta, și în fiecare ce e de sus în jos.")
    return {"cols": cols}


@app.post("/api/ai/ad/{iid}")
async def api_ai_ad(iid: int, request: Request):
    """Something to sell: the AI writes the Kleinanzeigen ad (title, text in German, condition, a price to start from).
    The ad is kept with the thing, so it can be edited and copied later, also on the PC."""
    it = db.item(iid)
    if not it or it.get("deleted"):
        raise HTTPException(404, "Obiectul nu există")
    if (it.get("extra") or {}).get("no_ai"):
        raise HTTPException(400, "Pozele acestui act nu trec prin AI")
    files = ([it["photo"]] if it.get("photo") else []) + [p["file"] for p in db.photos().get(iid, [])]
    imgs = [ai_jpeg((PHOTOS / Path(f).name).read_bytes()) for f in files[:4] if (PHOTOS / Path(f).name).exists()]
    _, _, by_id = scope(viewer(request))
    ad = clean_ad(await ask(ai_mod.AD.format(facts=item_facts(it, by_id), photos=len(imgs)), imgs))
    ad["listed"] = (it.get("ad") or {}).get("listed")
    db.save_item({"id": iid, "ad": ad}, by=who(request))
    return {"ad": ad}


@app.post("/api/ai/reorg")
async def api_ai_reorg(request: Request):
    """What could move between home, the cellar, the hall and the garage, from how often things are used,
    the seasons and the conditions of each place. Only suggestions: the app asks before anything moves."""
    locs, items, by_id, path, cond, site = ctx(viewer(request))
    if not any(l["kind"] == "site" for l in locs):
        return {"moves": []}
    uses = db.use_counts(time.time() - 180 * 86400)
    now = time.time()
    in_car = lambda lid: any(by_id.get(x, {}).get("kind") == "car" for x in db.chain(lid, by_id)) if lid else False
    rows = []
    for it in items:
        if it.get("kind") in ("act", kinds_mod.TASK) or not it.get("location_id") or in_car(it["location_id"]):
            continue
        used = it.get("used")
        when = "necunoscut" if not used else ("luna asta" if now - used < 31 * 86400 else f"acum {int((now - used) // (30 * 86400))} luni")
        rows.append(f"- item {it['id']} | {it['name']} | {path(it['location_id'])} | folosit de {uses.get(it['id'], 0)} ori în 6 luni"
                    f" | ultima dată: {when} | sezon: {seasons_mod.item_season(it) or '-'} | mărime: {it.get('size') or '-'}")
        if len(rows) >= 300:
            break
    boxes = [f"- box {l['id']} | {path(l['id'])} | temă: {l.get('theme') or '-'} | sezon: {seasons_mod.box_season(l) or '-'}"
             for l in locs if l["kind"] == "box"][:150]
    places = [f"- place {l['id']} | {path(l['id'])} | {l['kind']}" for l in locs
              if l["kind"] in ("site", "room", "zone", "cupboard", "shelf", "drawer", "door", "vitrine") and not in_car(l["id"])][:150]
    se = seasons_mod.state(dt.date.today(), _cal_events)
    seasons_txt = "; ".join([f"acum: {v['label']} ({v['reason']})" for v in se["now"].values()]
                            + [f"s-a terminat: {v['label']}" for v in se["ended"].values()]) or "niciun sezon acum"
    res = await ask(ai_mod.REORG.format(sites=ai_mod.sites_context(locs, cond), seasons=seasons_txt,
                                        items="\n".join(rows) or "(niciun lucru)", boxes="\n".join(boxes) or "(nicio cutie)",
                                        places="\n".join(places)), [])
    ok_items = {it["id"]: it for it in items}
    ok_locs = {l["id"]: l for l in locs}
    moves, seen = [], set()
    for m in (res.get("moves") or [])[:15]:
        try:
            k, mid, to = ("item" if m.get("k") == "item" else "loc"), int(m.get("id")), int(m.get("to"))
        except (TypeError, ValueError):
            continue
        src = ok_items.get(mid) if k == "item" else ok_locs.get(mid)
        if not src or to not in ok_locs or (k, mid) in seen or ok_locs[to]["kind"] in ("car", "folder"):
            continue
        here = src["location_id"] if k == "item" else src["parent_id"]
        if here == to or (k == "loc" and (to == mid or mid in db.chain(to, by_id))):
            continue
        seen.add((k, mid))
        moves.append({"k": k, "id": mid, "to": to, "why": " ".join(str(m.get("why") or "").split())[:160]})
    return {"moves": moves, "tips": [" ".join(str(t).split())[:200] for t in (res.get("tips") or [])[:3]]}


# ---------------- reminders on the phone (Home Assistant companion app) ----------------

_slug = {"v": None}


async def app_url(link: str = "") -> str:
    """Where a tap on the notification leads: the phone address (Tailscale) when it is set up, otherwise the
    app's page inside Home Assistant, with the screen in the address (#loc/12 → /app/<slug>/loc/12): since 1.5
    the page reads it from Home Assistant."""
    if phone.state.get("state") == "ready" and phone.state.get("url"):
        return phone.state["url"] + link
    return await app_path(link)


async def app_path(link: str = "") -> str:
    """The app's page inside Home Assistant, at a screen: '#loc/12' or 'loc/12' → /app/<slug>/loc/12."""
    if _slug["v"] is None:
        try:
            async with httpx.AsyncClient(timeout=10, headers={"Authorization": f"Bearer {ai_mod.HA_TOKEN}"}) as c:
                r = await c.get(f"{SUPERVISOR_URL}/addons/self/info")
                r.raise_for_status()
                _slug["v"] = r.json()["data"]["slug"]
                _slug["ver"] = str(r.json()["data"].get("version") or "")   # 1.5.15: shown at the bottom of the settings
        except Exception:
            host = os.environ.get("HOSTNAME", "")
            _slug["v"] = host.replace("-", "_", 1) if "-" in host else ""
    if not _slug["v"]:
        return "/"
    rest = re.sub(r"[^A-Za-z0-9/_-]", "", link.lstrip("#/"))[:80]
    return f"/app/{_slug['v']}" + (f"/{rest}" if rest else "")


async def phones() -> list[dict]:
    """Phones with the Home Assistant app (notify.mobile_app_*), with the person each belongs to."""
    services = await ha_get("/api/services")
    names = sorted(n for d in services if d.get("domain") == "notify"
                   for n in (d.get("services") or {}) if n.startswith("mobile_app_"))
    owners = {}
    for st in await ha_get("/api/states"):
        if st["entity_id"].startswith("person."):
            a = st.get("attributes", {})
            for t in a.get("device_trackers") or []:
                owners[t.split(".", 1)[1]] = (a.get("friendly_name") or st["entity_id"][7:], a.get("user_id") or "")
    out = []
    for n in names:
        dev = n[len("mobile_app_"):]
        person, uid = owners.get(dev, ("", ""))
        out.append({"service": n, "label": dev.replace("_", " ").capitalize(), "person": person, "user_id": uid})
    return out


async def send(targets, title, message, link="", tag="inventar", more: dict | None = None):
    url = await app_url(link)
    data = {"title": title, "message": message,
            "data": {"clickAction": url, "url": url, "group": "inventar", "channel": "Inventar", "tag": tag[:60], **(more or {})}}
    ok = 0
    for t in targets:
        try:
            await ha_service("notify", t, data, response=False)
            ok += 1
        except Exception as e:
            print("notify error:", t, e, flush=True)
    return ok


# ---------------- 1.5: a label read with the phone's own camera opens the place on that phone ----------------

_scans: dict = {}      # Home Assistant user id → the last label read with the camera: the page opened next shows it
_last_tag: dict = {}   # (phone, code) → when: a QR read twice in a row opens the place once
PHONE_TPL = ("{{{{ device_entities('{d}') | select('match', 'device_tracker[.]') | map('replace', 'device_tracker.', '') | join(',') }}}}"
             "|{{{{ (device_attr('{d}', 'name') or '') | slugify }}}}|{{{{ (device_attr('{d}', 'name_by_user') or '') | slugify }}}}")


async def ha_template(tpl: str) -> str:
    async with httpx.AsyncClient(timeout=15, headers={"Authorization": f"Bearer {ai_mod.HA_TOKEN}"}) as c:
        r = await c.post(f"{ai_mod.HA_URL}/api/template", json={"template": tpl})
        r.raise_for_status()
        return r.text


async def phone_of(device_id: str, user_id: str) -> str:
    """The notify service of the phone that read the label. The Home Assistant app is a device; its notify service is
    mobile_app_<its device tracker> (or <its name>). Else the person's only phone; else nobody."""
    try:
        have = {p["service"]: p for p in await phones()}
    except Exception as e:
        print("phones:", repr(e), flush=True)
        return ""
    if re.fullmatch(r"[0-9a-f]{32}", device_id or ""):
        try:
            trackers, name, alias = ((await ha_template(PHONE_TPL.format(d=device_id))).strip().split("|") + ["", ""])[:3]
            for n in [*trackers.split(","), name, alias]:
                if n and "mobile_app_" + n.strip() in have:
                    return "mobile_app_" + n.strip()
        except Exception as e:
            print("tag device:", repr(e), flush=True)
    mine = [s for s, p in have.items() if user_id and p["user_id"] == user_id]
    return mine[0] if len(mine) == 1 else ""


async def on_tag(code: str, device_id: str, user_id: str):
    """Label `code` was read with a phone's camera (the Home Assistant app sent tag_scanned): that phone opens the
    place, inside the Home Assistant app. The first time, the app asks for „Display over other apps”."""
    now = time.time()
    key = (device_id or user_id, code)
    if now - _last_tag.get(key, 0) < 4:
        return
    _last_tag[key] = now
    if user_id:
        _scans[user_id] = {"code": code, "at": now}
    svc = await phone_of(device_id, user_id)
    if not svc:
        print(f"label {code} read with a camera: no phone found for it", flush=True)
        return
    try:
        await ha_service("notify", svc, {"message": "command_webview", "data": {"command": await app_path("cod/" + code)}}, response=False)
    except Exception as e:
        print("command_webview:", svc, repr(e), flush=True)


def scan_for(pid: str):
    """The label this person read with the camera in the last two minutes, once: the page opened now shows it,
    also when the phone did not let Home Assistant open it by itself."""
    s = _scans.get(pid) if pid else None
    if s and time.time() - s["at"] < 120:
        _scans.pop(pid, None)
        return s
    return None


# what the QR on a printed label holds: a Home Assistant tag link (the camera opens it in the Home Assistant app),
# the address of this Home Assistant (opens in a browser, with or without the app) or only the code (INV:C-01).
QR_MODES = ("tag", "ha", "code")


# ---------------- 1.5.15: a thing left in one of a few spots; the one who puts things away is told ----------------
# Whoever does not want to look for a thing's place reads the label „Las un lucru” with the phone's camera, photographs
# the thing and taps where they left it (the kitchen, the desk, the hall). It is saved right there, so the search and
# Jarvis find it; the AI names it and proposes its place; the one who chose the spots gets a message with the photo and
# puts it away when there is time.

DROP_SPOTS = 4                                          # the big buttons on the screen
DROP_DIR = ai_mod.MEDIA_DIR / "inventar" / "predare"    # the photo in the message: Home Assistant serves /media to its app
DROP_NAME = "Lăsat de {by}"                             # until the AI names it from the photo
DROP_TITLE, DROP_SUB = "Las un lucru", "Scanează-mă"   # the label (short: it fits on a 50 × 30 mm one)
_drops_wake = asyncio.Event()


def drop_cfg() -> dict:
    """Where things may be left (the buttons on the screen) and who is told: whoever chose the spots."""
    c = db.setting("drop") or {}
    return {"spots": [int(x) for x in (c.get("spots") or []) if str(x).isdigit()][:DROP_SPOTS],
            "recv": str(c.get("recv") or ""), "recv_name": str(c.get("recv_name") or "")}


def drops_all() -> dict:
    """Things left, by item id: who, when, the spot, a note, the place the AI proposes (sugg, why), the phones told."""
    return db.setting("drops") or {}


def drop_waiting(d: dict, it: dict | None) -> bool:
    """Still where it was left: not put away (moved, from any screen) and not deleted."""
    return bool(it) and not it.get("deleted") and str(it.get("location_id")) == str(d.get("spot"))


def drop_view(pid: str) -> dict:
    """For the phone: the spots (with their names: the one who leaves a thing may not see the places around them),
    who is told, and what waits to be put away."""
    cfg = drop_cfg()
    by_id = {l["id"]: l for l in db.locations()}
    spots = [{"id": x, "name": by_id[x]["name"] or by_id[x]["code"] or "?", "where": place_short(by_id[x].get("parent_id"), by_id)}
             for x in cfg["spots"] if x in by_id]
    waiting = {}
    for k, d in drops_all().items():
        if str(k).isdigit() and drop_waiting(d, db.item(int(k))):
            waiting[k] = {x: d.get(x) for x in ("by", "at", "spot", "note", "sugg", "why", "alts")}
    return {"spots": spots, "recv_name": cfg["recv_name"], "recv_me": bool(pid) and pid == cfg["recv"], "items": waiting}


def person_name(request: Request) -> str:
    """The name of whoever sent this: their profile (through Home Assistant, or the one chosen on the phone address)."""
    pid = viewer(request)
    return next((p["name"] for p in db.profiles() if pid and p["id"] == pid), "") or who(request)


def _fold(t) -> str:
    return unicodedata.normalize("NFKD", " ".join(str(t or "").split()).lower()).encode("ascii", "ignore").decode()


@app.post("/api/drop")
async def api_drop_set(request: Request):
    """The spots where things may be left. Whoever saves them is the one told when something is left there.
    make = names of spots without a label to make in the place `parent` (a location everybody sees): „Bucătărie”."""
    d = await request.json()
    seen = {l["id"]: l for l in scope("")[0]}   # places everybody sees: the one who leaves a thing must see them too
    spots = []
    for x in d.get("spots") or []:
        if str(x).isdigit() and int(x) not in spots:
            if int(x) not in seen or seen[int(x)]["kind"] == "car":
                raise HTTPException(400, "Alege un loc pe care îl vede toată familia (nu unul doar al tău, nici o mașină).")
            spots.append(int(x))
    make = [" ".join(str(n or "").split())[:60] for n in d.get("make") or []][:DROP_SPOTS]
    if any(make):
        par = int(d["parent"]) if str(d.get("parent") or "").isdigit() else None
        if par not in seen or seen[par]["kind"] == "car":
            raise HTTPException(400, "Alege locația în care sunt locurile (ex. Casă).")
        for name in filter(None, make):
            z = next((l for l in seen.values() if l["parent_id"] == par and l["kind"] == "zone" and _fold(l["name"]) == _fold(name)), None)
            lid = z["id"] if z else db.save_location({"kind": "zone", "name": name[:1].upper() + name[1:], "parent_id": par})
            if lid not in spots:
                spots.append(lid)
    if len(spots) > DROP_SPOTS:
        raise HTTPException(400, f"Cel mult {DROP_SPOTS} locuri: ca butoanele să rămână mari.")
    db.set_setting("drop", {"spots": spots, "recv": viewer(request), "recv_name": person_name(request)})
    changed()
    return {"drop": drop_view(viewer(request)), "snapshot": snapshot(viewer(request))}


@app.post("/api/drop/item")
async def api_drop_item(request: Request, data: str = Form("{}"), photo: UploadFile = File(...)):
    """Something left in one of the spots: its photo, where, a note. The AI names it and finds its place in the
    background; then the one who puts things away is told."""
    try:
        d = json.loads(data or "{}")
    except ValueError:
        d = {}
    cfg = drop_cfg()
    spot = int(d["spot"]) if str(d.get("spot") or "").isdigit() else None
    sl = db.location(spot) if spot in cfg["spots"] else None
    if not sl or sl.get("deleted"):
        raise HTTPException(400, "Locul ăsta nu mai e printre cele alese. Deschide din nou ecranul.")
    cid = re.sub(r"[^\w-]", "", str(d.get("client_id") or ""))[:64]
    old = db.item_by_client(cid) if cid else None
    if old:   # sent again: the answer did not reach the phone
        return {"id": old["id"], "recv_name": cfg["recv_name"]}
    try:
        p, t = save_photo(await photo.read())
    except Exception:
        raise HTTPException(400, "Poza nu se poate citi. Mai fă una.")
    by = person_name(request) or "Cineva"
    note = " ".join(str(d.get("note") or "").split())[:200]
    item = {"location_id": spot, "name": DROP_NAME.format(by=by), "photo": p, "thumb": t, "qty": 1}
    if cid:
        item["client_id"] = cid
    if note:
        item["note"] = note
    iid = db.save_item(item, by=by)
    drops = drops_all()
    drops[str(iid)] = {"by": by, "by_id": viewer(request), "at": time.time(), "spot": spot, "note": note}
    db.set_setting("drops", drops)
    changed()
    later(drop_read(iid))
    return {"id": iid, "recv_name": cfg["recv_name"]}


async def drop_read(iid: int):
    """Names the thing from its photo and finds where it goes (the question asked for any new thing photographed),
    then tells the one who puts things away. Without the AI, or when it fails, the message goes anyway."""
    cfg = drop_cfg()
    try:
        it = db.item(iid)
        imgs = item_images(iid) if it and ai.available else []
        if imgs:
            first = it["name"]
            res = await identify_core(imgs, cfg["recv"])
            it = db.item(iid)
            if it:
                upd = {"id": iid}
                name = str(res.get("name") or "").strip()[:120]
                if name and it["name"] == first:   # not renamed meanwhile
                    upd["name"] = name
                if res.get("tags") and not it.get("tags"):
                    upd["tags"] = res["tags"][:300]
                if res.get("description") and not it.get("description"):
                    upd["description"] = str(res["description"])[:300]
                if res.get("kind") and not it.get("kind"):
                    upd["kind"], upd["extra"] = res["kind"], res.get("extra") or {}
                for k in ("size", "expires"):
                    if res.get(k) and not it.get(k):
                        upd[k] = res[k]
                if res.get("qty", 1) > 1 and (it.get("qty") or 1) == 1:   # 1.5.16: the pieces in the photo (3 batteries)
                    upd["qty"] = res["qty"]
                if len(upd) > 1:
                    db.save_item(upd, by="AI")
                alts = drop_alts(db.item(iid) or it, res, cfg)
                drops = drops_all()
                d = drops.get(str(iid))
                if d is not None:
                    d["alts"] = alts
                    if alts:
                        d["sugg"], d["why"] = alts[0]["to"], alts[0]["why"]
                    db.set_setting("drops", drops)
                changed()
    except Exception as e:   # the message goes anyway, with the name it has
        print("drop read:", iid, ai_mod.one_line(e), flush=True)
    await drop_notify(iid)


JOIN_NOT = ("medicament", "act", "roti", "aliment", kinds_mod.TASK)   # each keeps its own row: its boxes, its dates, a set


def drop_joins(a: dict, b: dict) -> bool:
    """1.5.16: two rows of the same kind of thing that may become one: neither is a medicine (its boxes, each with its
    date), a paper, a set of wheels or a jar, neither has boxes of its own, and no expiry date differs."""
    if any(x.get("kind") in JOIN_NOT or (x.get("extra") or {}).get("packs") for x in (a, b)):
        return False
    return (a.get("expires") or "") == (b.get("expires") or "")


def drop_how(it: dict, like: dict | None, same: bool) -> str:
    """What putting a thing left where `like` is does, unless asked: „back” (the AI saw that very thing, and there is one
    of it: it came back, only that row stays), „add” (more of the same: one row, the count adds up), else „apart”."""
    if not like:
        return "apart"
    one = lambda x: (x.get("qty") if x.get("qty") is not None else 1) == 1
    if same and one(like) and one(it):
        return "back"
    return "add" if drop_joins(it, like) else "apart"


def pcs(x: dict | None) -> str:
    return f" ×{x['qty']}" if x and (x.get("qty") or 0) > 1 else ""


def drop_alts(it: dict, res: dict, cfg: dict) -> list:
    """1.5.16: where a thing left may go, best first, at most 3. First where it already is (the AI saw that very thing:
    its place, and its other places when the same thing is kept in several), then where the same kind of thing is kept
    (the same batteries, the same screws, or the same name), then the places the AI proposes. Each with the thing of the
    same kind found there (like) and what putting it there does, unless asked (how)."""
    spots = set(cfg["spots"])
    locs, items, by_id = scope(cfg["recv"])   # what the one who puts it away sees
    seen = {l["id"] for l in locs}
    known = {i["id"]: i for i in items if i["id"] != it["id"] and i.get("location_id") in seen
             and i["location_id"] not in spots and i.get("kind") != kinds_mod.TASK}
    out = []

    def add(lid, like=None, same=False, why=""):
        l = by_id.get(lid)
        if not l or lid not in seen or lid in spots or l["kind"] == "car" or any(o["to"] == lid for o in out):
            return
        out.append({"to": lid, "like": like["id"] if like else None, "same": bool(same), "why": str(why or "")[:200],
                    "how": drop_how(it, like, same)})

    def places(x, same):   # the thing and its other places (the same thing kept in several)
        fam = [x] + [i for i in known.values() if x.get("grp") and i.get("grp") == x["grp"] and i["id"] != x["id"]]
        for y in fam:
            add(y["location_id"], y, same and y is x, f"Acolo ai „{y['name']}”{pcs(y)}.")

    if res.get("same_id") in known:
        places(known[res["same_id"]], True)
    for x in res.get("like_ids") or []:
        if x in known:
            places(known[x], False)
    name = _fold(it.get("name"))
    if name and not name.startswith("lasat de "):   # the same name, when the AI did not say it
        for x in known.values():
            if _fold(x["name"]) == name:
                places(x, False)
    for s in res.get("suggestions") or []:
        add(s.get("location_id"), None, False, s.get("reason"))
    return out[:3]


def drop_put(it: dict, lid: int, how: str = "apart", like_id=None, by: str = "") -> int:
    """1.5.16: a thing left goes where it belongs. Where the same kind of thing already is, one row stays: „back” (that
    very thing came back: its count stays, it is no longer out; the row made for it goes into the bin, 30 days) or
    „add” (more of it: the count adds up, the row made for it is merged in). Otherwise („apart”) it is moved there."""
    like = db.item(like_id) if like_id else None
    if how in ("back", "add") and like and not like.get("deleted") and like.get("location_id") == lid:
        upd = {"id": like["id"]}
        if how == "add":
            upd["qty"] = int(like.get("qty") or 0) + int(it.get("qty") or 1)
        elif like.get("out_note"):
            upd["out_note"] = ""
        if len(upd) > 1:
            db.save_item(upd, by=by)
        db.delete_item(it["id"], by=by, title=it["name"], space=space_of(it.get("location_id"), it), trash=how == "back")
        later(restock_check([like["id"]]))
        return like["id"]
    db.save_item({"id": it["id"], "location_id": lid, "out_note": ""}, by=by)
    return it["id"]


def place_short(lid, by_id) -> str:
    """„C-03 Sertarul 2 · Dulapul mare”: the place and what it is in (not the location)."""
    l = by_id.get(lid)
    if not l:
        return ""
    t = " ".join(x for x in ((l.get("code") or "") if l["kind"] != "site" else "", (l.get("theme") if l["kind"] == "box" else "") or l.get("name") or "") if x)
    par = by_id.get(l.get("parent_id"))
    return t + (f" · {par['name']}" if par and par.get("kind") != "site" and par.get("name") else "")


def drop_image(iid: int, it: dict) -> str:
    """A copy of the photo where Home Assistant shows it in the message (/media: sent only to its app, with its login)."""
    try:
        src = PHOTOS / Path(it.get("photo") or "").name
        if not it.get("photo") or not src.exists():
            return ""
        DROP_DIR.mkdir(parents=True, exist_ok=True)
        img = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
        img.thumbnail((1024, 1024))
        img.save(DROP_DIR / f"{iid}.jpg", "JPEG", quality=80)
        return "/media/local/" + (DROP_DIR / f"{iid}.jpg").relative_to(ai_mod.MEDIA_DIR).as_posix()
    except Exception as e:
        print("drop image:", repr(e), flush=True)
        return ""


async def drop_targets(cfg) -> list:
    """The phones of the one who puts things away: those chosen at „Mementouri pe telefon”, else the first of their own
    (as the reminders choose it the first time)."""
    targets = db.setting(targets_key(cfg["recv"])) or []
    if not targets and cfg["recv"]:
        try:
            targets = [p["service"] for p in await phones() if p["user_id"] == cfg["recv"]][:1]
        except Exception as e:
            print("drop phones:", repr(e), flush=True)
    return targets


async def drop_notify(iid: int):
    d, it = drops_all().get(str(iid)), db.item(iid)
    if not d or not drop_waiting(d, it):
        return
    cfg = drop_cfg()
    targets = await drop_targets(cfg)
    if not targets:
        print("drop: no phone to tell (choose one at „Mementouri pe telefon”)", flush=True)
        return
    by_id = {l["id"]: l for l in db.locations()}
    named = it["name"] != DROP_NAME.format(by=d.get("by") or "Cineva")
    title = f"{d.get('by') or 'Cineva'} a lăsat " + (f"„{it['name']}”{pcs(it)}" if named else "ceva")
    lines = [f"Acum: {place_short(d['spot'], by_id)}."]
    alts = [a for a in d.get("alts") or [] if a.get("to") in by_id] or \
        ([{"to": d["sugg"], "like": None, "how": "apart"}] if d.get("sugg") in by_id else [])
    top = alts[0] if alts else None
    like = db.item(top["like"]) if top and top.get("like") else None
    first = "L-am pus acolo"
    if top:
        where = place_short(top["to"], by_id)
        if like and top.get("how") == "back":   # 1.5.16: it looks like that very thing
            lines.append(f"E chiar „{like['name']}” din {where}?")
            first = "Da, pus la loc"
        elif like:   # where more of it is
            lines.append(f"Locul propus: {where}, unde ai deja „{like['name']}”{pcs(like)}.")
            if top.get("how") == "add":
                first = f"Pus acolo: ×{int(like.get('qty') or 0) + int(it.get('qty') or 1)} în total"
        else:
            lines.append(f"Locul propus: {where}.")
    also = [(a, db.item(a["like"])) for a in alts[1:] if a.get("like")]
    if also:
        lines.append("La fel ai și în: " + ", ".join(place_short(a["to"], by_id) + (f" (×{x['qty']})" if x and (x.get("qty") or 0) > 1 else "")
                                                   for a, x in also) + ".")
    if d.get("note"):
        lines.append(f"Notă: {d['note']}")
    actions = ([{"action": f"INV_PUS_{iid}", "title": first}] if top else []) + \
        [{"action": "URI", "title": "Aleg alt loc" if top else "Aleg locul", "uri": await app_url(f"#item/{iid}")}]
    more = {"actions": actions}
    img = drop_image(iid, it)
    if img:
        more["image"] = img
    ok = await send(targets, title, "\n".join(lines), f"#item/{iid}", tag=f"inventar-predare-{iid}", more=more)
    drops = drops_all()
    if ok and str(iid) in drops:
        drops[str(iid)]["sent"] = targets
        db.set_setting("drops", drops)


DROP_KEEP = 3600   # a thing left that was deleted is remembered this long: „Anulează” puts it back on the list


async def drops_check():
    """Things left that were put away (moved, from any screen) or deleted: off the list, their message off the phones.
    One deleted and brought back meanwhile („Anulează”, the bin) is on the list again."""
    drops, gone0 = drops_all(), db.setting("drops_gone") or {}
    now = time.time()
    back = {k: d for k, d in gone0.items() if str(k).isdigit() and k not in drops and drop_waiting(d, db.item(int(k)))}
    gone = {k: d for k, d in gone0.items() if k not in back and now - (d.get("gone") or 0) < DROP_KEEP}
    done = {k: d for k, d in drops.items() if not (str(k).isdigit() and drop_waiting(d, db.item(int(k))))}
    for k, d in done.items():
        it = db.item(int(k)) if str(k).isdigit() else None
        if it and it.get("deleted"):
            gone[k] = {**d, "gone": now}
    if gone != gone0:
        db.set_setting("drops_gone", gone)
    if not done and not back:
        return
    keep = {k: d for k, d in drops.items() if k not in done}
    keep.update({k: {x: v for x, v in d.items() if x != "gone"} for k, d in back.items()})
    db.set_setting("drops", keep)
    for k, d in done.items():
        try:
            (DROP_DIR / f"{k}.jpg").unlink(missing_ok=True)
        except OSError:
            pass
        for t in d.get("sent") or []:
            try:
                await ha_service("notify", t, {"message": "clear_notification", "data": {"tag": f"inventar-predare-{k}"}}, response=False)
            except Exception as e:
                print("drop clear:", t, repr(e), flush=True)
    if back:
        changed()


async def drops_loop():
    while True:
        try:
            await asyncio.wait_for(_drops_wake.wait(), 300)
        except asyncio.TimeoutError:
            pass
        _drops_wake.clear()
        await asyncio.sleep(1)
        try:
            await drops_check()
        except Exception as e:   # never kill the loop
            print("drops check:", repr(e), flush=True)


async def on_action(action: str, user_id: str):
    """„L-am pus acolo”, pressed on the message about a thing left: it goes to the place proposed (1.5.16: where that
    very thing or more of it is, as the message says: only that row stays)."""
    m = re.fullmatch(r"INV_PUS_(\d+)", action or "")
    if not m:
        return
    d, it = drops_all().get(m.group(1)), db.item(int(m.group(1)))
    to = db.location(d.get("sugg")) if d and d.get("sugg") else None
    if not d or not drop_waiting(d, it) or not to or to.get("deleted"):
        return
    name = next((p["name"] for p in db.profiles() if p["id"] == user_id), "")
    top = next((a for a in d.get("alts") or [] if a.get("to") == to["id"]), None) or {}
    drop_put(it, to["id"], top.get("how") or "apart", top.get("like"), by=name)   # 1.5.16: or with the same thing there
    changed()


def qr_data(code: str) -> str:
    mode = db.setting("qr_mode") or "tag"
    if mode == "code":
        return f"INV:{code}"
    base = db.setting("qr_base") or ""
    if mode == "ha" and base and _slug["v"]:
        return f"{base}/app/{_slug['v']}/cod/{code}"
    return tags_mod.TAG_URL + tags_mod.tag_of(code)


async def ha_address() -> str:
    """This Home Assistant's address from outside: the one set in Home Assistant, or Home Assistant Cloud's."""
    try:
        cfg = await ha_get("/api/config")
        if cfg.get("external_url"):
            return str(cfg["external_url"]).rstrip("/")
    except Exception:
        pass
    st = await tags_mod.call({"type": "cloud/status"})
    if st and st.get("remote_domain") and (st.get("prefs") or {}).get("remote_enabled", True):
        return "https://" + str(st["remote_domain"]).strip("/")
    return ""


@app.get("/api/qr")
async def api_qr_info():
    await app_path()
    base = db.setting("qr_base") or ""
    return {"mode": db.setting("qr_mode") or "tag", "base": base, "suggest": base or await ha_address(), "example": qr_data("C-01")}


@app.post("/api/qr")
async def api_qr_set(request: Request):
    d = await request.json()
    mode = d.get("mode") if d.get("mode") in QR_MODES else "tag"
    if mode == "ha":
        base = str(d.get("base") or "").strip().rstrip("/")
        if not re.fullmatch(r"https?://[A-Za-z0-9.-]+(:\d{1,5})?", base):
            raise HTTPException(400, "Scrie doar adresa, ca https://exemplu.ui.nabu.casa")
        db.set_setting("qr_base", base)
    db.set_setting("qr_mode", mode)
    return await api_qr_info()


def notify_key(r, pid=""):
    return f"{pid + '|' if pid else ''}{r['key']}|{r['level']}|{r['due']}"


def targets_key(pid):
    return f"notify_targets:{pid}" if pid else "notify_targets"


async def notify_run():
    """Everyone who chose phones gets what became urgent in the places they see, each reminder once per level
    (a month before, and when it is due)."""
    if not ai_mod.HA_TOKEN:
        return []
    sent = []
    for pid in ["", *(p["id"] for p in db.profiles())]:
        targets = db.setting(targets_key(pid)) or []
        if targets:
            sent += await notify_person(pid, targets)
    return sent


async def notify_person(pid, targets):
    locs, items, by_id, path, cond, site = ctx(pid)
    due = [r for r in rem_mod.compute(locs, items, dt.date.today(), path, cond)
           if r["notify"] and not db.was_notified(notify_key(r, pid))]
    things = [r for r in due if r["key"].startswith("exp:")]
    msgs = [(r["title"], r["text"], r["link"], [r]) for r in due if r not in things]  # cars, tires, frost: one each
    if len(things) > 2:
        gone = [r["title"] for r in things if r["level"] == "overdue"]
        soon = [r["title"] for r in things if r["level"] == "soon"]
        text = "; ".join(t for t in (("Au expirat: " + ", ".join(gone[:6]) + (" …" if len(gone) > 6 else "")) if gone else "",
                                      ("Expiră curând: " + ", ".join(soon[:6]) + (" …" if len(soon) > 6 else "")) if soon else "") if t)
        msgs.append((f"{len(things)} lucruri expiră", text, "", things))
    else:
        msgs += [(("A expirat: " if r["level"] == "overdue" else "Expiră: ") + r["title"], r["text"], r["link"], [r]) for r in things]
    sent = []
    for title, text, link, rs in msgs:
        if await send(targets, title, text, link, tag="inventar-" + (rs[0]["key"] if len(rs) == 1 else "expira")):
            for r in rs:
                db.mark_notified(notify_key(r, pid))
            sent.append({"title": title, "text": text})
    return sent


async def notify_loop():
    """Once a day, after NOTIFY_HOUR local time (and soon after a restart if that hour has passed)."""
    if not ai_mod.HA_TOKEN:
        return
    await asyncio.sleep(90)
    while True:
        try:
            now = dt.datetime.now()
            if now.hour >= NOTIFY_HOUR and db.setting("notify_last") != now.date().isoformat():
                db.set_setting("notify_last", now.date().isoformat())
                await notify_run()
        except Exception as e:  # never kill the loop
            print("notify loop error:", e, flush=True)
        await asyncio.sleep(600)


@app.get("/api/notify")
async def api_notify_get(request: Request):
    """Phones that can get reminders and the ones chosen. The first time someone opens the app from
    Home Assistant, their own phone is chosen, so reminders work without visiting the settings."""
    if not ai_mod.HA_TOKEN:
        return {"available": False, "phones": [], "targets": []}
    try:
        ph = await phones()
    except Exception as e:
        return {"available": False, "phones": [], "targets": db.setting(targets_key(viewer(request))) or [], "error": str(e)[:200]}
    pid = viewer(request)
    targets = db.setting(targets_key(pid))
    if targets is None:
        uid = ha_user_id(request)
        mine = [p["service"] for p in ph if uid and p["user_id"] == uid]
        if mine:
            targets = mine[:1]
            db.set_setting(targets_key(pid), targets)
    return {"available": True, "phones": ph, "targets": targets or [], "hour": NOTIFY_HOUR}


@app.post("/api/notify")
async def api_notify_set(request: Request):
    d = await request.json()
    targets = [t for t in d.get("targets", []) if isinstance(t, str) and re.fullmatch(r"mobile_app_[a-z0-9_]+", t)]
    db.set_setting(targets_key(viewer(request)), targets)
    return {"targets": targets}


@app.post("/api/notify/test")
async def api_notify_test(request: Request):
    d = await request.json()
    targets = [t for t in (d.get("targets") or db.setting(targets_key(viewer(request))) or [])
               if isinstance(t, str) and re.fullmatch(r"mobile_app_[a-z0-9_]+", t)]
    if not targets:
        raise HTTPException(400, "Alege întâi un telefon")
    ok = await send(targets, "Inventar", "Așa arată un memento: TÜV, schimbul de ulei, lucruri care expiră.", "", "inventar-test")
    if not ok:
        raise HTTPException(502, "Home Assistant n-a putut trimite notificarea")
    return {"sent": ok}


@app.post("/api/notify/run")
async def api_notify_run():
    return {"sent": await notify_run()}


# ---------------- labels & codes ----------------

CODE_RE = re.compile(r"^(?:INV:)?([A-Z]{1,3})-(\d{1,4})$", re.I)


@app.get("/api/code/{code:path}")
def api_code(code: str):
    """A scanned QR/NFC. Known → the place. Unknown but well-formed (pre-printed label) → offer a new box."""
    code = tags_mod.code_of(code) or code.strip()
    loc = db.location_by_code(code)
    if loc:
        return {"known": True, "location": loc}
    m = CODE_RE.match(code)
    if m:
        prefix = m.group(1).upper()
        site = next((l for l in db.locations() if l["kind"] == "site" and (l["code"] or "").upper() == prefix), None)
        return {"known": False, "code": f"{prefix}-{int(m.group(2)):02d}", "site_id": site["id"] if site else None}
    raise HTTPException(404, "Cod necunoscut")


SITE_COLORS = {"C": "#6B3FA0", "K": "#0F6E61", "H": "#24527A"}

# A4 label sheets: name, columns, rows, label width and height, gaps between labels (mm). The labels are centred
# on the sheet; a printer that shifts the page is corrected with dx/dy, gaps that differ with gx/gy.
# All of these work in an inkjet printer; "cut" sheets get cutting lines.
LABEL_COPIES = 5   # 1.5.11: at most 5 of each label, on the roll and on the A4 sheet
LABEL_FORMATS = {
    "70x37": ("TopStick 8706, Herma 4453 · 70 × 37 mm · 24 pe foaie", 3, 8, 70, 37, 0, 0),
    "105x74": ("Avery Zweckform 3427 și altele · 105 × 74 mm · 8 pe foaie", 2, 4, 105, 74, 0, 0),
    "99x42": ("Avery Zweckform J4776, folie pentru afară · 99,1 × 42,3 mm · 12 pe foaie", 2, 6, 99.1, 42.3, 2.5, 0),
    "70x36": ("Avery Zweckform 3475, 3490 · 70 × 36 mm · 24 pe foaie", 3, 8, 70, 36, 0, 0),
    "63x38": ("Avery Zweckform J8160 · 63,5 × 38,1 mm · 21 pe foaie", 3, 7, 63.5, 38.1, 2.5, 0),
    "105x48": ("105 × 48 mm · 12 pe foaie", 2, 6, 105, 48, 0, 0),
    "cut": ("Foaie A4 întreagă (hârtie sau folie J4775), tai la 90 × 65 mm · 8 pe foaie", 2, 4, 90, 65, 6, 4),
    "custom": ("Alt format (îl scrii tu)", 3, 8, 70, 37, 0, 0),
}
EDGE = 4.0  # an inkjet printer leaves about 3 mm of the sheet's border blank; the text and the QR stay inside 4 mm


def _mm(v, default, lo=-30.0, hi=30.0):
    try:
        return max(lo, min(hi, float(str(v).replace(",", "."))))
    except (TypeError, ValueError):
        return default


def _qr_svg(data):
    """An inline QR that scales to the box it is put in, with sharp edges when printed."""
    qr = segno.make(data, error="m")
    n = qr.symbol_size(scale=1, border=1)[0]
    svg = qr.svg_inline(scale=1, border=1, dark="#000")
    return svg.replace(f'width="{n}" height="{n}"', f'viewBox="0 0 {n} {n}" shape-rendering="crispEdges"', 1)


def _label(code, title, sub, color, w, h, pads):
    """One label, sized to its sheet: the QR on the left, the code big, then the theme and the place.
    pads = top, right, bottom, left (mm): bigger where the label touches the edge of the sheet."""
    esc = html_mod.escape
    pt, pr, pb, pl = pads
    iw, ih = w - pl - pr, h - pt - pb
    q = max(8.0, min(ih, iw * 0.48))
    tw = iw - q - 2.5 - 3.0  # 3 mm: the colour accent beside the text
    big = max(3.0, min(ih * 0.34, tw / (0.7 * max(len(code), 4))))
    svg = _qr_svg(qr_data(code))
    small = ih < 22
    return (f'<div class="l" style="--c:{color};padding:{pt:.1f}mm {pr:.1f}mm {pb:.1f}mm {pl:.1f}mm">'
            f'<div class="q" style="width:{q:.1f}mm;height:{q:.1f}mm">{svg}</div>'
            f'<div class="t"><b style="font-size:{big:.1f}mm">{esc(code)}</b>'
            + ("" if small or not (title or sub) else
               f'<span style="font-size:{max(2.4, big * 0.4):.1f}mm">{esc(title)}</span>'
               f'<small style="font-size:{max(2.1, big * 0.28):.1f}mm">{esc(sub)}</small>')
            + '</div></div>')


DOC_WORDS = {"factura": "facturi", "bon": "bonuri", "contract": "contracte", "asigurare": "asigurări", "talon": "talon",
             "carte": "cartea mașinii", "scrisoare": "scrisori", "banca": "bancă", "taxe": "taxe", "salariu": "salariu",
             "medical": "acte medicale", "oficial": "acte oficiale", "garantie": "garanții"}


def folder_inside(l, locs, items):
    """The same words as the app's label: the folder's sections, else the kinds of papers in it, else a few names."""
    kids = [k for k in locs if k.get("parent_id") == l["id"]]
    if kids:
        names = [k.get("theme") or k["name"] for k in kids]
        return ", ".join(names[:4]) + ("…" if len(names) > 4 else "")
    ids, todo = {l["id"]}, [l["id"]]
    while todo:
        pid = todo.pop()
        for k in locs:
            if k.get("parent_id") == pid and k["id"] not in ids:
                ids.add(k["id"]); todo.append(k["id"])
    its = [i for i in items if i.get("location_id") in ids]
    words = []
    for i in its:
        w = DOC_WORDS.get((i.get("extra") or {}).get("doctype"))
        if w and w not in words:
            words.append(w)
    return ", ".join(words[:4]) if words else ", ".join(i["name"] for i in its[:3])


@app.get("/labels", response_class=HTMLResponse)
def labels(request: Request, ids: str = "", new: int = 0, prefix: str = "", fmt: str = "", start: int = 1,
           dx: str = "", dy: str = "", gx: str = "", gy: str = "", test: int = 0, codes: str = "", n: int = 1):
    """Printable label sheets. ?ids=1,2 → those places; ?new=24&prefix=K → fresh, unused codes;
    ?codes=K-07,K-08 → exactly these new codes (the app chose them, the same as on the label printer).
    fmt = the sheet, start = the first free label on a sheet already begun, test=1 → only the outlines,
    n = how many of each label (1-5), side by side."""
    fmt = fmt if fmt in LABEL_FORMATS else (db.setting("labels_fmt") or "70x37")
    if fmt not in LABEL_FORMATS:
        fmt = "70x37"
    name, cols, rows, w, h, gx0, gy0 = LABEL_FORMATS[fmt]
    q = request.query_params
    saved = db.setting(f"labels_adjust:{fmt}") or {}
    adj = {k: _mm(v, saved.get(k, d)) for k, v, d in (("dx", dx, 0.0), ("dy", dy, 0.0), ("gx", gx, gx0), ("gy", gy, gy0))}
    if fmt == "custom":
        cols = int(_mm(q.get("cols"), saved.get("cols", cols), 1, 10))
        rows = int(_mm(q.get("rows"), saved.get("rows", rows), 1, 20))
        w = _mm(q.get("w"), saved.get("w", w), 15, 210)
        h = _mm(q.get("h"), saved.get("h", h), 10, 297)
        adj.update(cols=cols, rows=rows, w=w, h=h)
        name = f"{w:g} × {h:g} mm · {cols * rows} pe foaie"
    # a gap or a size that does not fit on A4 is shrunk so the sheet stays printable
    adj["gx"] = max(0.0, min(adj["gx"], (210 - cols * w) / max(cols - 1, 1))) if cols > 1 else 0.0
    adj["gy"] = max(0.0, min(adj["gy"], (297 - rows * h) / max(rows - 1, 1))) if rows > 1 else 0.0
    if cols * w > 210 or rows * h > 297:
        raise HTTPException(400, "Etichetele nu încap pe o foaie A4: verifică lățimea, înălțimea și numărul lor")
    if dx or dy or gx or gy or q.get("fmt"):
        db.set_setting("labels_fmt", fmt)
        db.set_setting(f"labels_adjust:{fmt}", adj)
    locs, _items, by_id = scope(viewer(request))
    cells = []
    if codes:
        sites_by_code = {(l["code"] or "").upper(): l["name"] for l in db.locations() if l["kind"] == "site"}
        for c in codes.split(",")[:200]:
            if c.strip().upper() == tags_mod.DROP:   # 1.5.15
                cells.append((tags_mod.DROP, DROP_TITLE, DROP_SUB, "#14181C"))
                continue
            m = CODE_RE.match(c.strip())
            if m:
                p = m.group(1).upper()
                cells.append((f"{p}-{int(m.group(2)):02d}", "", sites_by_code.get(p, ""), SITE_COLORS.get(p, "#14181C")))
    elif new and prefix:
        prefix = re.sub(r"[^A-Z]", "", prefix.upper())[:3] or "X"
        used = {(l["code"] or "").upper() for l in db.locations()}
        site_name = next((l["name"] for l in db.locations() if l["kind"] == "site" and (l["code"] or "").upper() == prefix), "")
        n, made = 1, 0
        while made < min(new, 200):
            code = f"{prefix}-{n:02d}"
            if code not in used:
                cells.append((code, "", site_name, SITE_COLORS.get(prefix, "#14181C")))
                made += 1
            n += 1
    else:
        want = {int(x) for x in ids.split(",") if x.isdigit()}
        for l in locs:
            if not l.get("code") or l["kind"] == "site" or (want and l["id"] not in want):
                continue
            site = db.site_of(l["id"], by_id) or {}
            title = l["theme"] or l["name"]
            sub = db.path_of(l["parent_id"], by_id)
            if l["kind"] == "folder":   # 1.5.1: a folder's label says what is in it
                inside = folder_inside(l, locs, _items)
                title = f"{title}: {inside}" if inside else title
            addr = db.addr_of(l, by_id)
            if addr:   # 1.5.8: a level or a bay of a lettered rack: its address big, the rack and the location under it
                auto = re.fullmatch(r"(?:Raftul|Sertarul|Nivelul|Deschiderea) \d+", l["name"] or "")
                title = addr if auto else f"{addr} {title}"
                rack = db.rack_of(l, by_id)[0] or {}
                sub = " · ".join(x for x in (rack.get("name"), site.get("name")) if x)
            cells.append((l["code"], title, sub,
                          SITE_COLORS.get((site.get("code") or "").upper(), "#14181C")))
    n = max(1, min(int(n or 1), LABEL_COPIES))
    kinds = len(cells)
    cells = [c for c in cells for _ in range(n)][:1000]
    per = cols * rows
    start = max(1, min(int(start or 1), per))
    left = (210 - cols * w - (cols - 1) * adj["gx"]) / 2 + adj["dx"]
    top = (297 - rows * h - (rows - 1) * adj["gy"]) / 2 + adj["dy"]
    slots = [None] * (start - 1) + cells if not test else list(range(per))
    sheets = []
    for p0 in range(0, max(len(slots), 1), per):
        boxes = []
        for i, c in enumerate(slots[p0:p0 + per]):
            r, k = divmod(i, cols)
            x, y = left + k * (w + adj["gx"]), top + r * (h + adj["gy"])
            pos = f"left:{x:.2f}mm;top:{y:.2f}mm;width:{w}mm;height:{h}mm"
            if test:
                boxes.append(f'<div class="cell test" style="{pos}">{i + 1}</div>')
            elif c is None:
                boxes.append(f'<div class="cell used" style="{pos}"></div>')
            else:
                pad = max(2.0, min(4.0, h * 0.08))
                pads = (max(pad, EDGE - y), max(pad, EDGE - (210 - x - w)), max(pad, EDGE - (297 - y - h)), max(pad, EDGE - x))
                boxes.append(f'<div class="cell{" cut" if fmt == "cut" else ""}" style="{pos}">{_label(*c, w, h, pads)}</div>')
        sheets.append(f'<div class="sheet">{"".join(boxes)}</div>')
    opts = "".join(f'<option value="{k}"{" selected" if k == fmt else ""}>{html_mod.escape(v[0])}</option>'
                   for k, v in LABEL_FORMATS.items())
    keep = "".join(f'<input type=hidden name="{k}" value="{html_mod.escape(str(v))}">'
                   for k, v in (("ids", ids), ("new", new or ""), ("prefix", prefix), ("codes", codes),
                                ("p", request.query_params.get("p", ""))) if v)
    count = len(cells)
    copies = "".join(f'<option value={k}{" selected" if k == n else ""}>{k}</option>' for k in range(1, LABEL_COPIES + 1))
    custom = "" if fmt != "custom" else (
        f'<label>Coloane<input type=number name=cols min=1 max=10 value={cols}></label>'
        f'<label>Rânduri<input type=number name=rows min=1 max=20 value={rows}></label>'
        f'<label>Lățime (mm)<input type=number step=.1 name=w value="{w:g}"></label>'
        f'<label>Înălțime (mm)<input type=number step=.1 name=h value="{h:g}"></label>')
    return f"""<!doctype html><html lang=ro><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>Etichete</title>
<style>
@page{{size:A4;margin:0}}
*{{box-sizing:border-box}}body{{margin:0;font-family:Inter,system-ui,sans-serif;color:#14181C;-webkit-print-color-adjust:exact;print-color-adjust:exact}}
.sheet{{width:210mm;height:297mm;position:relative;overflow:hidden;background:#fff;break-after:page}}
.cell{{position:absolute;overflow:hidden}}.cell.test{{outline:.3mm solid #0F6E61;display:flex;align-items:center;justify-content:center;font-size:8mm;color:#0F6E61}}
.cell.cut{{outline:.2mm dashed #999}}
.l{{display:flex;align-items:center;gap:2.5mm;height:100%}}
.q{{flex:none}}.q svg{{width:100%;height:100%;display:block}}
.t{{display:flex;flex-direction:column;min-width:0;line-height:1.05;border-left:1.2mm solid var(--c);padding-left:1.8mm}}
.t b{{font-weight:800;letter-spacing:-.02em;white-space:nowrap}}.t span{{margin-top:1mm;font-weight:600;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}}
.t small{{color:#555;margin-top:.8mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.bar{{display:flex;flex-wrap:wrap;gap:10px;align-items:end;padding:12px;background:#F5F6F3;border-bottom:1px solid #DADDD6;position:sticky;top:0;z-index:2}}
.bar label{{display:flex;flex-direction:column;font-size:12px;font-weight:600;color:#5B636B;gap:3px}}
.bar input,.bar select,.bar button{{font:inherit;font-size:14px;padding:8px;border:1px solid #DADDD6;border-radius:10px;background:#fff}}
.bar input[type=number]{{width:72px}}.bar button.p{{background:#0F6E61;color:#fff;border-color:#0F6E61;font-weight:700}}
.hint{{font-size:12px;color:#5B636B;padding:0 12px 10px;background:#F5F6F3}}
@media screen{{body{{background:#cfd3cc}}.sheet{{margin:16px auto;box-shadow:0 6px 30px #0003}}.cell.used{{background:repeating-linear-gradient(45deg,#eee 0 4px,#fff 4px 8px)}}}}
@media screen and (max-width:860px){{.sheet{{zoom:.46}}}}
@media print{{.bar,.hint{{display:none}}}}
</style>
<form class=bar>{keep}
<label>Foaia<select name=fmt onchange="this.form.submit()">{opts}</select></label>
{custom}<label>Încep de la eticheta nr.<input type=number name=start min=1 max={per} value={start}></label>
<label>Bucăți din fiecare<select name=n onchange="this.form.submit()">{copies}</select></label>
<label>Mută stânga/dreapta (mm)<input type=number step=.5 name=dx value="{adj['dx']:g}"></label>
<label>Mută sus/jos (mm)<input type=number step=.5 name=dy value="{adj['dy']:g}"></label>
<label>Spațiu între coloane<input type=number step=.5 name=gx value="{adj['gx']:g}"></label>
<label>Spațiu între rânduri<input type=number step=.5 name=gy value="{adj['gy']:g}"></label>
<label><span>&nbsp;</span><button>Aplică</button></label>
<label><span>&nbsp;</span><button type=submit name=test value=1>Foaie de probă</button></label>
<label><span>&nbsp;</span><button type=button class=p onclick=print()>Tipărește</button></label>
</form>
<div class=hint>{count} etichete{f" ({kinds} × {n})" if n > 1 else ""} · {html_mod.escape(name)}. La tipărire alege scara 100% („Dimensiune reală”) și fără margini.
Pe marginea foii textul și codul stau la 4 mm de margine, cât lasă albă o imprimantă cu cerneală.
Foaia de probă o tipărești pe hârtie simplă și o ții peste foaia de etichete, în fața unei lumini: dacă nu se potrivesc, mută cu câțiva mm.
Când ai început deja o foaie, alege numărul primei etichete libere.</div>
{''.join(sheets) if (cells or test) else '<p style="padding:20px">Nicio cutie cu cod. Alege mai sus câte etichete goale vrei.</p>'}
<form class=bar style="position:static"><input type=hidden name=fmt value="{fmt}">
<label>Etichete goale, pentru cutii noi<input type=number name=new min=1 max=200 value="{per}"></label>
<label>Pentru<select name=prefix><option value=C>Casă (C)</option><option value=K>Keller (K)</option><option value=H>Hală (H)</option></select></label>
<label><span>&nbsp;</span><button>Fă etichetele</button></label></form></html>"""


@app.get("/insurance", response_class=HTMLResponse)
def insurance(request: Request):
    """Printable list for the household insurance: everything with its value, per place."""
    snap = snapshot(viewer(request))
    sites = {l["id"]: l for l in snap["locations"] if l["kind"] == "site"}
    groups: dict = {}
    for it in snap["items"]:
        if it.get("kind") != kinds_mod.TASK:
            groups.setdefault(it["site_id"], []).append(it)
    def money(v):
        return f"{v:,.2f} €".replace(",", " ").replace(".", ",") if v else "–"
    total, parts = 0.0, []
    esc = lambda t: (str(t or "")).replace("&", "&amp;").replace("<", "&lt;")
    for sid, its in groups.items():
        rows, sub = [], 0.0
        for it in sorted(its, key=lambda i: -(i.get("price") or 0)):
            v = (it.get("price") or 0) * (it.get("qty") or 1)
            sub += v
            img = f'<img src="photos/{esc(it["thumb"])}">' if it.get("thumb") else ""
            rows.append(f"<tr><td>{img}</td><td><b>{esc(it['name'])}</b><br><small>{esc(it['path'])}</small></td>"
                        f"<td>{it.get('qty') or 1}</td><td>{esc('.'.join(reversed((it.get('bought') or '').split('-'))))}<br><small>{esc(it.get('shop'))}</small></td>"
                        f"<td>{'bon ✓' if it.get('receipt') else ''}</td><td class=r>{money(v)}</td></tr>")
        total += sub
        name = sites.get(sid, {}).get("name", "Fără loc")
        parts.append(f"<h2>{esc(name)} <small>({len(its)} obiecte, {money(sub)})</small></h2><table>{''.join(rows)}</table>")
    today = dt.date.today().strftime("%d.%m.%Y")
    return f"""<!doctype html><meta charset=utf-8><title>Listă pentru asigurare</title>
<style>body{{font-family:Inter,system-ui,sans-serif;margin:12mm;color:#14181C}}table{{width:100%;border-collapse:collapse}}
td{{border-bottom:1px solid #ddd;padding:4px 6px;vertical-align:top;font-size:11pt}}img{{width:44px;height:44px;object-fit:cover;border-radius:6px}}
.r{{text-align:right;white-space:nowrap}}small{{color:#5B636B}}h2{{margin-top:8mm}}@media print{{button{{display:none}}}}</style>
<button onclick=print()>Tipărește</button>
<h1>Listă pentru asigurare</h1><p>Inventar la {today}. Valoare totală cunoscută: <b>{money(total)}</b>.
Obiectele fără preț apar cu „–”: adaugă prețul sau o poză la bon în aplicație.</p>{''.join(parts) or 'Nimic încă.'}"""


# ---------------- products by their barcode ----------------

UA = {"User-Agent": "Inventar-HomeAssistant-App/1.1 (home inventory)"}
_OFF_FIELDS = ("fields=product_name,product_name_ro,product_name_de,product_name_en,brands,image_front_small_url,image_small_url,"
               "quantity,generic_name,generic_name_ro,generic_name_de,generic_name_en")
# "label|the database's address|the product's page there" (the page is optional): first answer wins
BARCODE_SOURCES = [x for x in os.environ.get("BARCODE_SOURCES", "").split(",") if x] or [
    f"Open Food Facts|https://world.openfoodfacts.org/api/v2/product/{{code}}.json?{_OFF_FIELDS}|https://world.openfoodfacts.org/product/{{code}}",
    f"Open Products Facts|https://world.openproductsfacts.org/api/v2/product/{{code}}.json?{_OFF_FIELDS}|https://world.openproductsfacts.org/product/{{code}}",
    f"Open Beauty Facts|https://world.openbeautyfacts.org/api/v2/product/{{code}}.json?{_OFF_FIELDS}|https://world.openbeautyfacts.org/product/{{code}}",
    "UPCitemdb|https://api.upcitemdb.com/prod/trial/lookup?upc={code}|https://www.upcitemdb.com/upc/{code}",
]
TEST_IMAGE_HOSTS = tuple(x for x in os.environ.get("BARCODE_IMAGE_HOSTS", "").split(",") if x)   # tests only


def _short(t, n=80):
    t = " ".join(str(t or "").split())
    return t if len(t) <= n else t[:n].rsplit(" ", 1)[0] + "…"


def _product(j):
    """(name, brand, image, info) from an Open … Facts or UPCitemdb answer, or None. info: what it is, its size, model."""
    if isinstance(j.get("product"), dict) and j.get("status") in (1, "success_found", "product_found"):
        p = j["product"]
        name = p.get("product_name_ro") or p.get("product_name_de") or p.get("product_name") or p.get("product_name_en") or ""
        what = p.get("generic_name_ro") or p.get("generic_name_de") or p.get("generic_name") or p.get("generic_name_en") or ""
        info = " · ".join(x for x in (_short(what, 60), _short(p.get("quantity"), 30)) if x and x.lower() not in name.lower())
        return (name.strip(), (p.get("brands") or "").split(",")[0].strip(),
                p.get("image_front_small_url") or p.get("image_small_url") or "", info) if name.strip() else None
    if isinstance(j.get("items"), list) and j["items"]:
        p = j["items"][0]
        title = (p.get("title") or "").strip()
        cat = (p.get("category") or "").split(">")[-1].strip()
        model = str(p.get("model") or "").strip()
        info = " · ".join(x for x in (_short(cat, 40), f"model {_short(model, 30)}" if model and model.lower() not in title.lower() else "",
                                       _short(p.get("size"), 30)) if x)
        imgs = [u for u in (p.get("images") or []) if isinstance(u, str) and u.startswith(("https://", "http://"))]
        return (title, (p.get("brand") or "").strip(), imgs[0] if imgs else "", info) if title else None
    return None


def _public_host(host: str) -> bool:
    """An address on the internet, never one in the house (a product database could name any address)."""
    try:
        ips = {ipaddress.ip_address(i[4][0]) for i in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)}
    except (OSError, ValueError):
        return False
    return bool(ips) and all(ip.is_global for ip in ips)


async def fetch_image(url: str) -> bytes | None:
    """A product's picture from the web, checked at every step: https, a public address, really an image, under 5 MB."""
    for _ in range(4):   # the address and up to three redirects, each checked again
        try:
            u = httpx.URL(url)
        except Exception:
            return None
        if not (TEST_IMAGE_HOSTS and u.host in TEST_IMAGE_HOSTS):
            if u.scheme != "https" or not u.host or not await asyncio.to_thread(_public_host, u.host):
                return None
        try:
            async with httpx.AsyncClient(timeout=8, headers=UA, follow_redirects=False) as c:
                async with c.stream("GET", u) as r:
                    if r.is_redirect and r.headers.get("location"):
                        url = str(u.join(r.headers["location"])); continue
                    if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/"):
                        return None
                    data = b""
                    async for chunk in r.aiter_bytes():
                        data += chunk
                        if len(data) > 5_000_000:
                            return None
            Image.open(io.BytesIO(data)).verify()
            return data
        except Exception as e:
            print("product image", ai_mod.one_line(e), flush=True)
            return None
    return None


async def lookup_barcode(code):
    """Public product databases, first answer wins; remembered, and a code nobody knows is asked again after a week."""
    if re.fullmatch(r"4150\d{9}", code):   # 1.5.2: a German pharmacy number (PZN): in no public product database
        return None
    known = db.barcode(code)
    if known and (known["name"] or time.time() - known["at"] < 86400):   # unknown: asked again the next day
        return known if known["name"] else None
    async with httpx.AsyncClient(timeout=6, headers=UA, follow_redirects=True) as c:
        for src in BARCODE_SOURCES:
            label, url, page = (src.split("|", 2) + [""])[:3]
            try:
                r = await c.get(url.format(code=code))
                if r.status_code not in (200, 404):
                    print("barcode", label, r.status_code, flush=True)
                if r.status_code == 200:
                    got = _product(r.json())
                    if got:
                        name, brand, image, info = got
                        db.save_barcode(code, name, brand, image, label, info, page.format(code=code) if page else "")
                        return db.barcode(code)
            except (httpx.HTTPError, ValueError) as e:
                print("barcode", label, e, flush=True)
    db.save_barcode(code, "", "", "", "")
    return None


@app.get("/api/barcode/{code}")
async def api_barcode(code: str, request: Request):
    """A product's barcode: whether the inventory already has it, and what product it is."""
    code = re.sub(r"\D", "", code)
    if not 8 <= len(code) <= 14:
        raise HTTPException(400, "Codul de bare are între 8 și 14 cifre")
    locs, items, by_id = scope(viewer(request))
    have = [{"id": i["id"], "name": i["name"], "location_id": i["location_id"],
             "path": db.path_of(i["location_id"], by_id) if i["location_id"] else ""} for i in items if i.get("ean") == code]
    prod = await lookup_barcode(code)
    return {"code": code, "have": have,
            "product": {k: prod.get(k) or "" for k in ("name", "brand", "image", "source", "info", "link")} if prod else None}


_img_cache: dict = {}


@app.get("/api/barcode/{code}/image")
async def api_barcode_image(code: str):
    """The product's picture, through the app: the phone talks only to Home Assistant, and an http picture still shows."""
    prod = db.barcode(re.sub(r"\D", "", code))
    url = (prod or {}).get("image") or ""
    if url not in _img_cache:
        raw = await fetch_image(url) if url else None
        if not raw:
            raise HTTPException(404, "Fără poză")
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
        img.thumbnail((480, 480))
        b = io.BytesIO(); img.save(b, "JPEG", quality=80)
        if len(_img_cache) > 40:
            _img_cache.clear()
        _img_cache[url] = b.getvalue()
    return Response(_img_cache[url], media_type="image/jpeg", headers={"Cache-Control": "max-age=86400"})


async def photo_from_barcode(iid, code):
    """The product's picture becomes the thing's photo (its first one, or one more), when the database has a picture."""
    prod = db.barcode(code)
    raw = await fetch_image(prod["image"]) if prod and prod.get("image") else None
    if raw:
        try:
            big, small = save_photo(raw)
            if db.add_photo(iid, big, small) is not None:
                changed()
        except Exception as e:
            print("barcode photo", e, flush=True)


@app.post("/api/items/{iid}/product")
async def api_item_product(iid: int, request: Request):
    """Something already in the inventory, its barcode scanned and the product confirmed („Da”): the code, the product's
    description added to its own, and the product's picture."""
    d = await request.json()
    code = re.sub(r"\D", "", str(d.get("code") or ""))
    it = db.item(iid)
    if not it:
        raise HTTPException(404, "Obiectul nu există")
    if not 8 <= len(code) <= 14:
        raise HTTPException(400, "Codul de bare are între 8 și 14 cifre")
    await lookup_barcode(code)
    upd = {"id": iid, "ean": code}
    old, add = (it.get("description") or "").strip(), " ".join(str(d.get("description") or "").split())[:200]
    if add and add.lower() not in old.lower():
        upd["description"] = (old + " · " + add if old else add)[:400]
    db.save_item(upd, by=who(request))
    if d.get("photo"):
        await photo_from_barcode(iid, code)
    changed()
    return {"item": db.item(iid)}


@app.get("/export.csv")
def export_csv(request: Request):
    """Everything as a table (Excel, LibreOffice): a copy outside the app, or for the insurance."""
    snap = snapshot(viewer(request))
    by_id = {l["id"]: l for l in snap["locations"]}
    out = io.StringIO()
    w = csv.writer(out, delimiter=";")
    w.writerow(["nume", "cantitate", "loc", "cod cutie", "etichete", "descriere", "tip", "stare", "al cui", "mărime",
                "expiră", "de ținut minte", "cod de bare", "preț", "cumpărat", "magazin", "garanție până", "scos la", "poze"])
    for it in sorted(snap["items"], key=lambda i: (i["path"], i["name"])):
        box = by_id.get(it["location_id"]) or {}
        w.writerow([it["name"], it["qty"], it["path"], box.get("code") or "", it["tags"], it["description"],
                    (snap["kinds"].get(it.get("kind")) or {}).get("label", ""),
                    " · ".join(v for v in (it.get("cond") or "", it.get("cond_note") or "") if v), it.get("owner") or "",
                    it.get("size") or "", it.get("expires") or "", it.get("note") or "", it.get("ean") or "",
                    str(it.get("price") or "").replace(".", ","), it.get("bought") or "", it.get("shop") or "",
                    it.get("warranty_until") or "", it.get("out_note") or "", 1 + len(it.get("photos") or []) if it.get("photo") else 0])
    name = f"inventar-{dt.date.today().isoformat()}.csv"
    return Response("\ufeff" + out.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---------------- files & PWA ----------------

# ---------------- label printer through Home Assistant (NIIMBOT integration from the Marketplace, formerly HACS) ----------------
# The app draws the label itself (the same picture as over Bluetooth); Home Assistant only sends it to the printer.

_niimbot = {"t": 0.0, "ok": False}
PNG_RE = re.compile(r"^data:image/png;base64,([A-Za-z0-9+/=]+)$")


async def niimbot_in_ha() -> bool:
    # a "yes" holds a minute; a "no" only 10 s, so a freshly installed integration is seen at once
    if time.time() - _niimbot["t"] < (60 if _niimbot["ok"] else 10):
        return _niimbot["ok"]
    try:
        ok = any(s.get("domain") == "niimbot" and "print" in (s.get("services") or {}) for s in await ha_get("/api/services"))
    except Exception:
        ok = False
    _niimbot.update(t=time.time(), ok=ok)
    return ok


@app.get("/api/print")
async def api_print_state():
    return {"ha": await niimbot_in_ha()}


@app.post("/api/print/ha")
async def api_print_ha(request: Request):
    d = await request.json()
    m = PNG_RE.match(str(d.get("png") or ""))
    if not m:
        raise HTTPException(400, "Eticheta lipsește")
    raw = base64.b64decode(m.group(1))
    try:
        with Image.open(io.BytesIO(raw)) as img:
            w, h = img.size
            img.verify()
    except Exception:
        raise HTTPException(400, "Eticheta nu e o imagine")
    if len(raw) > 2_000_000 or not (10 <= w <= 1600 and 10 <= h <= 1600):
        raise HTTPException(400, "Eticheta are o mărime greșită")
    if not await niimbot_in_ha():
        raise HTTPException(409, "În Home Assistant nu e instalată integrarea Niimbot (din Marketplace).")
    data = {"payload": [{"type": "dlimg", "x": 0, "y": 0, "url": m.group(0), "xsize": w, "ysize": h, "mode": "fill"}],
            "width": w, "height": h}
    density, copies = d.get("density"), d.get("copies")
    if isinstance(density, int) and 1 <= density <= 5:
        data["density"] = density
    if isinstance(copies, int) and 1 < copies <= LABEL_COPIES:
        data["copies"] = copies
    try:
        await ha_service("niimbot", "print", data, response=False)
    except httpx.HTTPStatusError as e:
        if e.response.status_code in (400, 404) and "not found" in e.response.text.lower():
            _niimbot.update(t=0.0, ok=False)   # removed meanwhile: look again next time
            raise HTTPException(409, "În Home Assistant nu e instalată integrarea Niimbot (din Marketplace).")
        raise HTTPException(502, f"Home Assistant nu a tipărit: {e.response.text[:200]}")
    except Exception as e:
        raise HTTPException(502, f"Imprimanta nu a răspuns: {e}")
    return {"ok": True}


@app.get("/photos/{name}")
def photo(name: str):
    p = PHOTOS / Path(name).name
    if not p.exists():
        raise HTTPException(404)
    return FileResponse(p, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.get("/sw.js")
def sw():
    return FileResponse(STATIC / "sw.js", media_type="application/javascript", headers={"Cache-Control": "no-cache"})


def _index_html() -> str:
    page = (STATIC / "index.html").read_text(encoding="utf-8")
    for n in ("style.css", "holo.css", "app.js", "print.js", "holo.js"):
        page = page.replace(f'"{n}"', f'"{n}?v={ASSET_V}"')
    return page.replace("<head>", f'<head>\n<meta name="app-v" content="{ASSET_V}">', 1)


@app.get("/")
@app.get("/index.html")
def index():
    return HTMLResponse(_index_html(), headers={"Cache-Control": "no-cache"})


class AppFiles(StaticFiles):
    """The app's files: the browser asks the server each time (a cheap 304 when nothing changed), so an update
    is seen at once instead of hours later, when the browser's own guess of how long to keep them runs out."""

    async def get_response(self, path, scope):
        r = await super().get_response(path, scope)
        r.headers.setdefault("Cache-Control", "no-cache")
        return r


app.mount("/", AppFiles(directory=STATIC), name="static")


@app.exception_handler(Exception)
async def err(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=500)
