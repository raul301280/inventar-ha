"""1.7.0: the acts that come by mail, read from the person's own mailbox over IMAP.

Nothing in the mailbox changes: a folder is opened read-only (EXAMINE) and a message is fetched with BODY.PEEK, so it
stays read or unread as it was; nothing is moved, flagged or deleted. Everything here blocks (imaplib, pdftotext): the
app calls it in a thread."""
import base64
import datetime as dt
import email
import email.policy
import glob
import hashlib
import imaplib
import io
import re
import socket
import ssl
import subprocess
import tempfile
import unicodedata
from email.header import decode_header, make_header
from email.utils import parseaddr, parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote

from PIL import Image, ImageDraw, ImageFont

# the usual providers: their IMAP server, from the domain of the address
PROVIDERS = {
    "gmail": ("Gmail", "imap.gmail.com", ("gmail.com", "googlemail.com")),
    "gmx": ("GMX", "imap.gmx.net", ("gmx.de", "gmx.net", "gmx.at", "gmx.ch", "gmx.com", "gmx.eu", "gmx.fr", "gmx.co.uk")),
    "webde": ("WEB.DE", "imap.web.de", ("web.de",)),
    "yahoo": ("Yahoo", "imap.mail.yahoo.com", ("yahoo.com", "yahoo.de", "yahoo.ro", "yahoo.co.uk", "yahoo.fr", "yahoo.it",
                                               "yahoo.es", "ymail.com", "rocketmail.com")),
    "outlook": ("Outlook", "outlook.office365.com", ("outlook.com", "outlook.de", "hotmail.com", "hotmail.de", "hotmail.co.uk",
                                                    "live.com", "live.de", "msn.com")),
    "tonline": ("T-Online", "secureimap.t-online.de", ("t-online.de", "magenta.de")),
    "icloud": ("iCloud", "imap.mail.me.com", ("icloud.com", "me.com", "mac.com")),
    "aol": ("AOL", "imap.aol.com", ("aol.com", "aol.de")),
    "posteo": ("Posteo", "posteo.de", ("posteo.de", "posteo.net")),
    "mailbox": ("mailbox.org", "imap.mailbox.org", ("mailbox.org",)),
    "freenet": ("freenet", "mx.freenet.de", ("freenet.de",)),
}
# Microsoft takes only its own sign-in (OAuth) from an app like this one, not a password
NO_PASSWORD = {"outlook"}
# addresses of people, not of firms: never learned as „a sender of acts”
PERSONAL = {d for _, _, ds in PROVIDERS.values() for d in ds}
LOCAL = ("127.0.0.1", "localhost", "::1")


class MailError(Exception):
    """str(e) is for the log; e.human for the person. auth: the address or the password is not right (trying again
    the same way does not help, and too many tries can lock the account). gone: that folder is not there any more."""

    def __init__(self, detail, human, auth=False, gone=False):
        super().__init__(detail)
        self.human = human
        self.auth = auth
        self.gone = gone


# a search can answer with the numbers of a hundred thousand mails on one line: imaplib stops at one million bytes
imaplib._MAXLINE = max(getattr(imaplib, "_MAXLINE", 0), 20_000_000)


def _short(e, n=200) -> str:
    return " ".join(str(e).split())[:n]


def fold(s) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).replace("ß", "ss")
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


def domain(address: str) -> str:
    return str(address or "").rsplit("@", 1)[-1].strip().lower() if "@" in str(address or "") else ""


def provider(address: str) -> str:
    d = domain(address)
    return next((k for k, (_, _, ds) in PROVIDERS.items() if d in ds), "")


def guess_host(address: str) -> str:
    p = provider(address)
    if p:
        return PROVIDERS[p][1]
    d = domain(address)
    return f"imap.{d}" if "." in d else ""


def base_domain(d: str) -> str:
    """rechnung.telekom.de → telekom.de (co.uk-like endings keep three parts)."""
    p = [x for x in d.lower().split(".") if x]
    if len(p) >= 3 and len(p[-2]) <= 3 and len(p[-1]) == 2:
        return ".".join(p[-3:])
    return ".".join(p[-2:])


