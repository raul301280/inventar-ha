"""Inventar – home storage inventory. FastAPI backend + static PWA."""
import asyncio
import datetime as dt
import io
import json
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from email.header import decode_header, make_header
from pathlib import Path

import httpx
import segno
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps

from . import ai as ai_mod
from . import already as already_mod
from . import kinds as kinds_mod
from . import phone
from . import reminders as rem_mod
from . import seasons as seasons_mod
from .db import DB

DATA = Path(os.environ.get("DATA_DIR", "/data"))
PHOTOS = DATA / "photos"
PHOTOS.mkdir(parents=True, exist_ok=True)
STATIC = Path(__file__).parent / "static"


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
    gemini_model=OPT.get("gemini_model", "gemini-2.5-flash"),
)
JARVIS_TODO = OPT.get("jarvis_todo", "todo.unde_sunt_lucrurile")
SHOP_LISTS = OPT.get("liste_cumparaturi", "")  # comma separated todo entities; empty = find them by name
CALENDARS = OPT.get("calendare", "")          # comma separated; empty = all except personal account calendars
SUPERVISOR_URL = os.environ.get("SUPERVISOR_URL", "http://supervisor")
NOTIFY_HOUR = 9                                # daily reminders on the phone, local time


@asynccontextmanager
async def lifespan(_app):
    tasks = [asyncio.create_task(jarvis_sync_loop()), asyncio.create_task(phone.loop()),
             asyncio.create_task(calendar_loop()), asyncio.create_task(notify_loop())]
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


def save_photo(raw: bytes) -> tuple[str, str]:
    """Store a normalised JPEG (max 1600px) and a small thumbnail. Returns (photo, thumb) names."""
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    name = uuid.uuid4().hex
    big = img.copy()
    big.thumbnail((1600, 1600))
    big.save(PHOTOS / f"{name}.jpg", "JPEG", quality=82)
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


def ctx():
    """Everything a prompt needs about places."""
    locs = db.locations()
    by_id = {l["id"]: l for l in locs}
    path = lambda i: db.path_of(i, by_id) if i else ""
    cond = lambda i, _l=None: db.conditions_of(i, by_id)
    site = lambda i: db.site_of(i, by_id)
    return locs, by_id, path, cond, site


def snapshot():
    locs = db.locations()
    by_id = {l["id"]: l for l in locs}
    for l in locs:
        l["path"] = db.path_of(l["id"], by_id)
        site = db.site_of(l["id"], by_id)
        l["site_id"] = site["id"] if site else None
        l["season"] = seasons_mod.box_season(l) if l["kind"] == "box" else ""
    items = db.items()
    for it in items:
        it["path"] = db.path_of(it["location_id"], by_id) if it["location_id"] else ""
        site = db.site_of(it["location_id"], by_id)
        it["site_id"] = site["id"] if site else None
        it["season"] = seasons_mod.item_season(it)
    path = lambda i: db.path_of(i, by_id) if i else ""
    cond = lambda i: db.conditions_of(i, by_id)
    return {"locations": locs, "items": items, "ai": ai.available, "t": time.time(),
            "seasons": seasons_mod.state(dt.date.today(), _cal_events),
            "reminders": rem_mod.compute(locs, items, dt.date.today(), path, cond),
            "kinds": kinds_mod.KINDS, "conditions": kinds_mod.CONDITIONS, "people": _people}


def tags_str(t):
    return ", ".join(t) if isinstance(t, list) else (t or "")


async def ask(prompt, images):
    if not ai.available:
        raise HTTPException(503, "AI indisponibil (verifică setările aplicației)")
    try:
        return await ai.ask(prompt, images)
    except ai_mod.AIError as e:
        raise HTTPException(502, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"AI: {e}")


# ---------------- Home Assistant: calendars (seasons) and shopping lists ----------------

_cal_events: list = []
_people: list = []  # names of the household (Home Assistant persons), offered as owners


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
    """Every hour: the next weeks of the user's calendars, to bring seasonal boxes forward."""
    if not ai_mod.HA_TOKEN:
        return
    while True:
        try:
            _people[:] = sorted({(s.get("attributes", {}).get("friendly_name") or s["entity_id"][7:])
                                 for s in await ha_get("/api/states") if s["entity_id"].startswith("person.")
                                 and (s.get("attributes", {}).get("user_id") or s.get("attributes", {}).get("device_trackers"))})
        except Exception as e:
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
            print("calendar error:", e, flush=True)
        await asyncio.sleep(3600)


