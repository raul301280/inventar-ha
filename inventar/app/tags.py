"""Labels read with the phone's own camera (1.5).

The QR on a label holds a Home Assistant tag link, https://www.home-assistant.io/tag/inv-C-01. The phone's camera
offers to open it; the Home Assistant app owns that address, so it takes the link, tells Home Assistant that tag
inv-C-01 was scanned, by which phone (the tag_scanned event), and closes again. The app hears the event here, over
Home Assistant's websocket, and asks that phone's Home Assistant app to open the place: the command_webview
notification, with the path /app/<slug>/cod/C-01. The page reads the rest of the address from Home Assistant
(app.js, haRoute) and shows box C-01.

Older labels hold INV:C-01, which only the app's own „Scanează” reads; both keep working.
"""
import asyncio
import json
import re

import websockets

from . import ai as ai_mod

TAG_URL = "https://www.home-assistant.io/tag/"   # the only address the Home Assistant app claims for tags (with www)
PREFIX = "inv-"
CODE = r"[A-Za-z]{1,3}-\d{1,4}"
DROP = "LAS"   # 1.5.15: the label „Las un lucru”: whoever reads it leaves a thing in one of a few spots (no place has it)
TAG_RE = re.compile(rf"^{PREFIX}({CODE}|{DROP})$", re.I)


def tag_of(code: str) -> str:
    return PREFIX + code


def code_of_tag(tag_id) -> str | None:
    m = TAG_RE.match(str(tag_id or "").strip())
    return m.group(1).upper() if m else None


def code_of(text) -> str | None:
    """The code on any label: INV:C-01, a tag link (…/tag/inv-C-01), an address of the app (…/cod/C-01) or C-01."""
    s = str(text or "").strip()
    m = re.search(rf"/tag/{PREFIX}({CODE}|{DROP})/?$", s, re.I) or re.search(rf"[/#]cod/({CODE}|{DROP})/?$", s, re.I) \
        or re.match(rf"^(?:INV:)?({CODE}|{DROP})$", s, re.I)
    return m.group(1).upper() if m else None


def ws_url() -> str:
    return re.sub(r"^http", "ws", ai_mod.HA_URL, count=1).rstrip("/") + "/websocket"


async def _auth(ws):
    msg = json.loads(await ws.recv())
    if msg.get("type") == "auth_required":
        await ws.send(json.dumps({"type": "auth", "access_token": ai_mod.HA_TOKEN}))
        msg = json.loads(await ws.recv())
    if msg.get("type") != "auth_ok":
        raise RuntimeError("Home Assistant websocket: " + str(msg.get("message") or msg.get("type")))


async def call(payload: dict, timeout=15):
    """One websocket command (what the REST API does not have, e.g. cloud/status); its result, or None."""
    if not ai_mod.HA_TOKEN:
        return None
    try:
        async with websockets.connect(ws_url(), open_timeout=timeout, max_size=2 ** 22) as ws:
            await _auth(ws)
            await ws.send(json.dumps({"id": 1, **payload}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout))
                if msg.get("id") == 1 and msg.get("type") == "result":
                    return msg.get("result") if msg.get("success") else None
    except Exception as e:
        print("websocket call:", payload.get("type"), repr(e), flush=True)
        return None


ACTION = "mobile_app_notification_action"   # 1.5.15: a button pressed on one of the app's notifications


async def loop(on_scan, on_action=None):
    """Listens to tag_scanned (and, 1.5.15, to the buttons of the app's notifications) for as long as the app runs;
    after a lost connection (Home Assistant restarting) it connects again: after 5 s, then 10, 20… up to a minute."""
    if not ai_mod.HA_TOKEN:
        return
    wait = 5
    while True:
        try:
            async with websockets.connect(ws_url(), open_timeout=20, ping_interval=30, max_size=2 ** 22) as ws:
                await _auth(ws)
                await ws.send(json.dumps({"id": 1, "type": "subscribe_events", "event_type": "tag_scanned"}))
                if on_action:
                    await ws.send(json.dumps({"id": 2, "type": "subscribe_events", "event_type": ACTION}))
                wait = 5
                async for raw in ws:
                    msg = json.loads(raw)
                    if msg.get("type") != "event":
                        continue
                    ev = msg.get("event") or {}
                    d = ev.get("data") or {}
                    user = (ev.get("context") or {}).get("user_id") or ""
                    if ev.get("event_type") == ACTION or msg.get("id") == 2:
                        if on_action and str(d.get("action") or "").startswith("INV_"):
                            asyncio.create_task(on_action(str(d["action"]), user))
                        continue
                    code = code_of_tag(d.get("tag_id"))
                    if code:
                        asyncio.create_task(on_scan(code, str(d.get("device_id") or ""), user))
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print("tag listener:", repr(e), flush=True)
        await asyncio.sleep(wait)
        wait = min(60, wait * 2)