# ---------------- the connection ----------------

def connect(host: str, port: int, user: str, password: str, timeout: int = 45):
    host = (host or "").strip()
    port = int(port or 993)
    try:
        if host in LOCAL and port != 993:   # the tests only: a fake server on this computer, without TLS
            conn = imaplib.IMAP4(host, port, timeout=timeout)
        else:
            conn = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=timeout)
    except socket.gaierror as e:
        raise MailError(f"{host}: {e}", f"Nu găsesc serverul de mail „{host}”. Verifică adresa serverului.")
    except ssl.SSLCertVerificationError as e:
        raise MailError(f"{host}: {e}", f"Serverul „{host}” n-are un certificat bun: nu-i trimit parola.")
    except (OSError, ssl.SSLError, imaplib.IMAP4.error) as e:
        raise MailError(f"{host}: {e!r}", "Nu ajung la serverul de mail acum (internetul Home Assistant-ului, sau serverul).")
    try:
        conn.login(user, password)
    except UnicodeEncodeError:
        close(conn)
        raise MailError("password not ascii", "Parola are litere pe care serverul nu le primește. Fă o parolă de aplicație.", auth=True)
    except imaplib.IMAP4.error as e:
        close(conn)
        msg = _short(e)
        if re.search(r"(?i)application-specific password|app(lication)? password", msg):
            human = "Gmail cere o parolă de aplicație, nu parola contului. Pașii sunt mai jos."
        elif re.search(r"(?i)imap.{0,30}(disabled|not enabled|deaktiviert|nicht (freigeschaltet|aktiviert))", msg):
            human = "La contul ăsta accesul IMAP e oprit: pornește-l în setările mailului (pașii sunt mai jos)."
        elif re.search(r"(?i)too many|rate|temporar|try again", msg):
            raise MailError(f"login {host}: {msg}", "Serverul de mail nu primește acum logări. Mai încerc mai târziu.")
        else:
            human = "Adresa sau parola nu sunt bune (sau accesul IMAP e oprit la contul ăsta)."
        raise MailError(f"login {host}: {msg}", human, auth=True)
    except (OSError, ssl.SSLError) as e:
        raise MailError(f"login {host}: {e!r}", "Legătura cu serverul de mail s-a rupt. Mai încerc mai târziu.")
    return conn


def close(conn):
    try:
        conn.logout()
    except Exception:
        pass


def is_gmail(conn) -> bool:
    return "X-GM-EXT-1" in (getattr(conn, "capabilities", ()) or ())


# ---------------- folders ----------------

_LIST = re.compile(rb'^\((?P<flags>[^)]*)\)\s+(?P<delim>"(?:[^"\\]|\\.)*"|NIL)\s+(?P<name>.+)$')
SKIP_FLAGS = {"\\sent", "\\drafts", "\\junk", "\\trash", "\\noselect", "\\nonexistent", "\\all", "\\flagged", "\\important"}
# folders of mail sent, drafts, spam, the bin, notes and calendars, by their name when the server gives no flag
SKIP_NAMES = ("sent", "gesendet", "trimis", "envoy", "draft", "entwurf", "ciorn", "spam", "junk", "unwanted", "trash",
              "papierkorb", "gelosch", "geloesch", "deleted", "outbox", "postausgang", "archiv/gesendet")   # the name begins so
SKIP_EXACT = {"cos", "cos de gunoi", "cosul de gunoi", "bulk", "bulk mail", "ausgang", "notes", "notizen", "calendar",
              "kalender", "contacts", "kontakte", "tasks", "aufgaben", "chats", "journal"}   # the whole name ("Costuri" stays)


def utf7_decode(name: str) -> str:
    """A folder name as the server sends it (modified UTF-7: „Entw&APw-rfe”) → „Entwürfe”."""
    def dec(m):
        s = m.group(1)
        if not s:
            return "&"
        b = s.replace(",", "/")
        try:
            return base64.b64decode(b + "=" * (-len(b) % 4)).decode("utf-16-be")
        except Exception:
            return m.group(0)
    return re.sub(r"&([A-Za-z0-9+,]*)-", dec, name)