_already = {"t": 0.0, "data": None}


@app.get("/api/already")
async def api_already():
    """Shopping-list entries the inventory already has (cached two minutes)."""
    if not ai_mod.HA_TOKEN:
        return {"lists": [], "hits": []}
    if _already["data"] is not None and time.time() - _already["t"] < 120:
        return _already["data"]
    lists = await ha_entities("todo", SHOP_LISTS, already_mod.is_shopping)
    entries = []
    if lists:
        resp = await ha_service("todo", "get_items", {"entity_id": lists, "status": "needs_action"})
        entries = [{"text": i.get("summary", ""), "list": ent} for ent, v in resp.items() for i in v.get("items", [])]
    usable = [{**i, "words": kinds_mod.words(i)} for i in snapshot()["items"]
              if i.get("cond") not in kinds_mod.NOT_USABLE and not ((rem_mod.expiry(i) or dt.date.max) < dt.date.today())]
    data = {"lists": lists, "hits": already_mod.match(entries, usable)}
    _already.update(t=time.time(), data=data)
    return data


# ---------------- Jarvis (Home Assistant todo list) sync ----------------

_sync_pending = asyncio.Event()


async def jarvis_sync_loop():
    """Mirror every item into the todo list Jarvis' script "Unde găsesc ceva" already searches."""
    token = ai_mod.HA_TOKEN
    if not token or not JARVIS_TODO:
        return
    hdr = {"Authorization": f"Bearer {token}"}
    while True:
        await _sync_pending.wait()
        await asyncio.sleep(3)  # debounce bursts of edits
        _sync_pending.clear()
        try:
            snap = snapshot()
            want = {}
            for it in snap["items"]:
                where = it["path"] or "fără loc"
                if it["out_note"]:
                    where += f" (scos: {it['out_note']})"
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
        except Exception as e:  # never kill the loop
            print("jarvis sync error:", e, flush=True)


def changed():
    _sync_pending.set()
    _already["t"] = 0.0  # the inventory changed: match the shopping list again


# ---------------- data API ----------------

@app.get("/api/snapshot")
def api_snapshot():
    return snapshot()


@app.get("/api/me")
def api_me(request: Request):
    return {"name": who(request)}


@app.get("/api/phone")
def api_phone():
    """State of the phone address (Tailscale), with the links the user still has to open."""
    return phone.state


@app.get("/api/qr.svg")
def api_qr(d: str):
    buf = io.BytesIO()
    segno.make(d[:500], error="m").save(buf, kind="svg", scale=6, border=2, dark="#14181C")
    return Response(buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "max-age=86400"})


def clean_item(d: dict, old: dict | None = None) -> dict:
    """Kind and its fields consistent, dates well-formed, before anything is saved."""
    if "kind" in d or "extra" in d:
        kind = d.get("kind", (old or {}).get("kind") or "")
        extra = d.get("extra", (old or {}).get("extra") or {})
        d["kind"], d["extra"] = kinds_mod.clean(kind, extra)
    if "expires" in d:
        d["expires"] = kinds_mod._date(d["expires"])
    for k in ("cond", "owner", "size"):
        if k in d:
            d[k] = str(d[k] or "").strip()[:60]
    return d


def clean_ai_item(x: dict) -> dict:
    x["kind"], x["extra"] = kinds_mod.clean(x.get("kind"), x.get("extra"))
    x["expires"] = kinds_mod._date(x.get("expires"))
    x["size"] = str(x.get("size") or "").strip()[:60]
    return x


@app.post("/api/locations")
async def api_save_location(request: Request):
    data = await request.json()
    old = db.location(data["id"]) if data.get("id") else None
    if "extra" in data:
        data["extra"] = kinds_mod.clean_car(data["extra"]) if (data.get("kind") or (old or {}).get("kind")) == "car" else {}
    lid = db.save_location(data)
    changed()
    return {"id": lid, "snapshot": snapshot()}


