"""SQLite storage for locations (sites, rooms, zones, cupboards, shelves, drawers, boxes, bags) and items."""
import json
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

# a place's code: the letter(s) of its location and a number, C-05
CODE_RE = re.compile(r"^([A-Z]{1,3})-(\d{1,4})$")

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
CREATE TABLE IF NOT EXISTS trash (            -- 1.5: one entry per delete, kept 30 days, to put back as it was
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    key      TEXT UNIQUE,                     -- chosen by the phone with the delete, so "Anulează" also works offline
    what     TEXT NOT NULL,                   -- item | place
    title    TEXT DEFAULT '',
    space    TEXT DEFAULT '',                 -- whose place it was in ('' = Comun): only they see it in the bin
    data     TEXT NOT NULL,                   -- JSON: the ids to put back and where things were moved from
    by       TEXT DEFAULT '',
    at       REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS favorites (        -- 1.5: each person's favourite things and places, on the first page
    profile  TEXT NOT NULL,                   -- the profile id ('' = nobody in particular)
    ref      TEXT NOT NULL,                   -- i:<item id> | l:<place id>
    at       REAL NOT NULL,
    PRIMARY KEY (profile, ref)
);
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
CREATE TABLE IF NOT EXISTS scans (            -- 1.5.9: papers photographed one after another, read by the AI together
    batch    TEXT PRIMARY KEY,                -- chosen by the phone
    n        INTEGER NOT NULL,                -- how many pages it has
    place    INTEGER,                         -- where they went: a folder, or the place where new papers gather
    mode     TEXT DEFAULT '',                 -- '' the pages of this folder | sort: papers to file, each one gets a folder
    status   TEXT DEFAULT '',                 -- '' pages still coming | reading | done | failed
    err      TEXT DEFAULT '',
    docs     TEXT DEFAULT '',                 -- JSON: the acts the pages became, in order
    seen     INTEGER NOT NULL DEFAULT 0,      -- looked over on the phone
    by       TEXT DEFAULT '',
    at       REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS scan_pages (
    batch    TEXT NOT NULL,
    idx      INTEGER NOT NULL,                -- 0, 1, 2… in the order they were photographed
    item_id  INTEGER NOT NULL,                -- an act of its own until the AI puts it with the act it belongs to
    PRIMARY KEY (batch, idx)
);
CREATE TABLE IF NOT EXISTS mail_accounts (    -- 1.7.0: a mailbox whose acts the app adds by itself (it only reads)
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    profile  TEXT NOT NULL,                   -- whose acts they are: only this person sees them
    address  TEXT NOT NULL,
    host     TEXT NOT NULL,
    port     INTEGER NOT NULL DEFAULT 993,
    user     TEXT NOT NULL,
    secret   TEXT NOT NULL,                   -- the app password; never sent to a phone or a page
    since    TEXT DEFAULT '',                 -- YYYY-MM-DD: older mails are not read ('' = all)
    enabled  INTEGER NOT NULL DEFAULT 1,
    state    TEXT DEFAULT '',                 -- JSON: how far each folder was read, the last check, the last error
    created  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_msgs (        -- the mails that may be acts, each one once (others are only counted)
    acc      INTEGER NOT NULL,
    mkey     TEXT NOT NULL,                   -- the same mail in two folders has the same key
    folder   TEXT DEFAULT '',
    uidv     INTEGER,
    uid      INTEGER,
    date     REAL,
    sender   TEXT DEFAULT '',
    subject  TEXT DEFAULT '',
    size     INTEGER,
    status   TEXT NOT NULL DEFAULT 'cand',    -- cand (to be read) | act | none (not an act) | err (could not be read)
    why      TEXT DEFAULT '',
    tries    INTEGER NOT NULL DEFAULT 0,
    acts     TEXT DEFAULT '',                 -- JSON: the acts made from it
    at       REAL NOT NULL,
    PRIMARY KEY (acc, mkey)
);
CREATE TABLE IF NOT EXISTS mail_files (       -- 1.7.0: the PDFs already in the app, by their content: not added twice
    sha      TEXT NOT NULL,
    item_id  INTEGER NOT NULL,
    PRIMARY KEY (sha, item_id)
);
CREATE TABLE IF NOT EXISTS act_prints (       -- 1.7.7: what an act holds (its words, the pictures in it), to find it put in twice
    item_id  INTEGER PRIMARY KEY,
    src      TEXT NOT NULL DEFAULT '',        -- the file or the photos it was read from: read again when they change
    pages    INTEGER NOT NULL DEFAULT 0,
    tlen     INTEGER NOT NULL DEFAULT 0,      -- how many letters of text it has
    text     TEXT NOT NULL DEFAULT '',        -- a hash of its words ('' : no text of its own, a scan)
    img      TEXT NOT NULL DEFAULT '',        -- a hash of the pictures in it, as they are stored
    file     TEXT NOT NULL DEFAULT '',        -- a hash of the file
    at       REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS act_prints_text ON act_prints(text);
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
                ("profiles", "hide_from", "TEXT DEFAULT ''"),   # 1.5.18: shared, but not with these (ids, comma separated)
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
                ("locations", "deleted", "REAL"),           # 1.5: in the bin since then (gone for good after 30 days)
                ("items", "grp", "TEXT DEFAULT ''"),        # 1.5: the same thing in several places shares this key
                ("items", "min_qty", "INTEGER"),            # 1.5: below this many (all places together): on the shopping list
                ("items", "restock", "REAL"),               # 1.5: when it was put on the shopping list (until there are enough)
                ("barcodes", "info", "TEXT DEFAULT ''"),     # 1.5: a short description from the database (size, model, kind)
                ("barcodes", "link", "TEXT DEFAULT ''"),     # 1.5: the product's page on that database
                ("items", "loan", "TEXT DEFAULT ''"),       # 1.5: JSON {to, dir: out (lent) | in (borrowed), since, due}
                ("items", "file", "TEXT DEFAULT ''"),       # 1.5.9: an act that came by mail: its PDF (its pages are its photos)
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
            # 1.5.6: the highest number of each location is remembered, so it never comes back (not even after the bin)
            for r in c.execute("SELECT code FROM locations WHERE code IS NOT NULL").fetchall():
                self._bump_code(c, r["code"])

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
        for k in ("extra", "ad", "loan"):   # JSON columns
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
            return [self._row(r) for r in c.execute("SELECT * FROM locations WHERE deleted IS NULL ORDER BY kind, code, name")]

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
                "SELECT * FROM locations WHERE deleted IS NULL AND (upper(code)=upper(?) OR nfc=?)", (code, code)
            ).fetchone()
            return self._row(r) if r else None

    def item_by_client(self, cid):
        with self.conn() as c:
            r = c.execute("SELECT * FROM items WHERE client_id=?", (cid,)).fetchone()
            return self._row(r) if r else None

    def item(self, iid):
        with self.conn() as c:
            r = c.execute("SELECT * FROM items WHERE id=?", (iid,)).fetchone()
            return self._row(r) if r else None

    def path_of(self, lid, locs=None):
        """Human path like 'Keller › Raft 2 › K-03 Unelte electrice'; a level of a lettered rack says its address:
        'Hală › Raftul A › Deschiderea 2 › Nivelul 3 (A-2-3)'."""
        locs = locs or {l["id"]: l for l in self.locations()}
        parts, seen = [], set()
        while lid and lid in locs and lid not in seen:
            seen.add(lid)
            l = locs[lid]
            label = l["name"] if l["kind"] != "box" else f"{l['code'] or ''} {l['name']}".strip()
            a = self.addr_of(l, locs, bays=False)
            parts.append(f"{label} ({a})" if a else label)
            lid = l["parent_id"]
        return " › ".join(reversed(parts))

    @staticmethod
    def rack_of(l, locs):
        """1.5.8: the rack a level or a bay is on, and the bay (None on a rack of one bay); (None, None) for other places."""
        if not l or l["kind"] not in ("shelf", "drawer"):
            return None, None
        x = lambda d: d.get("extra") or {}
        p = locs.get(l["parent_id"])
        if not p or p["kind"] != "shelf" or p.get("level"):
            return None, None
        if not l.get("level"):   # a bay: a shelf without a level, with its number, on a rack
            return (p, l) if l["kind"] == "shelf" and x(l).get("bay") else (None, None)
        if x(p).get("bay"):
            r = locs.get(p["parent_id"])
            return (r, p) if r and r["kind"] == "shelf" and not r.get("level") else (None, None)
        return p, None

    @classmethod
    def addr_of(cls, l, locs, bays=True):
        """1.5.8: the address of a level on a lettered rack, as in a warehouse: 'A-2-3' (rack A, bay 2, level 3), 'A-3' on a
        rack of one bay, 'A-2-S1' for a drawer, 'A-2' for a bay (when bays); '' for any other place."""
        r, b = cls.rack_of(l, locs)
        letter = str(((r or {}).get("extra") or {}).get("rack") or "").upper()
        if not letter or (not l.get("level") and not bays):
            return ""
        cell = (("S" if l["kind"] == "drawer" else "") + str(l["level"])) if l.get("level") else ""
        bay = (b.get("extra") or {}).get("bay") if b else ""
        return "-".join(str(v) for v in (letter, bay, cell) if v not in (None, ""))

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
    def save_location(self, data: dict, notes: list | None = None):
        """notes gets a sentence for the person when the code they sent was taken and the place got another one."""
        fields = ["parent_id", "kind", "name", "code", "theme", "size", "full", "seasonal", "photo", "nfc", "conditions", "trip_to",
                  "extra", "profile", "level", "pos"]
        vals = {k: data[k] for k in fields if k in data}
        if isinstance(vals.get("extra"), dict):
            vals["extra"] = json.dumps(vals["extra"], ensure_ascii=False)
        vals["updated"] = time.time()
        if vals.get("code") == "":
            vals["code"] = None
        with self.conn() as c:
            if vals.get("code"):   # a code typed again that a place in the bin still holds goes to the new place
                c.execute("UPDATE locations SET code=NULL WHERE deleted IS NOT NULL AND upper(code)=upper(?)", (vals["code"],))
                note = self._free_code(c, data, vals)
                if note and notes is not None:
                    notes.append(note)
            if data.get("id"):
                sets = ",".join(f"{k}=?" for k in vals)
                c.execute(f"UPDATE locations SET {sets} WHERE id=?", (*vals.values(), data["id"]))
                self._bump_code(c, vals.get("code"))
                return data["id"]
            if vals.get("kind", "box") == "box" and not vals.get("code"):
                vals["code"] = self._next_code(c, vals.get("parent_id"))
            self._bump_code(c, vals.get("code"))
            cols = ",".join(vals)
            q = ",".join("?" for _ in vals)
            return c.execute(f"INSERT INTO locations({cols}) VALUES({q})", tuple(vals.values())).lastrowid

    def _free_code(self, c, data, vals):
        """1.5.6: the code sent is already another place's. That happens when two phones make a new box at the same time
        (one of them offline), or when the other place is someone's own and this phone does not see it. Saving must
        not fail then: the phone would keep trying and send nothing else. A new place gets the next free code, an
        edited one keeps its own, a new location gets other letters. Returns what to tell the person, or ""."""
        want = vals["code"]
        if not c.execute("SELECT 1 FROM locations WHERE upper(code)=upper(?) AND id IS NOT ?", (want, data.get("id"))).fetchone():
            return ""
        old = c.execute("SELECT kind, code, parent_id FROM locations WHERE id=?", (data["id"],)).fetchone() if data.get("id") else None
        kind = vals.get("kind") or (old["kind"] if old else "box")
        if old and old["code"]:
            vals["code"] = old["code"]
            return f"Codul {want} îl are deja alt loc, așa că a rămas {old['code']}."
        if kind == "site":
            vals["code"] = self._free_site_code(c, vals.get("name") or "", want)
            return f"Litera {want} o are deja altă locație, așa că locația nouă a primit {vals['code']}." if vals["code"] else ""
        parent = vals["parent_id"] if "parent_id" in vals else (old["parent_id"] if old else None)
        vals["code"] = self._next_code(c, parent)
        return (f"Codul {want} îl are deja alt loc, așa că „{vals.get('name') or 'locul nou'}” a primit {vals['code']}. "
                "Dacă i-ai tipărit deja eticheta, tipărește-o din nou.")

    @staticmethod
    def _free_site_code(c, name, want):
        """Other letters for a location whose letter is taken: Cabana after Casă gets CA, then CB."""
        used = {(r["code"] or "").upper() for r in c.execute("SELECT code FROM locations WHERE code IS NOT NULL")}
        fold = str.maketrans("ĂÂÎȘŞȚŢÄÖÜ", "AAISSTTAOU")
        letters = re.sub(r"[^A-Z]", "", (name or "").upper().translate(fold)) or "X"
        first = (want or letters)[:1]
        for x in [first + ch for ch in letters[1:]] + [letters[:3]] + [first + chr(i) for i in range(65, 91)]:
            if x and x not in used:
                return x
        return None

    def _bump_code(self, c, code):
        """Remember the highest number given in each location (C-05 → C: 5), so that a number never comes back,
        not even when the bin is emptied: an old label always means one place."""
        m = CODE_RE.match((code or "").upper())
        if not m:
            return
        key = "code_max_" + m.group(1)
        r = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        if int(m.group(2)) > (int(json.loads(r["value"])) if r else 0):
            c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", (key, json.dumps(int(m.group(2)))))

    def _top_numbers(self, c):
        """Each location's letter → the highest number it gave: all places, the bin included, and those gone for good."""
        top = {}
        for r in c.execute("SELECT code FROM locations WHERE code IS NOT NULL"):
            m = CODE_RE.match(r["code"].upper())
            if m:
                top[m.group(1)] = max(top.get(m.group(1), 0), int(m.group(2)))
        for r in c.execute("SELECT key, value FROM settings WHERE key LIKE 'code\\_max\\_%' ESCAPE '\\'"):
            p = r["key"][len("code_max_"):]
            top[p] = max(top.get(p, 0), int(json.loads(r["value"])))
        return top

    def reserve_codes(self, codes):
        """Numbers printed on blank labels count as given."""
        with self.conn() as c:
            for code in codes:
                self._bump_code(c, code)

    def next_codes(self):
        """1.5.6: for the phone, each location's next number, counted over every place (someone's own and the bin too),
        so the code it shows for a new box is the one the box gets."""
        with self.conn() as c:
            return {p: n + 1 for p, n in self._top_numbers(c).items()}

    def _next_code(self, c, parent_id):
        locs = {r["id"]: dict(r) for r in c.execute("SELECT * FROM locations")}
        site = self.site_of(parent_id, locs)
        prefix = ((site or {}).get("code") or "X").upper()
        return f"{prefix}-{self._top_numbers(c).get(prefix, 0) + 1:02d}"

    def delete_location(self, lid, contents="none", by="", key=None, title="", space=""):
        """What was inside: "none" stays without a place (a car's tires), "up" goes one level up, into the place
        that held it (a box taken off a shelf leaves its things on the shelf), "all" is deleted with it: the places
        inside and the things in them. 1.5: nothing is gone for good yet. The place (and with "all" everything in it)
        goes into the bin for 30 days, with what is needed to put it all back as it was. Returns the deleted place ids."""
        now = time.time()
        with self.conn() as c:
            row = c.execute("SELECT parent_id, kind FROM locations WHERE id=? AND deleted IS NULL", (lid,)).fetchone()
            if row is None:
                return []
            gone = [lid]
            data = {"kind": row["kind"]}
            if contents == "all":
                kids = {}
                for r in c.execute("SELECT id, parent_id FROM locations WHERE deleted IS NULL"):
                    kids.setdefault(r["parent_id"], []).append(r["id"])
                i = 0
                while i < len(gone):
                    gone += [k for k in kids.get(gone[i], []) if k not in gone]
                    i += 1
                q = ",".join("?" * len(gone))
                ids = [r["id"] for r in c.execute(f"SELECT id FROM items WHERE deleted IS NULL AND location_id IN ({q})", gone).fetchall()]
                for iid in ids:
                    c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "delete", "cu locul", by, now))
                if ids:
                    c.execute(f"UPDATE items SET deleted=?, updated=? WHERE id IN ({','.join('?' * len(ids))})", (now, now, *ids))
                data["items"] = ids
            else:
                to = row["parent_id"] if contents == "up" else None
                moved = [r["id"] for r in c.execute("SELECT id FROM items WHERE deleted IS NULL AND location_id=?", (lid,)).fetchall()]
                for iid in moved:
                    c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "move", f"{lid}->{to}", by, now))
                c.execute("UPDATE items SET location_id=?, updated=?, last_moved=? WHERE location_id=? AND deleted IS NULL", (to, now, now, lid))
                kids = [r["id"] for r in c.execute("SELECT id FROM locations WHERE parent_id=? AND deleted IS NULL", (lid,)).fetchall()]
                c.execute("UPDATE locations SET parent_id=?, updated=? WHERE parent_id=? AND deleted IS NULL", (to, now, lid))
                data.update(moved_items=moved, moved_locs=kids, to=to)
            q = ",".join("?" * len(gone))
            data["trip_items"] = [[r["id"], r["trip_to"]] for r in c.execute(f"SELECT id, trip_to FROM items WHERE trip_to IN ({q})", gone)]
            data["trip_locs"] = [[r["id"], r["trip_to"]] for r in c.execute(f"SELECT id, trip_to FROM locations WHERE trip_to IN ({q})", gone)]
            c.execute(f"UPDATE items SET trip_to=NULL WHERE trip_to IN ({q})", gone)
            c.execute(f"UPDATE locations SET trip_to=NULL WHERE trip_to IN ({q})", gone)
            c.execute(f"UPDATE locations SET deleted=?, updated=? WHERE id IN ({q})", (now, now, *gone))
            data["locs"] = gone
            c.execute("INSERT OR IGNORE INTO trash(key,what,title,space,data,by,at) VALUES(?,?,?,?,?,?,?)",
                      (key or uuid.uuid4().hex, "place", title, space, json.dumps(data), by, now))
            return gone

    def save_item(self, data: dict, by: str = ""):
        fields = ["client_id", "location_id", "name", "description", "tags", "qty", "photo", "thumb", "out_note", "set_name",
                  "price", "bought", "warranty_until", "shop", "receipt", "trip_to",
                  "kind", "extra", "cond", "cond_note", "owner", "size", "expires", "note", "ean", "used", "fate", "fate_at", "ad",
                  "grp", "min_qty", "restock", "loan", "file"]
        vals = {k: data[k] for k in fields if k in data}
        for k in ("extra", "ad", "loan"):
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

    def set_extra(self, iid, extra: dict):
        """Only an item's details, without counting as a change someone made (1.5.6: the form of the medicines kept before)."""
        with self.conn() as c:
            c.execute("UPDATE items SET extra=? WHERE id=?", (json.dumps(extra, ensure_ascii=False), iid))

    def delete_item(self, iid, by="", key=None, title="", space="", trash=True):
        """Into the bin (30 days). trash=False: not a real delete (two places of the same thing merged into one,
        or "Anulează" right after adding it): nothing to show in the bin. A delete sent twice counts once."""
        now = time.time()
        with self.conn() as c:
            r = c.execute("SELECT name, deleted FROM items WHERE id=?", (iid,)).fetchone()
            if r is None or r["deleted"]:
                return False
            c.execute("UPDATE items SET deleted=?, updated=? WHERE id=?", (now, now, iid))
            c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "delete" if trash else "merge", "", by, now))
            if trash:
                c.execute("INSERT OR IGNORE INTO trash(key,what,title,space,data,by,at) VALUES(?,?,?,?,?,?,?)",
                          (key or uuid.uuid4().hex, "item", title or r["name"], space, json.dumps({"items": [iid]}), by, now))
            return True

    def restore_item(self, iid):
        with self.conn() as c:
            c.execute("UPDATE items SET deleted=NULL, updated=? WHERE id=?", (time.time(), iid))
            c.execute("DELETE FROM trash WHERE what='item' AND data=?", (json.dumps({"items": [iid]}),))

    # ---------- the bin (1.5) ----------
    def trash(self):
        """What is in the bin, newest first, with enough to show it: how many things and places, the first thing."""
        with self.conn() as c:
            rows = c.execute("SELECT * FROM trash ORDER BY at DESC").fetchall()
            out = []
            for t in rows:
                d = json.loads(t["data"] or "{}")
                items, locs = d.get("items") or [], d.get("locs") or []
                first = c.execute("SELECT * FROM items WHERE id=?", (items[0],)).fetchone() if items and t["what"] == "item" else None
                out.append({"key": t["key"], "what": t["what"], "title": t["title"], "space": t["space"], "by": t["by"], "at": t["at"],
                            "kind": d.get("kind", ""), "items": len(items), "places": len(locs),
                            "moved": len(d.get("moved_items") or []) + len(d.get("moved_locs") or []),
                            "first": self._row(first) if first and t["what"] == "item" else None})
            return out

    def restore(self, key):
        """Puts back what one delete took away: the places and things, the things that were moved one level up when
        their place was deleted (if they are still where they went), and their spots on the trip list. Something whose
        place was deleted meanwhile goes into the nearest place above it that still exists. Returns the entry or None."""
        now = time.time()
        with self.conn() as c:
            t = c.execute("SELECT * FROM trash WHERE key=?", (key,)).fetchone()
            if not t:
                return None
            d = json.loads(t["data"] or "{}")
            locs, items = d.get("locs") or [], d.get("items") or []
            for lid in locs:
                c.execute("UPDATE locations SET deleted=NULL, updated=? WHERE id=?", (now, lid))
                r = c.execute("SELECT kind, code, parent_id FROM locations WHERE id=?", (lid,)).fetchone()
                if r and r["kind"] == "box" and not r["code"]:   # its code went to a new box meanwhile
                    code = self._next_code(c, r["parent_id"])
                    c.execute("UPDATE locations SET code=? WHERE id=?", (code, lid))
                    self._bump_code(c, code)
            for iid in items:
                c.execute("UPDATE items SET deleted=NULL, updated=? WHERE id=?", (now, iid))
                c.execute("INSERT INTO history(item_id,action,detail,by,at) VALUES(?,?,?,?,?)", (iid, "restore", "", t["by"], now))
            top, to = (locs[0] if locs else None), d.get("to")
            for iid in d.get("moved_items") or []:
                c.execute("UPDATE items SET location_id=?, updated=?, last_moved=? WHERE id=? AND location_id IS ? AND deleted IS NULL",
                          (top, now, now, iid, to))
            for lid in d.get("moved_locs") or []:
                c.execute("UPDATE locations SET parent_id=?, updated=? WHERE id=? AND parent_id IS ? AND deleted IS NULL", (top, now, lid, to))
            for iid, tt in d.get("trip_items") or []:
                c.execute("UPDATE items SET trip_to=? WHERE id=? AND trip_to IS NULL", (tt, iid))
            for lid, tt in d.get("trip_locs") or []:
                c.execute("UPDATE locations SET trip_to=? WHERE id=? AND trip_to IS NULL", (tt, lid))
            places = {r["id"]: (r["parent_id"], r["deleted"]) for r in c.execute("SELECT id, parent_id, deleted FROM locations")}

            def alive(lid):
                seen = set()
                while lid in places and places[lid][1] is not None and lid not in seen:
                    seen.add(lid)
                    lid = places[lid][0]
                return lid if lid in places and places[lid][1] is None else None
            for lid in locs:
                p = places.get(lid, (None, None))[0]
                if p is not None and alive(p) != p:
                    c.execute("UPDATE locations SET parent_id=? WHERE id=?", (alive(p), lid))
            for iid in items:
                r = c.execute("SELECT location_id FROM items WHERE id=?", (iid,)).fetchone()
                if r and r["location_id"] is not None and alive(r["location_id"]) != r["location_id"]:
                    c.execute("UPDATE items SET location_id=? WHERE id=?", (alive(r["location_id"]), iid))
            c.execute("DELETE FROM trash WHERE key=?", (key,))
            return dict(t)

    def purge(self, older_than=None, keys=None):
        """Gone for good: the bin entries with these keys, or those older than that time; with older_than also what was
        deleted before the bin existed (1.4 and older) and merged duplicates. Returns the photo files no longer used."""
        with self.conn() as c:
            if keys is not None:
                rows = [r for k in keys for r in c.execute("SELECT * FROM trash WHERE key=?", (k,)).fetchall()]
            else:
                rows = c.execute("SELECT * FROM trash WHERE at < ?", (older_than,)).fetchall()
            item_ids, loc_ids = set(), set()
            for t in rows:
                d = json.loads(t["data"] or "{}")
                item_ids |= set(d.get("items") or [])
                loc_ids |= set(d.get("locs") or [])
                c.execute("DELETE FROM trash WHERE id=?", (t["id"],))
            if older_than is not None:
                kept = set()
                for t in c.execute("SELECT data FROM trash"):
                    kept |= set(json.loads(t["data"] or "{}").get("items") or [])
                item_ids |= {r["id"] for r in c.execute("SELECT id FROM items WHERE deleted IS NOT NULL AND deleted < ?", (older_than,))
                             if r["id"] not in kept}
            files = []
            for iid in item_ids:
                r = c.execute("SELECT photo, thumb, receipt, file FROM items WHERE id=? AND deleted IS NOT NULL", (iid,)).fetchone()
                if not r:
                    continue
                files += [r["photo"], r["thumb"], r["receipt"], r["file"]]
                for p in c.execute("SELECT file, thumb FROM photos WHERE item_id=?", (iid,)).fetchall():
                    files += [p["file"], p["thumb"]]
                c.execute("DELETE FROM photos WHERE item_id=?", (iid,))
                c.execute("DELETE FROM items WHERE id=?", (iid,))
                c.execute("DELETE FROM favorites WHERE ref=?", (f"i:{iid}",))
            for lid in loc_ids:
                r = c.execute("SELECT photo FROM locations WHERE id=? AND deleted IS NOT NULL", (lid,)).fetchone()
                if not r:
                    continue
                files.append(r["photo"])
                c.execute("DELETE FROM locations WHERE id=?", (lid,))
                c.execute("DELETE FROM favorites WHERE ref=?", (f"l:{lid}",))
            files = {f for f in files if f}
            if files:   # a file still used by something else stays
                used = set()
                for q in ("SELECT photo, thumb, receipt, file FROM items", "SELECT file, thumb FROM photos", "SELECT photo FROM locations"):
                    for r in c.execute(q):
                        used |= {v for v in r if v}
                files -= used
            return sorted(files)

    # ---------- the same thing in several places (1.5) ----------
    def group(self, grp):
        if not grp:
            return []
        with self.conn() as c:
            return [self._row(r) for r in c.execute("SELECT * FROM items WHERE grp=? AND deleted IS NULL ORDER BY id", (grp,))]

    # ---------- favourites (1.5) ----------
    def favorites(self, profile):
        with self.conn() as c:
            return [r["ref"] for r in c.execute("SELECT ref FROM favorites WHERE profile=? ORDER BY at", (profile or "",))]

    def set_favorite(self, profile, ref, on):
        with self.conn() as c:
            if on:
                c.execute("INSERT OR IGNORE INTO favorites(profile,ref,at) VALUES(?,?,?)", (profile or "", ref, time.time()))
            else:
                c.execute("DELETE FROM favorites WHERE profile=? AND ref=?", (profile or "", ref))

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

    def move_photos(self, src, dst):
        """1.5.9: the photos of one act go after those of another (two pages of one paper, read as one act).
        The first one keeps none; the files stay, now the other's."""
        now = time.time()
        with self.conn() as c:
            s = c.execute("SELECT photo, thumb FROM items WHERE id=?", (src,)).fetchone()
            d = c.execute("SELECT photo FROM items WHERE id=?", (dst,)).fetchone()
            if not s or not d or src == dst:
                return False
            files = ([(s["photo"], s["thumb"])] if s["photo"] else []) + \
                [(p["file"], p["thumb"]) for p in c.execute("SELECT file, thumb FROM photos WHERE item_id=? ORDER BY id", (src,))]
            c.execute("DELETE FROM photos WHERE item_id=?", (src,))
            c.execute("UPDATE items SET photo='', thumb='', updated=? WHERE id=?", (now, src))
            main = d["photo"]
            for f, t in files:
                if not main:   # it had no photo: the first one becomes its main photo
                    c.execute("UPDATE items SET photo=?, thumb=? WHERE id=?", (f, t, dst))
                    main = f
                else:
                    c.execute("INSERT INTO photos(item_id,file,thumb,created) VALUES(?,?,?,?)", (dst, f, t, now))
            c.execute("UPDATE items SET updated=? WHERE id=?", (now, dst))
            return True

    def split_photos(self, iid, at, new_iid):
        """1.5.9: the photos from the at-th on (0 = the main one) go to another act, in the same order (two papers
        read as one)."""
        now = time.time()
        with self.conn() as c:
            ps = c.execute("SELECT * FROM photos WHERE item_id=? ORDER BY id", (iid,)).fetchall()
            if not 1 <= at <= len(ps):
                return False
            moving = ps[at - 1:]
            c.execute("UPDATE items SET photo=?, thumb=?, updated=? WHERE id=?", (moving[0]["file"], moving[0]["thumb"], now, new_iid))
            c.execute("DELETE FROM photos WHERE id=?", (moving[0]["id"],))
            for p in moving[1:]:
                c.execute("UPDATE photos SET item_id=? WHERE id=?", (new_iid, p["id"]))
            c.execute("UPDATE items SET updated=? WHERE id=?", (now, iid))
            return True

    # ---------- papers photographed one after another (1.5.9) ----------
    def scan_page(self, batch, idx, n, item_id, place=None, mode="", by=""):
        """A page of a batch has arrived; the batch, with "got": how many of its pages are here."""
        with self.conn() as c:
            c.execute("INSERT OR IGNORE INTO scans(batch,n,place,mode,by,at) VALUES(?,?,?,?,?,?)",
                      (batch, n, place, mode, by, time.time()))
            c.execute("INSERT OR REPLACE INTO scan_pages(batch,idx,item_id) VALUES(?,?,?)", (batch, idx, item_id))
        return self.scan(batch)

    def scan(self, batch):
        with self.conn() as c:
            r = c.execute("SELECT * FROM scans WHERE batch=?", (batch,)).fetchone()
            if not r:
                return None
            pages = [dict(p) for p in c.execute("SELECT idx, item_id FROM scan_pages WHERE batch=? ORDER BY idx", (batch,))]
        d = dict(r)
        try:
            d["docs"] = json.loads(d["docs"] or "[]")
        except ValueError:
            d["docs"] = []
        d["pages"], d["got"] = pages, len(pages)
        return d

    def scans(self, since):
        """The batches started after that time, newest first."""
        with self.conn() as c:
            keys = [r["batch"] for r in c.execute("SELECT batch FROM scans WHERE at > ? ORDER BY at DESC", (since,))]
        return [self.scan(b) for b in keys]

    def scan_set(self, batch, **kv):
        if "docs" in kv:
            kv["docs"] = json.dumps(kv["docs"])
        with self.conn() as c:
            c.execute(f"UPDATE scans SET {','.join(k + '=?' for k in kv)} WHERE batch=?", (*kv.values(), batch))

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

    def set_share(self, pid, share, hide_from=None):
        with self.conn() as c:
            c.execute("UPDATE profiles SET share=? WHERE id=?", (1 if share else 0, pid))
            if hide_from is not None:
                c.execute("UPDATE profiles SET hide_from=? WHERE id=?", (",".join(hide_from), pid))

    # ---------- products by barcode ----------
    def barcode(self, code):
        with self.conn() as c:
            r = c.execute("SELECT * FROM barcodes WHERE code=?", (code,)).fetchone()
            return dict(r) if r else None

    def save_barcode(self, code, name, brand, image, source, info="", link=""):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO barcodes(code,name,brand,image,source,info,link,at) VALUES(?,?,?,?,?,?,?,?)",
                      (code, name, brand, image, source, info, link, time.time()))

    # ---------- 1.7.0: acts from mail ----------
    MAIL_COLS = ("profile", "address", "host", "port", "user", "secret", "since", "enabled", "state")

    def mail_accounts(self, profile=None):
        with self.conn() as c:
            q = (c.execute("SELECT * FROM mail_accounts WHERE profile=? ORDER BY id", (profile,)) if profile is not None
                 else c.execute("SELECT * FROM mail_accounts ORDER BY id"))
            out = []
            for r in q:
                d = dict(r)
                try:
                    d["state"] = json.loads(d.get("state") or "{}")
                except ValueError:
                    d["state"] = {}
                out.append(d)
            return out

    def mail_account(self, aid):
        return next((a for a in self.mail_accounts() if a["id"] == aid), None)

    def save_mail_account(self, data: dict):
        vals = {k: data[k] for k in self.MAIL_COLS if k in data}
        if isinstance(vals.get("state"), dict):
            vals["state"] = json.dumps(vals["state"], ensure_ascii=False)
        with self.conn() as c:
            if data.get("id"):
                if vals:
                    c.execute(f"UPDATE mail_accounts SET {','.join(f'{k}=?' for k in vals)} WHERE id=?", (*vals.values(), data["id"]))
                return data["id"]
            vals["created"] = time.time()
            return c.execute(f"INSERT INTO mail_accounts({','.join(vals)}) VALUES({','.join('?' for _ in vals)})",
                             tuple(vals.values())).lastrowid

    def delete_mail_account(self, aid):
        """The account and what it remembers of its mails; the acts it made stay."""
        with self.conn() as c:
            c.execute("DELETE FROM mail_msgs WHERE acc=?", (aid,))
            c.execute("DELETE FROM mail_accounts WHERE id=?", (aid,))

    def mail_seen(self, acc, keys) -> set:
        keys = list(keys)
        out = set()
        with self.conn() as c:
            for i in range(0, len(keys), 400):
                part = keys[i:i + 400]
                out |= {r[0] for r in c.execute(f"SELECT mkey FROM mail_msgs WHERE acc=? AND mkey IN ({','.join('?' for _ in part)})",
                                                (acc, *part))}
        return out

    def mail_add(self, acc, rows):
        """New mails that may be acts. A mail already known keeps what it has; one still to be read gets where it is now
        (the server numbered its mails anew)."""
        now = time.time()
        with self.conn() as c:
            c.executemany("INSERT INTO mail_msgs(acc,mkey,folder,uidv,uid,date,sender,subject,size,status,why,at) "
                          "VALUES(?,?,?,?,?,?,?,?,?,'cand',?,?) ON CONFLICT(acc,mkey) DO UPDATE SET folder=excluded.folder, "
                          "uidv=excluded.uidv, uid=excluded.uid WHERE mail_msgs.status='cand'",
                          [(acc, r["mkey"], r["folder"], r["uidv"], r["uid"], r["date"], r["sender"], r["subject"], r["size"],
                            r["why"], now) for r in rows])

    def mail_delete(self, acc, mkey):
        with self.conn() as c:
            c.execute("DELETE FROM mail_msgs WHERE acc=? AND mkey=?", (acc, mkey))

    def mail_todo(self, acc, n, tries=3):
        """The mails still to be read by the AI, the newest first."""
        with self.conn() as c:
            return [dict(r) for r in c.execute("SELECT * FROM mail_msgs WHERE acc=? AND status='cand' AND tries<? "
                                               "ORDER BY date DESC LIMIT ?", (acc, tries, n))]

    def mail_set(self, acc, mkey, **kv):
        if "acts" in kv and not isinstance(kv["acts"], str):
            kv["acts"] = json.dumps(kv["acts"])
        kv["at"] = time.time()
        with self.conn() as c:
            c.execute(f"UPDATE mail_msgs SET {','.join(f'{k}=?' for k in kv)} WHERE acc=? AND mkey=?", (*kv.values(), acc, mkey))

    def mail_row_for(self, acc, iid, subj=""):
        """1.7.6: the mail an act was made from (to open it again), or None: the one with the subject the act keeps, else
        the first one that brought it (the same PDF can come again in a later mail: that one is not made into an act)."""
        found = []
        with self.conn() as c:
            for r in c.execute("SELECT * FROM mail_msgs WHERE acc=? AND status='act' AND acts LIKE ? ORDER BY date",
                               (acc, f"%{int(iid)}%")):
                try:
                    if int(iid) in [int(x) for x in json.loads(r["acts"] or "[]")]:
                        found.append(dict(r))
                except (TypeError, ValueError):
                    continue
        return next((r for r in found if subj and r["subject"] == subj), found[0] if found else None)

    def mail_counts(self, acc) -> dict:
        with self.conn() as c:
            return {r[0]: r[1] for r in c.execute("SELECT status, COUNT(*) FROM mail_msgs WHERE acc=? GROUP BY status", (acc,))}

    def mail_requeue_ai(self):
        """1.7.4, once: the mails given up on because of the AI get all their tries again (not those that could not be
        read at all)."""
        with self.conn() as c:
            c.execute("UPDATE mail_msgs SET status='cand', tries=0 WHERE status='err' AND COALESCE(why,'') <> 'mailul n-a putut fi citit'")
            c.execute("UPDATE mail_msgs SET tries=0 WHERE status='cand'")

    def mail_retry_errors(self, acc):
        """„Încearcă iar”: the mails that could not be read get three more tries."""
        with self.conn() as c:
            c.execute("UPDATE mail_msgs SET status='cand', tries=0 WHERE acc=? AND status='err'", (acc,))

    def mail_files(self, sha) -> list:
        """The acts that already have this PDF (not in the bin)."""
        with self.conn() as c:
            return [r[0] for r in c.execute("SELECT f.item_id FROM mail_files f JOIN items i ON i.id=f.item_id "
                                            "WHERE f.sha=? AND i.deleted IS NULL ORDER BY f.item_id", (sha,))]

    def add_mail_file(self, sha, item_id):
        with self.conn() as c:
            c.execute("INSERT OR IGNORE INTO mail_files(sha,item_id) VALUES(?,?)", (sha, item_id))

    # ---------- 1.7.7: what each act holds ----------
    def prints(self) -> dict:
        """item_id → its print (the acts in the bin too: they are left out by whoever asks)."""
        with self.conn() as c:
            return {r["item_id"]: dict(r) for r in c.execute("SELECT * FROM act_prints")}

    def set_print(self, iid, src, p: dict):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO act_prints(item_id,src,pages,tlen,text,img,file,at) VALUES(?,?,?,?,?,?,?,?)",
                      (iid, src, int(p.get("pages") or 0), int(p.get("tlen") or 0), p.get("text") or "", p.get("img") or "",
                       p.get("file") or "", time.time()))

    def prints_gone(self):
        """The prints of things deleted for good."""
        with self.conn() as c:
            c.execute("DELETE FROM act_prints WHERE item_id NOT IN (SELECT id FROM items)")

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