def mbox_arg(name: str) -> str:
    return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _unquote(b: bytes) -> str:
    s = b.strip()
    if s.startswith(b'"') and s.endswith(b'"') and len(s) >= 2:
        s = re.sub(rb"\\(.)", rb"\1", s[1:-1])
    return s.decode("ascii", "replace")


def folders(conn, gmail: bool) -> list:
    """The folders to read. Gmail: „All Mail” (its name depends on the language: the server marks it \\All), the
    inbox only when it is not shown over IMAP. Others: the inbox and his own folders, without sent mail, drafts, spam
    and the bin."""
    typ, data = conn.list()
    rows = []
    for raw in data or []:
        if raw is None:
            continue
        if isinstance(raw, tuple):   # a name sent as a literal
            fm = re.match(rb"^\(([^)]*)\)", raw[0] or b"")
            flags, name = (fm.group(1) if fm else b""), (raw[1] or b"").decode("ascii", "replace")
        else:
            m = _LIST.match(raw)
            if not m:
                continue
            flags, name = m.group("flags"), _unquote(m.group("name"))
        rows.append((name, {f.lower() for f in flags.decode("ascii", "replace").split()}))
    if gmail:
        alls = [n for n, fl in rows if "\\all" in fl]
        return alls[:1] or ["INBOX"]
    out = []
    for name, fl in rows:
        if fl & SKIP_FLAGS:
            continue
        leaf = fold(re.split(r"[/.]", utf7_decode(name))[-1]).strip()
        if name.upper() != "INBOX" and (leaf.startswith(SKIP_NAMES) or leaf in SKIP_EXACT
                                        or fold(utf7_decode(name)).startswith(SKIP_NAMES)):
            continue
        out.append(name)
    if not any(n.upper() == "INBOX" for n in out):
        out.insert(0, "INBOX")
    inbox = [n for n in out if n.upper() == "INBOX"]
    return inbox + [n for n in out if n.upper() != "INBOX"][:40]


def examine(conn, folder: str) -> tuple:
    """Opens the folder read-only: (its UIDVALIDITY, which changes when the server numbers its mails anew; its
    UIDNEXT, the number the next mail will get, or 0 when the server does not say)."""
    typ, data = conn.select(mbox_arg(folder), readonly=True)
    if typ != "OK":
        raise MailError(f"examine {folder}: {data}", f"Nu pot deschide dosarul „{utf7_decode(folder)}” din mail.", gone=True)
    out = []
    for key in ("UIDVALIDITY", "UIDNEXT"):
        v = conn.response(key)[1]
        try:
            out.append(int((v or [b"0"])[-1] or 0))
        except (TypeError, ValueError):
            out.append(0)
    return tuple(out)


MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
GMAIL_SKIP = "-in:sent -in:drafts -in:spam -in:trash -in:chats -category:promotions -category:social -category:forums"
GMAIL_PROMO_PDF = "category:promotions has:attachment filename:pdf"   # an invoice that landed among the ads