@app.post("/api/locations/{lid}/photo")
async def api_location_photo(lid: int, photo: UploadFile = File(...)):
    big, _ = save_photo(await photo.read())
    db.save_location({"id": lid, "photo": big})
    return {"ok": True}


@app.delete("/api/locations/{lid}")
def api_delete_location(lid: int):
    db.delete_location(lid)
    changed()
    return snapshot()


@app.post("/api/items")
async def api_save_item(request: Request, data: str = Form(...), photo: UploadFile | None = File(None)):
    d = clean_item(json.loads(data))
    if photo is not None:
        d["photo"], d["thumb"] = save_photo(await photo.read())
    sugg = d.pop("suggested_location_id", None)
    iid = db.save_item(d, by=who(request))
    if sugg and d.get("location_id") and str(sugg) != str(d["location_id"]):
        db.add_correction(d.get("name", ""), d.get("tags", ""), sugg, d["location_id"])
    changed()
    return {"id": iid, "item": db.item(iid)}


@app.patch("/api/items/{iid}")
async def api_patch_item(iid: int, request: Request):
    d = await request.json()
    d["id"] = iid
    old = db.item(iid)
    clean_item(d, old)
    db.save_item(d, by=who(request))
    if old and d.get("learn") and d.get("location_id") and old["location_id"] != d["location_id"]:
        # a move right after filing is a correction of where it should go
        db.add_correction(old["name"], old["tags"], old["location_id"], d["location_id"])
    changed()
    return db.item(iid)


@app.delete("/api/items/{iid}")
def api_delete_item(iid: int, request: Request):
    db.delete_item(iid, by=who(request))
    changed()
    return {"ok": True}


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


@app.post("/api/ai/identify")
async def api_identify(photo: UploadFile = File(...), site_id: int | None = Form(None)):
    locs, by_id, path, cond, site = ctx()
    prompt = ai_mod.IDENTIFY.format(
        boxes=ai_mod.boxes_context(locs, db.items(), path, cond),
        sites=ai_mod.sites_context(locs, cond),
        site_hint=_site_hint(site_id, by_id),
        kinds=ai_mod.kinds_prompt(kinds_mod.KINDS),
        rules=ai_mod.RULES,
        learned=ai_mod.corrections_context(db.corrections(), path),
    )
    res = await ask(prompt, [ai_jpeg(await photo.read())])
    sugg = []
    for s in res.get("suggestions", [])[:3]:
        lid = s.get("location_id")
        if lid in by_id and not by_id[lid]["full"] and by_id[lid]["kind"] != "site":
            sugg.append({"location_id": lid, "reason": s.get("reason", "")})
    res["suggestions"] = sugg
    res["tags"] = tags_str(res.get("tags"))
    clean_ai_item(res)
    nb = res.get("new_box")
    if nb and nb.get("parent_id") not in by_id:
        nb["parent_id"] = site_id
    return res


