"""SQLite storage for locations (sites, rooms, zones, cupboards, shelves, drawers, boxes, bags) and items."""
import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS locations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id   INTEGER REFERENCES locations(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL DEFAULT 'box',   -- site | room | zone | cupboard | shelf | drawer | box | car
    name        TEXT NOT NULL,
    code        TEXT UNIQUE,                   -- e.g. K-03, printed on the QR label
    theme       TEXT DEFAULT '',               -- what belongs here: "unelte electrice"
    size        TEXT DEFAULT '',               -- S | M | L | XL for boxes
    full        INTEGER NOT NULL DEFAULT 0,
    seasonal    TEXT DEFAULT '',               -- e.g. "craciun", "vara"
    photo       TEXT DEFAULT '',
    nfc         TEXT DEFAULT '',
    conditions  TEXT DEFAULT '',               -- e.g. "rece, neîncălzit" / "umed"
    updated     REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id   TEXT UNIQUE,                   -- id created offline on the phone, for idempotent sync
    location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    description TEXT DEFAULT '',
    tags        TEXT DEFAULT '',
    qty         INTEGER NOT NULL DEFAULT 1,
    photo       TEXT DEFAULT '',
    thumb       TEXT DEFAULT '',
    out_note    TEXT DEFAULT '',               -- non-empty = taken out ("la vecin")
    set_name    TEXT DEFAULT '',               -- things that belong together ("Bormașină Bosch 18V")
    created     REAL NOT NULL,
    updated     REAL NOT NULL,
    last_moved  REAL NOT NULL,
    deleted     REAL                           -- soft delete (kept for undo / history)
);
CREATE TABLE IF NOT EXISTS history (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id  INTEGER,
    action   TEXT,
    detail   TEXT,
    by       TEXT DEFAULT '',
    at       REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS corrections (      -- AI suggested one place, the user chose another
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    item_name    TEXT,
    tags         TEXT,
    suggested_id INTEGER,
    chosen_id    INTEGER,
    at           REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS items_loc ON items(location_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS notified (key TEXT PRIMARY KEY, at REAL NOT NULL);  -- reminders already sent to a phone
CREATE TABLE IF NOT EXISTS photos (           -- more photos of an item; items.photo stays the main one
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id  INTEGER NOT NULL,
    file     TEXT NOT NULL,
    thumb    TEXT NOT NULL,
    created  REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_item ON photos(item_id);
CREATE TABLE IF NOT EXISTS profiles (         -- people with their own inventory (a Home Assistant user)
    id       TEXT PRIMARY KEY,                -- the Home Assistant user id
    name     TEXT NOT NULL,
    share    INTEGER NOT NULL DEFAULT 0,      -- 1: the family sees this person's places too
    created  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS barcodes (         -- products looked up by their barcode (EAN/UPC), kept
    code     TEXT PRIMARY KEY,
    name     TEXT DEFAULT '',
    brand    TEXT DEFAULT '',
    image    TEXT DEFAULT '',
    source   TEXT DEFAULT '',
    at       REAL NOT NULL
);
"""


class DB:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.conn() as c:
            c.executescript(SCHEMA)
            for table, col, ddl in (
                ("locations", "conditions", "TEXT DEFAULT ''"),
                ("items", "set_name", "TEXT DEFAULT ''"),
                ("history", "by", "TEXT DEFAULT ''"),
                ("items", "deleted", "REAL"),
                ("items", "price", "REAL"),               # what it cost (receipt)
                ("items", "bought", "TEXT DEFAULT ''"),   # YYYY-MM-DD
                ("items", "warranty_until", "TEXT DEFAULT ''"),
                ("items", "shop", "TEXT DEFAULT ''"),
                ("items", "receipt", "TEXT DEFAULT ''"),  # photo of the receipt
                ("items", "trip_to", "INTEGER"),          # on the trip list: to be taken to this place
                ("locations", "trip_to", "INTEGER"),
                ("locations", "extra", "TEXT DEFAULT ''"),  # JSON; a car: plate, TÜV, oil change, km
                ("items", "kind", "TEXT DEFAULT ''"),       # '' | roti | filament | electronic | chimice | sport
                ("items", "extra", "TEXT DEFAULT ''"),      # JSON with the fields of that kind
                ("items", "cond", "TEXT DEFAULT ''"),       # '' (works) | de rezervă | incomplet | defect | de reparat | pentru piese | ...
                ("items", "owner", "TEXT DEFAULT ''"),      # whose it is
                ("items", "size", "TEXT DEFAULT ''"),       # shoe size, "4 persoane", "27 inch"
                ("items", "expires", "TEXT DEFAULT ''"),    # YYYY-MM-DD: sprays, paints, first-aid kit
                ("items", "note", "TEXT DEFAULT ''"),       # to remember next time: "cablul e slăbit, nu-l împrumuta"
                ("items", "ean", "TEXT DEFAULT ''"),        # the product's barcode
                ("items", "cond_note", "TEXT DEFAULT ''"),  # what is wrong or missing: "acumulatorul", "lipsește sursa"
                ("locations", "profile", "TEXT DEFAULT ''"),  # '' = everyone's (Comun), else whose (profiles.id)
                ("locations", "level", "INTEGER"),          # on a shelf: 1 = the bottom shelf board
                ("locations", "pos", "INTEGER"),            # on that board: 1 = leftmost
                ("items", "used", "REAL"),                  # 1.3: when it was last used (taken out, put back, "L-am folosit")
                ("items", "fate", "TEXT DEFAULT ''"),       # '' | vand (to sell) | dau (to give away) | arunc (to throw away) | pastrez (keep)
                ("items", "fate_at", "REAL"),               # when that was decided ("pastrez" hides it from the unused list for a year)
                ("items", "ad", "TEXT DEFAULT ''"),         # JSON: the Kleinanzeigen ad drafted for it
            ):
                cols = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
                if col not in cols:
                    c.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
            if not c.execute("SELECT 1 FROM locations LIMIT 1").fetchone():
                now = time.time()
                for name, code in (("Casă", "C"), ("Keller", "K"), ("Hală", "H"), ("Garaj", "G")):
                    c.execute(
                        "INSERT INTO locations(kind,name,code,updated) VALUES('site',?,?,?)",
                        (name, code, now),
                    )
            # 1.2: the shared garage of the block is a location of its own. Only once, so that a garage
            # deleted later stays deleted, and not when one already exists under any name with "garaj".
            if not c.execute("SELECT 1 FROM settings WHERE key='seed_garaj'").fetchone():
                sites = c.execute("SELECT name, code FROM locations WHERE kind='site'").fetchall()
                if not any("garaj" in (n or "").lower() or "garage" in (n or "").lower() for n, _ in sites):
                    used = {(cd or "").upper() for _, cd in sites}
                    code = next((x for x in ("G", "GR", "GB") if x not in used), "")
                    if code:
                        c.execute("INSERT INTO locations(kind,name,code,updated) VALUES('site','Garaj',?,?)", (code, time.time()))
                c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('seed_garaj','true')")
            # 1.3: what was taken out or put back before 1.3 counts as used then
            if not c.execute("SELECT 1 FROM settings WHERE key='mig_used'").fetchone():
                c.execute("""UPDATE items SET used=(SELECT MAX(at) FROM history h WHERE h.item_id=items.id AND h.action IN ('out','back'))
                             WHERE used IS NULL""")
                c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('mig_used','true')")

    @contextmanager
    def conn(self):
        c = sqlite3.connect(self.path)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        try:
            yield c
            c.commit()
        finally:
            c.close()

    # ---------- reads ----------
    @staticmethod
    def _row(r):
        d = dict(r)
        for k in ("extra", "ad"):   # JSON columns
            if k in d:
                try:
                    d[k] = json.loads(d[k] or "{}")
                except ValueError:
                    d[k] = {}
                if not isinstance(d[k], dict):
                    d[k] = {}
        return d

    def locations(self):
        with self.conn() as c:
            return [self._row(r) for r in c.execute("SELECT * FROM locations ORDER BY kind, code, name")]

    def items(self):
        with self.conn() as c:
            return [self._row(r) for r in c.execute("SELECT * FROM items WHERE deleted IS NULL ORDER BY updated DESC")]

    def location(self, lid):
        with self.conn() as c:
            r = c.execute("SELECT * FROM locations WHERE id=?", (lid,)).fetchone()
            return self._row(r) if r else None

    def location_by_code(self, code):
        with self.conn() as c:
            r = c.execute(
                "SELECT * FROM locations WHERE upper(code)=upper(?) OR nfc=?", (code, code)
            ).fetchone()
            return self._row(r) if r else None

    def item(self, iid):
        with self.conn() as c:
            r = c.execute("SELECT * FROM items WHERE id=?", (iid,)).fetchone()
            return self._row(r) if r else None

    def path_of(self, lid, locs=None):
        """Human path like 'Keller › Raft 2 › K-03 Unelte electrice'."""
        locs = locs or {l["id"]: l for l in self.locations()}
        parts, seen = [], set()
        while lid and lid in locs and lid not in seen:
            seen.add(lid)
            l = locs[lid]
            label = l["name"] if l["kind"] != "box" else f"{l['code'] or ''} {l['name']}".strip()
            parts.append(label)
            lid = l["parent_id"]
        return " › ".join(reversed(parts))

    @staticmethod
    def chain(lid, locs):
        """lid and the places it is in, up to its location (house, cellar, hall…)."""
        out, seen = [], set()
        while lid and lid in locs and lid not in seen:
            seen.add(lid)
            out.append(lid)
            lid = locs[lid]["parent_id"]
        return out

    def site_of(self, lid, locs=None):
        locs = locs or {l["id"]: l for l in self.locations()}
        seen = set()
        while lid and lid in locs and lid not in seen:
            seen.add(lid)
            if locs[lid]["kind"] == "site":
                return locs[lid]
            lid = locs[lid]["parent_id"]
        return None

    # ---------- writes ----------
    def save_location(self, data: dict):
        fields = ["parent_id", "kind", "name", "code", "theme", "size", "full", "seasonal", "photo", "nfc", "conditions", "trip_to",
                  "extra", "profile", "level", "pos"]
        vals = {k: data[k] for k in fields if k in data}
        if isinstance(vals.get("extra"), dict):
            vals["extra"] = json.dumps(vals["extra"], ensure_ascii=False)
        vals["updated"] = time.time()
        if vals.get("code") == "":
            vals["code"] = None
        with self.conn() as c:
            if data.get("id"):
                sets = ",".join(f"{k}=?" for k in vals)
                c.execute(f"UPDATE locations SET {sets} WHERE id=?", (*vals.values(), data["id"]))
                return data["id"]
            if vals.get("kind", "box") == "box" and not vals.get("code"):
                vals["code"] = self._next_code(c, vals.get("parent_id"))
            cols = ",".join(vals)
            q = ",".join("?" for _ in vals)
            return c.execute(f"INSERT INTO locations({cols}) VALUES({q})", tuple(vals.values())).lastrowid

    def _next_code(self, c, parent_id):
        locs = {r["id"]: dict(r) for r in c.execute("SELECT * FROM locations")}
        site = self.site_of(parent_id, locs)
        prefix = (site or {}).get("code") or "X"
        n = 0
        for l in locs.values():
            code = l.get("code") or ""
            if code.startswith(prefix + "-") and code[len(prefix) + 1 :].isdigit():
                n = max(n, int(code[len(prefix) + 1 :]))
        return f"{prefix}-{n + 1:02d}"

    def delete_location(self, lid, contents="none", by=""):
        """What was inside: "none" stays without a place (a car's tires), "up" goes one level up, into the place
        that held it (a box taken off a shelf leaves its things on the shelf), "all" is deleted with it: the places
        inside and the things in them (kept as deleted, like any deleted thing). Returns the deleted place ids."""
        now = time.time()
        with self.conn() as c:
            row = c.execute("SELECT parent_id FROM locations WHERE id=?", (lid,)).fetchone()
            if row is None:
                return []
            gone = [lid]
            if contents == "all":
                kids = {}
                for r in c.execute("SELECT id, parent_id FROM locations"):
                    kids.setdefault(r["parent_id"], []).append(r["id"])
                i = 0
                while i < len(gone):
                    gone += [k for k in kids.get(gone[i], []) if k not in gone]
                    i += 1
                q = ",".join("?" * len(gone))
                for r in c.execute(f"SELECT id FROM items WHERE deleted IS NULL AND location_id IN ({q})", gone).fetchall():
                    c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (r["id"], "delete", "cu locul", by, now))
                c.execute(f"UPDATE items SET deleted=?, updated=? WHERE deleted IS NULL AND location_id IN ({q})", (now, now, *gone))
            else:
                to = row["parent_id"] if contents == "up" else None
                for r in c.execute("SELECT id FROM items WHERE deleted IS NULL AND location_id=?", (lid,)).fetchall():
                    c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (r["id"], "move", f"{lid}->{to}", by, now))
                c.execute("UPDATE items SET location_id=?, updated=?, last_moved=? WHERE location_id=?", (to, now, now, lid))
                c.execute("UPDATE locations SET parent_id=?, updated=? WHERE parent_id=?", (to, now, lid))
            q = ",".join("?" * len(gone))
            c.execute(f"UPDATE items SET trip_to=NULL WHERE trip_to IN ({q})", gone)
            c.execute(f"UPDATE locations SET trip_to=NULL WHERE trip_to IN ({q})", gone)
            for g in reversed(gone):   # the innermost first
                c.execute("DELETE FROM locations WHERE id=?", (g,))
            return gone

    def save_item(self, data: dict, by: str = ""):
        fields = ["client_id", "location_id", "name", "description", "tags", "qty", "photo", "thumb", "out_note", "set_name",
                  "price", "bought", "warranty_until", "shop", "receipt", "trip_to",
                  "kind", "extra", "cond", "cond_note", "owner", "size", "expires", "note", "ean", "used", "fate", "fate_at", "ad"]
        vals = {k: data[k] for k in fields if k in data}
        for k in ("extra", "ad"):
            if isinstance(vals.get(k), dict):
                vals[k] = json.dumps(vals[k], ensure_ascii=False)
        now = time.time()
        vals["updated"] = now
        with self.conn() as c:
            iid = data.get("id")
            if not iid and data.get("client_id"):
                r = c.execute("SELECT id FROM items WHERE client_id=?", (data["client_id"],)).fetchone()
                iid = r["id"] if r else None
            if iid:
                old = c.execute("SELECT * FROM items WHERE id=?", (iid,)).fetchone()
                if old and "location_id" in vals and vals["location_id"] != old["location_id"]:
                    vals["last_moved"] = now
                    c.execute(
                        "INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)",
                        (iid, "move", f"{old['location_id']}->{vals['location_id']}", by, now),
                    )
                if old and "out_note" in vals and vals["out_note"] != old["out_note"]:
                    vals["last_moved"] = now
                    vals["used"] = now   # taken out or put back: it is being used
                    c.execute(
                        "INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)",
                        (iid, "out" if vals["out_note"] else "back", vals["out_note"], by, now),
                    )
                elif old and vals.get("used") and vals["used"] > (old["used"] or 0) + 3600:
                    # "L-am folosit", the way to it opened, or "this month": a use, at the time it happened
                    c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "use", "", by, vals["used"]))
                if old and "fate" in vals and vals["fate"] != (old["fate"] or ""):
                    c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "fate", vals["fate"], by, now))
                sets = ",".join(f"{k}=?" for k in vals)
                c.execute(f"UPDATE items SET {sets} WHERE id=?", (*vals.values(), iid))
                return iid
            vals.setdefault("created", now)
            vals.setdefault("last_moved", now)
            cols = ",".join(vals)
            q = ",".join("?" for _ in vals)
            iid = c.execute(f"INSERT INTO items({cols}) VALUES({q})", tuple(vals.values())).lastrowid
            c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "add", "", by, now))
            return iid

    def delete_item(self, iid, by=""):
        now = time.time()
        with self.conn() as c:
            c.execute("UPDATE items SET deleted=?, updated=? WHERE id=?", (now, now, iid))
            c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "delete", "", by, now))

    def restore_item(self, iid):
        with self.conn() as c:
            c.execute("UPDATE items SET deleted=NULL, updated=? WHERE id=?", (time.time(), iid))

    # ---------- more photos of an item ----------
    def photos(self):
        """item_id → its extra photos, oldest first."""
        out = {}
        with self.conn() as c:
            for r in c.execute("SELECT * FROM photos ORDER BY id"):
                out.setdefault(r["item_id"], []).append({"id": r["id"], "file": r["file"], "thumb": r["thumb"]})
        return out

    def add_photo(self, iid, file, thumb):
        """The first photo of an item becomes its main photo, the next ones are added to it."""
        now = time.time()
        with self.conn() as c:
            it = c.execute("SELECT photo FROM items WHERE id=?", (iid,)).fetchone()
            if it is None:
                return None
            if not it["photo"]:
                c.execute("UPDATE items SET photo=?, thumb=?, updated=? WHERE id=?", (file, thumb, now, iid))
                return 0
            c.execute("UPDATE items SET updated=? WHERE id=?", (now, iid))
            return c.execute("INSERT INTO photos(item_id,file,thumb,created) VALUES(?,?,?,?)", (iid, file, thumb, now)).lastrowid

    def delete_photo(self, iid, pid):
        """pid 0 is the main photo: the next one takes its place. Returns the files no longer used."""
        now = time.time()
        with self.conn() as c:
            it = c.execute("SELECT photo, thumb FROM items WHERE id=?", (iid,)).fetchone()
            if it is None:
                return []
            if pid == 0:
                nxt = c.execute("SELECT * FROM photos WHERE item_id=? ORDER BY id LIMIT 1", (iid,)).fetchone()
                if nxt:
                    c.execute("UPDATE items SET photo=?, thumb=?, updated=? WHERE id=?", (nxt["file"], nxt["thumb"], now, iid))
                    c.execute("DELETE FROM photos WHERE id=?", (nxt["id"],))
                else:
                    c.execute("UPDATE items SET photo='', thumb='', updated=? WHERE id=?", (now, iid))
                return [f for f in (it["photo"], it["thumb"]) if f]
            r = c.execute("SELECT * FROM photos WHERE id=? AND item_id=?", (pid, iid)).fetchone()
            if not r:
                return []
            c.execute("DELETE FROM photos WHERE id=?", (pid,))
            c.execute("UPDATE items SET updated=? WHERE id=?", (now, iid))
            return [r["file"], r["thumb"]]

    def main_photo(self, iid, pid):
        """Make an extra photo the main one (the old main one goes among the extras)."""
        with self.conn() as c:
            it = c.execute("SELECT photo, thumb FROM items WHERE id=?", (iid,)).fetchone()
            r = c.execute("SELECT * FROM photos WHERE id=? AND item_id=?", (pid, iid)).fetchone()
            if not it or not r:
                return False
            c.execute("UPDATE items SET photo=?, thumb=?, updated=? WHERE id=?", (r["file"], r["thumb"], time.time(), iid))
            if it["photo"]:
                c.execute("UPDATE photos SET file=?, thumb=? WHERE id=?", (it["photo"], it["thumb"], pid))
            else:
                c.execute("DELETE FROM photos WHERE id=?", (pid,))
            return True

    # ---------- profiles ----------
    def profiles(self):
        with self.conn() as c:
            return [dict(r) for r in c.execute("SELECT * FROM profiles ORDER BY created")]

    def ensure_profile(self, pid, name):
        """Known people keep their settings; a new name from Home Assistant replaces an old one."""
        if not pid:
            return
        with self.conn() as c:
            r = c.execute("SELECT name FROM profiles WHERE id=?", (pid,)).fetchone()
            if r is None:
                c.execute("INSERT INTO profiles(id,name,share,created) VALUES(?,?,0,?)", (pid, name or "?", time.time()))
            elif name and r["name"] != name:
                c.execute("UPDATE profiles SET name=? WHERE id=?", (name, pid))

    def set_share(self, pid, share):
        with self.conn() as c:
            c.execute("UPDATE profiles SET share=? WHERE id=?", (1 if share else 0, pid))

    # ---------- products by barcode ----------
    def barcode(self, code):
        with self.conn() as c:
            r = c.execute("SELECT * FROM barcodes WHERE code=?", (code,)).fetchone()
            return dict(r) if r else None

    def save_barcode(self, code, name, brand, image, source):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO barcodes(code,name,brand,image,source,at) VALUES(?,?,?,?,?,?)",
                      (code, name, brand, image, source, time.time()))

    # ---------- settings & reminders already sent ----------
    def setting(self, key, default=None):
        with self.conn() as c:
            r = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        if not r:
            return default
        try:
            return json.loads(r["value"])
        except ValueError:
            return default

    def set_setting(self, key, value):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", (key, json.dumps(value, ensure_ascii=False)))

    def was_notified(self, key):
        with self.conn() as c:
            return c.execute("SELECT 1 FROM notified WHERE key=?", (key,)).fetchone() is not None

    def mark_notified(self, key):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO notified(key,at) VALUES(?,?)", (key, time.time()))

    # ---------- learning ----------
    def add_correction(self, item_name, tags, suggested_id, chosen_id):
        with self.conn() as c:
            c.execute(
                "INSERT INTO corrections(item_name,tags,suggested_id,chosen_id,at) VALUES(?,?,?,?,?)",
                (item_name, tags, suggested_id, chosen_id, time.time()),
            )

    def corrections(self, limit=40):
        with self.conn() as c:
            return [dict(r) for r in c.execute("SELECT * FROM corrections ORDER BY at DESC LIMIT ?", (limit,))]

    def use_counts(self, since: float) -> dict:
        """item id → how many times it was taken out or used since then."""
        with self.conn() as c:
            return {r[0]: r[1] for r in c.execute(
                "SELECT item_id, COUNT(*) FROM history WHERE action IN ('out','use') AND at>=? GROUP BY item_id", (since,))}

    def history(self, item_id=None, limit=200):
        with self.conn() as c:
            if item_id:
                q = c.execute("SELECT * FROM history WHERE item_id=? ORDER BY at DESC LIMIT ?", (item_id, limit))
            else:
                q = c.execute("SELECT * FROM history ORDER BY at DESC LIMIT ?", (limit,))
            return [dict(r) for r in q]

    def conditions_of(self, lid, locs):
        """Storage conditions of a place, inherited from its parents ("rece, neîncălzit")."""
        out, seen = [], set()
        while lid and lid in locs and lid not in seen:
            seen.add(lid)
            if locs[lid].get("conditions"):
                out.append(locs[lid]["conditions"])
            lid = locs[lid]["parent_id"]
        return ", ".join(out)