def _q(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _search(conn, crit) -> list:
    typ, data = conn.uid("SEARCH", *crit)
    if typ != "OK":
        raise MailError(f"search {crit}: {data}", "Serverul de mail n-a putut căuta mailurile acum.")
    return [int(x) for x in b" ".join(d for d in data or [] if isinstance(d, bytes)).split() if x.isdigit()]


def search(conn, gmail: bool, since: str = "", lo: int = 1, hi: int = 0) -> list:
    """The UIDs from lo up to hi (0 = the newest) that may hold an act, oldest first. since: 'YYYY-MM-DD' or ''. Gmail
    leaves out what it already knows is not one: sent mail, spam, the bin, ads and social networks (but not an ad
    with a PDF). („UID 900:*” also gives the newest mail when it is below 900: the range is checked here again.)"""
    lo = max(1, int(lo))
    if hi and hi < lo:
        return []
    crit = ["UID", f"{lo}:{int(hi) if hi else '*'}"]
    day = None
    if since:
        try:
            day = dt.date.fromisoformat(since[:10])
        except ValueError:
            day = None
    if gmail:
        after = f" after:{day:%Y/%m/%d}" if day else ""
        found = set(_search(conn, crit + ["X-GM-RAW", _q(GMAIL_SKIP + after)]))
        found |= set(_search(conn, crit + ["X-GM-RAW", _q(GMAIL_PROMO_PDF + after)]))
    else:
        if day:
            crit += ["SINCE", f"{day.day:02d}-{MONTHS[day.month - 1]}-{day.year}"]
        found = set(_search(conn, crit))
    return sorted(u for u in found if u >= lo and (not hi or u <= hi))


def _uidset(uids) -> str:
    """1,2,3,5 → 1:3,5"""
    out, s = [], sorted(set(uids))
    i = 0
    while i < len(s):
        j = i
        while j + 1 < len(s) and s[j + 1] == s[j] + 1:
            j += 1
        out.append(str(s[i]) if i == j else f"{s[i]}:{s[j]}")
        i = j + 1
    return ",".join(out)


def _fetch_parts(data) -> list:
    """imaplib's FETCH answer → [(the attributes, the literal)], one per message; a server may put attributes after the
    literal too (they come in the next line)."""
    out, cur = [], None
    for d in data or []:
        if isinstance(d, tuple):
            if cur:
                out.append(cur)
            cur = [d[0] or b"", d[1]]
        elif isinstance(d, bytes):
            if cur is not None and not re.match(rb"^\d+ \(", d):
                cur[0] += b" " + d
            else:
                if cur:
                    out.append(cur)
                cur = [d, None]
    if cur:
        out.append(cur)
    return out


def _num(meta: bytes, key: bytes):
    m = re.search(rb"(?:^|[\s(])" + re.escape(key) + rb"\s+(\d+)", meta or b"")
    return int(m.group(1)) if m else None


def _hdr(msg, name: str) -> str:
    try:
        v = msg.get(name)
        return " ".join(str(v).split()) if v is not None else ""
    except Exception:   # a header the parser cannot read: decoded by hand
        try:
            raw = msg.get_all(name, failobj=[""])[0]
            return " ".join(str(make_header(decode_header(str(raw)))).split())
        except Exception:
            return ""


def _when(msg, meta: bytes = b"") -> float:
    try:
        d = parsedate_to_datetime(_hdr(msg, "date"))
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return d.timestamp()
    except Exception:
        pass
    t = imaplib.Internaldate2tuple(meta) if meta else None
    if t:
        import time as _t
        return _t.mktime(t)
    return 0.0


def _msgid(v: str) -> str:
    v = (v or "").strip()
    m = re.search(r"<([^<>\s]+)>", v)
    return (m.group(1) if m else v.strip("<> "))[:200]


HDR = "FROM SUBJECT DATE MESSAGE-ID CONTENT-TYPE LIST-UNSUBSCRIBE PRECEDENCE AUTO-SUBMITTED"


def headers(conn, uids, gmail: bool) -> list:
    """The headers that tell whether a mail may be an act, for these UIDs (one question to the server)."""
    if not uids:
        return []
    gm = " X-GM-MSGID X-GM-THRID" if gmail else ""
    typ, data = conn.uid("FETCH", _uidset(uids), f"(UID RFC822.SIZE INTERNALDATE{gm} BODY.PEEK[HEADER.FIELDS ({HDR})])")
    if typ != "OK":
        raise MailError(f"fetch headers: {data}", "Serverul de mail n-a dat mailurile acum.")
    out = []
    for meta, lit in _fetch_parts(data):
        uid = _num(meta, b"UID")
        if uid is None:
            continue
        h = email.message_from_bytes(lit or b"", policy=email.policy.default)
        ctype = ""
        try:
            ctype = h.get_content_type() if h.get("content-type") else "text/plain"
        except Exception:
            ctype = "text/plain"
        prec = _hdr(h, "precedence").lower()
        out.append({"uid": uid, "size": _num(meta, b"RFC822.SIZE") or 0, "gmid": _num(meta, b"X-GM-MSGID"),
                    "from": _hdr(h, "from")[:300], "subject": _hdr(h, "subject")[:300], "date": _when(h, meta),
                    "msgid": _msgid(_hdr(h, "message-id")), "ctype": ctype, "unsub": bool(_hdr(h, "list-unsubscribe")),
                    "bulk": prec in ("bulk", "list", "junk")})
    return out


def fetch_raw(conn, uid: int):
    typ, data = conn.uid("FETCH", str(uid), "(UID BODY.PEEK[])")
    if typ != "OK":
        raise MailError(f"fetch {uid}: {data}", "Serverul de mail n-a dat mailul acum.")
    for meta, lit in _fetch_parts(data):
        if _num(meta, b"UID") == uid and lit is not None:
            return lit
    return None


def key_of(h: dict, folder: str, uidv: int) -> str:
    """The same mail always has the same key: Gmail's own id, else its Message-ID (a copy of it in another folder is
    the same mail), else where it is."""
    if h.get("gmid"):
        return f"g{h['gmid']}"
    if h.get("msgid"):
        return "m" + hashlib.sha1(h["msgid"].encode("utf-8", "replace")).hexdigest()[:24]
    return "u" + hashlib.sha1(f"{folder}|{uidv}|{h['uid']}".encode()).hexdigest()[:24]


# ---------------- which mails may be acts (from the headers only: nothing is downloaded for the others) ----------------

DOC_WORDS = re.compile(
    r"rechnung|faktura|factur|invoice|receipt|quittung|\bbeleg|kassenbon|gutschrift|mahnung|zahlungserinnerung|lastschrift|"
    r"kontoauszug|abrechnung|abschlag|vertrag|kundigung|bescheid|steuer|finanzamt|elster|lohnsteuer|lohnabrechnung|gehalt|payslip|"
    r"versicherung|\bpolice\b|beitragsrechnung|beitragsanpassung|beitragsbescheinigung|renteninformation|rentenbescheid|"
    r"bescheinigung|auftragsbestatigung|bestellbestatigung|buchungsbestatigung|zahlungsbestatigung|lieferschein|garantie|"
    r"gewahrleistung|urkunde|zulassung|kfz-steuer|hauptuntersuchung|darlehen|kreditvertrag|tilgungsplan|mietvertrag|"
    r"nebenkosten|chitant|bon fiscal|contract|asigur|polita|extras de cont|impozit|\banaf\b|salariu|fluturas|pensie|"
    r"adeverint|certificat|\bstatement\b|\bpolicy\b|\btax\b|warranty|certificate|order confirmation|confirmare comanda")


def rule(h: dict, learned=frozenset()) -> tuple:
    """('cand', why) when a mail may be an act and is worth a look by the AI, else ('skip', why). From the headers
    only. A mail from a person (an address at Gmail, GMX…) is looked at only when its subject says it is an act: the
    mails of family and friends are not downloaded, nor shown to the AI."""
    addr = parseaddr(h.get("from") or "")[1].lower()
    dom = domain(addr)
    if re.match(r"(mailer-daemon|postmaster)@", addr) or h.get("ctype") == "multipart/report":
        return "skip", "răspuns automat al unui server"
    words = bool(DOC_WORDS.search(fold(h.get("subject"))))
    if dom in PERSONAL:
        return ("cand", "subiectul pare de act") if words else ("skip", "mail de la o persoană")
    if words:
        return "cand", "subiectul pare de act"
    if dom and (dom in learned or base_domain(dom) in learned):
        return "cand", "de la cineva care a mai trimis acte"
    if h.get("unsub") or h.get("bulk"):
        return "skip", "newsletter sau reclamă"
    if h.get("ctype") in ("multipart/mixed", "application/pdf"):
        return "cand", "are atașament"
    return "skip", "fără atașament și fără cuvinte de act"


# ---------------- a mail: its text and its files ----------------

class _Text(HTMLParser):
    BLOCK = {"p", "div", "br", "tr", "li", "ul", "ol", "table", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article",
             "header", "footer", "blockquote", "hr", "dt", "dd", "center"}
    HIDE = {"script", "style", "head", "title", "noscript", "template"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in self.HIDE:
            self.skip += 1
        elif tag in self.BLOCK:
            self.out.append("\n")
        elif tag in ("td", "th"):
            self.out.append("  ")

    def handle_endtag(self, tag):
        if tag in self.HIDE:
            self.skip = max(0, self.skip - 1)
        elif tag in self.BLOCK:
            self.out.append("\n")

    def handle_data(self, d):
        if not self.skip:
            self.out.append(d)


_INVISIBLE = re.compile("[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")


def clean_text(t: str, most: int = 40000) -> str:
    t = _INVISIBLE.sub("", str(t or "")).replace("\xa0", " ").replace("\r\n", "\n").replace("\r", "\n")
    lines = [" ".join(ln.split()) for ln in t.split("\n")]
    out, blank = [], 0
    for ln in lines:
        if ln:
            out.append(ln)
            blank = 0
        elif out and blank < 1:
            out.append("")
            blank += 1
    return "\n".join(out).strip()[:most]


def html_to_text(h: str) -> str:
    p = _Text()
    try:
        p.feed(h or "")
        p.close()
    except Exception:
        pass
    return clean_text("".join(p.out))


def _part_text(part) -> str:
    try:
        return str(part.get_content())
    except Exception:
        raw = part.get_payload(decode=True) or b""
        cs = part.get_content_charset() or "utf-8"
        try:
            return raw.decode(cs, "replace")
        except LookupError:
            return raw.decode("utf-8", "replace")


def _fname(part) -> str:
    try:
        n = part.get_filename()
    except Exception:
        n = None
    return " ".join(str(n).split())[:120] if n else ""


IMAGE_TYPES = ("image/jpeg", "image/png", "image/webp")


def parse(raw: bytes) -> dict:
    """A whole mail → who sent it, the subject, the date, its text and the files that can be acts (PDFs, pictures of
    papers); the other files only by name. Logos and pictures inside the text are left out."""
    msg = email.message_from_bytes(raw or b"", policy=email.policy.default)
    name, addr = parseaddr(_hdr(msg, "from"))
    plain = html = None
    atts, others = [], []
    for part in msg.walk():
        if part.is_multipart():
            continue
        ctype = part.get_content_type()
        try:
            disp = part.get_content_disposition()
        except Exception:
            disp = None
        fname = _fname(part)
        if ctype in ("text/plain", "text/html") and disp != "attachment" and not fname:
            txt = _part_text(part)
            if ctype == "text/plain" and plain is None:
                plain = txt
            elif ctype == "text/html" and html is None:
                html = txt
            continue
        try:
            data = part.get_payload(decode=True) or b""
        except Exception:
            data = b""
        if not data:
            continue
        low = fname.lower()
        if ctype == "application/pdf" or low.endswith(".pdf") or data[:5] == b"%PDF-":
            atts.append({"name": fname or "act.pdf", "kind": "pdf", "data": data})
        elif ctype in IMAGE_TYPES and len(data) >= 40_000 and not (part.get("content-id") and disp != "attachment"):
            atts.append({"name": fname or "poza.jpg", "kind": "image", "data": data})
        elif fname and ctype not in ("text/calendar", "application/ics") and not ctype.startswith("image/"):
            others.append(fname)
    text = plain if plain and len(plain.strip()) >= 200 else (html_to_text(html) if html else "") or (plain or "")
    return {"from_name": " ".join(str(name).split())[:120], "from": addr[:200], "subject": _hdr(msg, "subject")[:300],
            "date": _when(msg), "msgid": _msgid(_hdr(msg, "message-id")), "text": clean_text(text), "atts": atts[:12],
            "others": others[:8]}


def _att_parts(msg) -> list:
    """1.7.6: the files of a mail as the person sees them (every attached file; not the text, not the logos inside it)."""
    out = []
    for part in msg.walk():
        if part.is_multipart():
            continue
        ctype = part.get_content_type()
        try:
            disp = part.get_content_disposition()
        except Exception:
            disp = None
        fname = _fname(part)
        if ctype in ("text/plain", "text/html") and disp != "attachment" and not fname:
            continue
        if not fname and disp != "attachment":   # a picture inside the text (a logo) or a part without a name
            continue
        out.append((part, fname or "fisier", ctype))
    return out


def read_mail(raw: bytes) -> dict:
    """1.7.6: a whole mail to look at in the app: who sent it, to whom, when, the subject, its text (not the HTML, so
    nothing is loaded from the internet) and its files by name and size."""
    msg = email.message_from_bytes(raw or b"", policy=email.policy.default)
    plain = html = None
    for part in msg.walk():
        if part.is_multipart() or _fname(part):
            continue
        try:
            disp = part.get_content_disposition()
        except Exception:
            disp = None
        if disp == "attachment":
            continue
        ctype = part.get_content_type()
        if ctype == "text/plain" and plain is None:
            plain = _part_text(part)
        elif ctype == "text/html" and html is None:
            html = _part_text(part)
    text = plain if plain and plain.strip() else (html_to_text(html) if html else "")
    atts = []
    for n, (part, name, ctype) in enumerate(_att_parts(msg), 1):
        try:
            size = len(part.get_payload(decode=True) or b"")
        except Exception:
            size = 0
        atts.append({"n": n, "name": name, "type": ctype, "size": size})
    return {"from": _hdr(msg, "from")[:300], "to": _hdr(msg, "to")[:600], "cc": _hdr(msg, "cc")[:600],
            "subject": _hdr(msg, "subject")[:300], "date": _when(msg), "msgid": _msgid(_hdr(msg, "message-id")),
            "text": clean_text(text, 60000), "atts": atts[:30]}


def mail_file(raw: bytes, n: int):
    """1.7.6: the n-th file of a mail (as read_mail numbers them): (name, type, bytes), or None."""
    msg = email.message_from_bytes(raw or b"", policy=email.policy.default)
    parts = _att_parts(msg)
    if not 1 <= n <= len(parts):
        return None
    part, name, ctype = parts[n - 1]
    try:
        return name, ctype, part.get_payload(decode=True) or b""
    except Exception:
        return None


def find_msgid(conn, msgid: str) -> list:
    """1.7.6: where a mail is now in the open folder, by its Message-ID (it was moved, or the folder numbered anew)."""
    return _search(conn, ["HEADER", "Message-ID", _q(msgid)]) if msgid else []


def pdf_info(data: bytes) -> tuple:
    """(the text of its first two pages, how many pages, locked with a password)."""
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "a.pdf"
        f.write_bytes(data)
        try:
            out = subprocess.run(["pdfinfo", str(f)], capture_output=True, timeout=30, text=True, errors="replace")
        except Exception:
            return "", 0, False
        m = re.search(r"^Pages:\s+(\d+)", out.stdout, re.M)
        if not m:
            return "", 0, bool(re.search(r"(?i)password", out.stderr))
        try:
            t = subprocess.run(["pdftotext", "-l", "2", "-enc", "UTF-8", str(f), "-"], capture_output=True, timeout=60).stdout
            text = clean_text(t.decode("utf-8", "replace"), 6000)
        except Exception:
            text = ""
        return text, int(m.group(1)), False


def pdf_preview(data: bytes, side: int = 1200):
    """The first page of a PDF as a JPEG (its longer side `side` px), or None (locked, damaged)."""
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "a.pdf"
        f.write_bytes(data)
        try:
            subprocess.run(["pdftoppm", "-f", "1", "-l", "1", "-scale-to", str(side), "-jpeg", "-jpegopt", "quality=80",
                            "-singlefile", str(f), str(Path(d) / "p")], check=True, timeout=120, capture_output=True)
            return (Path(d) / "p.jpg").read_bytes()
        except Exception:
            return None


# ---------------- a mail without a file: its text becomes the act's PDF ----------------

_FONTS: dict = {}


def _font(size: int, bold: bool = False):
    k = (size, bold)
    if k not in _FONTS:
        name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
        found = sorted(glob.glob(f"/usr/share/fonts/**/{name}", recursive=True))
        try:
            _FONTS[k] = ImageFont.truetype(found[0], size) if found else ImageFont.load_default(size)
        except Exception:
            _FONTS[k] = ImageFont.load_default()
    return _FONTS[k]


def _wrap(text: str, font, width: float) -> list:
    words, lines, cur = str(text or "").split(" "), [], ""
    for w in words:
        t = (cur + " " + w) if cur else w
        if font.getlength(t) <= width:
            cur = t
            continue
        if cur:
            lines.append(cur)
        while font.getlength(w) > width:   # a word (a link) longer than the line: cut
            n = max(1, int(len(w) * width / max(1.0, font.getlength(w))) - 1)
            lines.append(w[:n])
            w = w[n:]
        cur = w
    if cur or not lines:
        lines.append(cur)
    return lines


A4 = (1654, 2339)   # 200 dpi


def mail_pages(head: list, text: str, most: int = 12) -> list:
    """The mail as A4 pages (pictures, 200 dpi): who sent it, when, the subject, then its text."""
    W, H = A4
    M, lh = 140, 42
    f, fb, fs = _font(30), _font(30, True), _font(24)
    pages = []
    state = {"y": M}

    def new():
        img = Image.new("L", A4, 255)
        pages.append((img, ImageDraw.Draw(img)))
        state["y"] = M

    new()
    for label, val in head:
        img, dr = pages[-1]
        lw = dr.textlength(label + " ", font=fb)
        dr.text((M, state["y"]), label, font=fb, fill=0)
        for ln in _wrap(val, f, W - 2 * M - lw)[:3]:
            dr.text((M + lw, state["y"]), ln, font=f, fill=0)
            state["y"] += lh
    pages[-1][1].line((M, state["y"] + 8, W - M, state["y"] + 8), fill=0, width=3)
    state["y"] += 40
    cut = False
    for para in (text or "").split("\n"):
        for ln in _wrap(para, f, W - 2 * M):
            if state["y"] + lh > H - M:
                if len(pages) >= most:
                    cut = True
                    break
                new()
            pages[-1][1].text((M, state["y"]), ln, font=f, fill=0)
            state["y"] += lh
        if cut:
            break
    if cut:
        pages[-1][1].text((M, H - M + 10), "… (restul e în mail)", font=fs, fill=0)
    n = len(pages)
    for k, (img, dr) in enumerate(pages, 1):
        if n > 1:
            t = f"{k} / {n}"
            dr.text((W - M - dr.textlength(t, font=fs), H - M + 50), t, font=fs, fill=0)
    return [p[0] for p in pages]


def mail_pdf(head: list, text: str) -> tuple:
    """(the PDF of a mail's text, small: black and white, CCITT; a JPEG of its first page, to see it)."""
    pages = mail_pages(head, text)
    bw = [p.point(lambda v: 255 if v > 170 else 0, "1") for p in pages]
    out = io.BytesIO()
    bw[0].save(out, "PDF", save_all=True, append_images=bw[1:], resolution=200)
    prev = pages[0].copy()
    prev.thumbnail((1200, 1200))
    jb = io.BytesIO()
    prev.convert("RGB").save(jb, "JPEG", quality=80)
    return out.getvalue(), jb.getvalue()


def gmail_link(address: str, msgid: str) -> str:
    """Opens this mail in Gmail, in the right account (search by its Message-ID)."""
    if not msgid:
        return ""
    return f"https://mail.google.com/mail/u/?authuser={quote(address, safe='@')}#search/rfc822msgid%3A{quote(msgid, safe='')}"