@app.post("/api/ai/triage")
async def api_triage(photos: list[UploadFile] = File(...), site_id: int | None = Form(None)):
    """One photo of a pile of things → every item with the place it should go."""
    locs, by_id, path, cond, site = ctx()
    prompt = ai_mod.TRIAGE.format(
        boxes=ai_mod.boxes_context(locs, db.items(), path, cond),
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
    items = []
    for it in res.get("items", []) or []:
        lid = it.get("location_id")
        if lid not in by_id or by_id[lid]["full"] or by_id[lid]["kind"] == "site":
            lid = None
        key = it.get("new_box")
        key = str(key) if key is not None and str(key) in new_boxes else None
        if not lid and not key:
            key = "?"
        items.append(clean_ai_item({**it, "location_id": lid, "new_box": key, "tags": tags_str(it.get("tags"))}))
    if any(i["new_box"] == "?" for i in items):
        new_boxes["?"] = {"key": "?", "theme": "Diverse", "size": "M", "parent_id": site_id}
    return {"items": items, "new_boxes": list(new_boxes.values())}


@app.post("/api/ai/scan")
async def api_scan(photos: list[UploadFile] = File(...), location_id: int | None = Form(None), site_id: int | None = Form(None)):
    """Photos of one box (location_id) → what is still there, what is new.
    Frames of a whole shelf (no location_id) → the same per box, by reading the codes on the labels."""
    locs, by_id, path, cond, site = ctx()
    items = db.items()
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
async def api_search_photo(photo: UploadFile = File(...)):
    items = db.items()
    listing = "\n".join(f"- id={i['id']}: {i['name']} ({i['set_name'] or i['tags'][:60]})" for i in items[:400])
    res = await ask(ai_mod.SEARCH_PHOTO.format(items=listing or "(nimic încă)"), [ai_jpeg(await photo.read(), 800)])
    ids = {i["id"] for i in items}
    res["related_ids"] = [int(x) for x in res.get("related_ids", []) if str(x).isdigit() and int(x) in ids]
    return res


@app.post("/api/ai/plan")
async def api_plan(photos: list[UploadFile] = File(...)):
    """Before buying boxes: what categories, how many boxes of which size, where each category goes."""
    locs, by_id, path, cond, site = ctx()
    existing = ""
    n_boxes = sum(1 for l in locs if l["kind"] == "box")
    if n_boxes:
        existing = f"Există deja {n_boxes} cutii înregistrate; planul e pentru lucrurile din poze."
    res = await ask(ai_mod.PLAN.format(sites=ai_mod.sites_context(locs, cond), existing=existing),
                    [ai_jpeg(await p.read(), 1024) for p in photos[:12]])
    return res


# ---------------- reminders on the phone (Home Assistant companion app) ----------------

_slug = {"v": None}


async def app_url(link: str = "") -> str:
    """Where a tap on the notification leads: the phone address (Tailscale) when it is set up,
    otherwise the app's page inside Home Assistant."""
    if phone.state.get("state") == "ready" and phone.state.get("url"):
        return phone.state["url"] + link
    if _slug["v"] is None:
        try:
            async with httpx.AsyncClient(timeout=10, headers={"Authorization": f"Bearer {ai_mod.HA_TOKEN}"}) as c:
                r = await c.get(f"{SUPERVISOR_URL}/addons/self/info")
                r.raise_for_status()
                _slug["v"] = r.json()["data"]["slug"]
        except Exception:
            host = os.environ.get("HOSTNAME", "")
            _slug["v"] = host.replace("-", "_", 1) if "-" in host else ""
    return f"/app/{_slug['v']}" if _slug["v"] else "/"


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


async def send(targets, title, message, link="", tag="inventar"):
    url = await app_url(link)
    data = {"title": title, "message": message,
            "data": {"clickAction": url, "url": url, "group": "inventar", "channel": "Inventar", "tag": tag[:60]}}
    ok = 0
    for t in targets:
        try:
            await ha_service("notify", t, data, response=False)
            ok += 1
        except Exception as e:
            print("notify error:", t, e, flush=True)
    return ok


def notify_key(r):
    return f"{r['key']}|{r['level']}|{r['due']}"


async def notify_run():
    """Send what became urgent since the last run (each reminder once per level: a month before, and when it is due)."""
    targets = db.setting("notify_targets") or []
    if not targets or not ai_mod.HA_TOKEN:
        return []
    locs, by_id, path, cond, site = ctx()
    due = [r for r in rem_mod.compute(locs, db.items(), dt.date.today(), path, cond)
           if r["notify"] and not db.was_notified(notify_key(r))]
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
                db.mark_notified(notify_key(r))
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
        return {"available": False, "phones": [], "targets": db.setting("notify_targets") or [], "error": str(e)[:200]}
    targets = db.setting("notify_targets")
    if targets is None:
        uid = ha_user_id(request)
        mine = [p["service"] for p in ph if uid and p["user_id"] == uid]
        if mine:
            targets = mine[:1]
            db.set_setting("notify_targets", targets)
    return {"available": True, "phones": ph, "targets": targets or [], "hour": NOTIFY_HOUR}


@app.post("/api/notify")
async def api_notify_set(request: Request):
    d = await request.json()
    targets = [t for t in d.get("targets", []) if isinstance(t, str) and re.fullmatch(r"mobile_app_[a-z0-9_]+", t)]
    db.set_setting("notify_targets", targets)
    return {"targets": targets}


@app.post("/api/notify/test")
async def api_notify_test(request: Request):
    d = await request.json()
    targets = [t for t in (d.get("targets") or db.setting("notify_targets") or [])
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


@app.get("/api/code/{code}")
def api_code(code: str):
    """A scanned QR/NFC. Known → the place. Unknown but well-formed (pre-printed label) → offer a new box."""
    loc = db.location_by_code(code.removeprefix("INV:"))
    if loc:
        return {"known": True, "location": loc}
    m = CODE_RE.match(code.strip())
    if m:
        prefix = m.group(1).upper()
        site = next((l for l in db.locations() if l["kind"] == "site" and (l["code"] or "").upper() == prefix), None)
        return {"known": False, "code": f"{prefix}-{int(m.group(2)):02d}", "site_id": site["id"] if site else None}
    raise HTTPException(404, "Cod necunoscut")


def _label(code, title, sub, color):
    svg = segno.make(f"INV:{code}", error="m").svg_inline(scale=4, border=1)
    return (f'<div class="l" style="border-left:6mm solid {color}">{svg}<div><b>{code}</b>'
            f'<span>{title}</span><small>{sub}</small></div></div>')


SITE_COLORS = {"C": "#6B3FA0", "K": "#0F6E61", "H": "#24527A"}


@app.get("/labels", response_class=HTMLResponse)
def labels(ids: str = "", new: int = 0, prefix: str = ""):
    """Printable A4 label sheet. ?ids=1,2 → those places; ?new=30&prefix=K → 30 fresh, unused codes."""
    locs = db.locations()
    by_id = {l["id"]: l for l in locs}
    cells = []
    if new and prefix:
        prefix = prefix.upper()[:3]
        used = {(l["code"] or "").upper() for l in locs}
        n, made = 1, 0
        while made < min(new, 200):
            code = f"{prefix}-{n:02d}"
            if code not in used:
                cells.append(_label(code, "&nbsp;", "", SITE_COLORS.get(prefix, "#14181C")))
                made += 1
            n += 1
    else:
        want = {int(x) for x in ids.split(",") if x.isdigit()}
        for l in locs:
            if not l.get("code") or l["kind"] == "site" or (want and l["id"] not in want):
                continue
            site = db.site_of(l["id"], by_id) or {}
            cells.append(_label(l["code"], l["theme"] or l["name"], db.path_of(l["parent_id"], by_id),
                                SITE_COLORS.get((site.get("code") or "").upper(), "#14181C")))
    return f"""<!doctype html><meta charset=utf-8><title>Etichete</title>
<style>body{{font-family:Inter,system-ui,sans-serif;margin:10mm}}.g{{display:grid;grid-template-columns:repeat(2,1fr);gap:5mm}}
.l{{display:flex;gap:4mm;align-items:center;border:1px dashed #999;padding:3mm;break-inside:avoid}}
.l svg{{width:30mm;height:30mm;flex-shrink:0}}b{{display:block;font-size:34pt;line-height:1}}span{{display:block;font-size:12pt;margin-top:2mm}}small{{color:#555}}
.bar{{display:flex;gap:8px;margin-bottom:6mm;flex-wrap:wrap}}@media print{{.bar{{display:none}}}}</style>
<div class=bar><button onclick=print()>Tipărește</button>
<form><input type=hidden name=new value=30><select name=prefix><option value=C>Casă (C)</option><option value=K>Keller (K)</option><option value=H>Hală (H)</option></select>
<button>30 etichete noi, goale</button></form></div>
<div class=g>{''.join(cells) or 'Nicio cutie cu cod.'}</div>"""


@app.get("/insurance", response_class=HTMLResponse)
def insurance():
    """Printable list for the household insurance: everything with its value, per place."""
    snap = snapshot()
    sites = {l["id"]: l for l in snap["locations"] if l["kind"] == "site"}
    groups: dict = {}
    for it in snap["items"]:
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


# ---------------- files & PWA ----------------

@app.get("/photos/{name}")
def photo(name: str):
    p = PHOTOS / Path(name).name
    if not p.exists():
        raise HTTPException(404)
    return FileResponse(p, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.get("/sw.js")
def sw():
    return FileResponse(STATIC / "sw.js", media_type="application/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/", StaticFiles(directory=STATIC), name="static")


@app.exception_handler(Exception)
async def err(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=500)
