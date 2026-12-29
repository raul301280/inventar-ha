"""Image understanding. Two backends:

* "ha"     – Home Assistant's AI Task (the same Google AI that Jarvis uses). Photos are written to
             /media/inventar/tmp and passed as media-source attachments. No extra API key needed.
* "gemini" – direct call to the Gemini API with an API key from the app options.
"""
import asyncio
import base64
import json
import os
import re
import time
import uuid
from pathlib import Path

import httpx

HA_URL = os.environ.get("HA_URL", "http://supervisor/core")
HA_TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
MEDIA_DIR = Path(os.environ.get("MEDIA_DIR", "/media"))


# 1.7.4: the answer did not fit. Google stops it at the most words the model may write, and its thinking counts too;
# Home Assistant then says "FinishReason.MAX_TOKENS". Asking for less at a time helps, asking the same again does not.
_CUT = re.compile(r"MAX_TOKENS|(?i:max.?output.?tokens|finish.?reason\W{0,3}length)")


class AIError(Exception):
    """str(e) is for the log; e.human is what the person reads (Romanian, no codes, no JSON). e.fix: a setting has to
    change (a model no longer offered, no access, no credit), so trying again does not help. e.cut (1.7.4): the answer
    did not fit (see _CUT)."""

    def __init__(self, detail, human="AI-ul n-a putut răspunde acum. Mai încearcă o dată.", fix=False, cut=None):
        super().__init__(detail)
        self.human = human
        self.fix = fix
        self.cut = bool(_CUT.search(str(detail))) if cut is None else cut


class AIBusy(AIError):
    """Not the person's fault and worth trying again: the AI's model is overloaded (Google or Claude), the account's
    limit per minute is reached, or Home Assistant is restarting."""


# What Google says when its model is overloaded (HTTP 503 "high demand", UNAVAILABLE) or a request ran out of time,
# and when the limit of the account is reached (429 RESOURCE_EXHAUSTED); Claude (Anthropic) says 529 overloaded_error and
# 429 rate_limit_error. Home Assistant passes it on inside a 500.
_QUOTA = re.compile(r'RESOURCE_EXHAUSTED|\\?"code\\?":\s*429|(?i:quota|rate.?limit)')
_BUSY = re.compile(r'UNAVAILABLE|DEADLINE_EXCEEDED|\\?"code\\?":\s*50[034]|(?i:high demand|overloaded|try again later)')
# A model that is retired or not given to new users ("models/gemini-2.5-flash is no longer available to new users")
_GONE = re.compile(r'NOT_FOUND|not_found_error|(?i:no longer available|is not found for api|not supported for generatecontent)')
_CREDIT = re.compile(r'(?i)credit balance is too low')
BUSY_TEXT = "{who} e foarte aglomerat acum (nu e de la tine)."
QUOTA_TEXT = "{who} a atins pentru moment limita de cereri a contului."
GONE_TEXT = "Modelul ales pentru {who} nu mai e oferit. Alege altul în Home Assistant, la Setări › Dispozitive și servicii."
GONE_GEMINI = "Modelul Gemini din setările aplicației nu mai e oferit de Google. Scrie altul la „gemini_model” sau lasă câmpul gol."
CREDIT_TEXT = "Contul de Claude nu mai are credit pentru API. Încarcă pe platform.claude.com."
DOWN_TEXT = "Home Assistant nu răspunde acum (poate tocmai repornește)."
SLOW_TEXT = "AI-ul răspunde prea greu acum."
# seconds to wait before each try with the AI from the options; each backup gets the first two
TRIES = (0, 2, 6)
GEMINI_MODEL = "gemini-flash-latest"
GEMINI_BACKUPS = ("gemini-flash-lite-latest", "gemini-flash-latest")


def one_line(e, n=300):
    """An error for the log: one line, not too long."""
    return " ".join(str(e).split())[:n]


def _message(text):
    """The message inside Home Assistant's error answer ({"message": "..."}), or the text itself."""
    try:
        m = json.loads(text).get("message")
        return m if isinstance(m, str) else text
    except (ValueError, AttributeError):
        return text or ""


def _who(where, msg):
    """Whose AI it is, for the person: Home Assistant's message names the integration."""
    if where == "Gemini" or re.search(r"Google|Gemini", msg):
        return "Google AI"
    return "Claude" if re.search(r"Anthropic|Claude", msg) else "AI-ul"


def _failure(where, status, text):
    """The error for an answer that is not a success: AIBusy when trying again makes sense."""
    msg = _message(text)
    detail = f"{where}: {status} {msg[:400]}"
    who = _who(where, msg)
    if status == 429 or _QUOTA.search(msg):
        return AIBusy(detail, QUOTA_TEXT.format(who=who))
    if _BUSY.search(msg) or (where == "Gemini" and status in (500, 503, 504)):
        return AIBusy(detail, BUSY_TEXT.format(who=who))
    if _GONE.search(msg):
        return AIError(detail, GONE_GEMINI if where == "Gemini" else GONE_TEXT.format(who=who), fix=True)
    if _CREDIT.search(msg):
        return AIError(detail, CREDIT_TEXT, fix=True)
    if status in (502, 503, 504):   # the Supervisor's proxy: Home Assistant itself is not there
        return AIBusy(detail, DOWN_TEXT)
    if status in (401, 403):
        return AIError(detail, "Aplicația nu are voie să folosească AI-ul (cheia sau accesul la Home Assistant).", fix=True)
    if status == 400 and re.search(r"(?i)not found|missing|unknown|not .*available", msg):
        return AIError(detail, "Nu găsesc AI-ul din Home Assistant. Verifică „ai_task_entity” în setările aplicației.", fix=True)
    return AIError(detail)   # the default text; the details go to the log


def _parse_json(text):
    if isinstance(text, (dict, list)):
        return text
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if m:
        text = m.group(1)
    start = min([i for i in (text.find("{"), text.find("[")) if i >= 0], default=-1)
    if start < 0:
        raise AIError(f"Răspuns AI fără JSON: {text[:200]}", "AI-ul a răspuns altceva decât trebuia. Mai încearcă o dată.")
    try:
        return json.loads(text[start:])
    except json.JSONDecodeError:
        # trim trailing chatter after the last closing bracket
        end = max(text.rfind("}"), text.rfind("]"))
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError as e:   # 1.7.4: no closing bracket at the end: the answer was cut
            raise AIError(f"JSON AI stricat: {e}: {text[:200]}", "Răspunsul AI-ului a ieșit tăiat. Mai încearcă o dată.",
                          cut=not text.rstrip().rstrip("`").rstrip().endswith(("}", "]")))


class AI:
    def __init__(self, backend="ha", ai_task_entity="ai_task.google_ai_task", gemini_key="", gemini_model=GEMINI_MODEL):
        self.backend = backend
        self.entity = ai_task_entity
        self.gemini_key = gemini_key
        self.gemini_model = gemini_model or GEMINI_MODEL
        self._others, self._others_t = [], -1e9

    @property
    def available(self):
        return bool(self.gemini_key) if self.backend == "gemini" else bool(HA_TOKEN)

    @property
    def has_spare(self):
        """1.7.0: whether there is a backup AI for the work that can wait (known after the first question)."""
        return self.backend == "gemini" or bool(self._others)

    async def _targets(self):
        """The AI from the options first, then the backups: the other AI tasks of Home Assistant (e.g. a second
        Google AI Task with another model) or, with an API key, other Gemini models."""
        if self.backend == "gemini":
            return [self.gemini_model] + [m for m in GEMINI_BACKUPS if m != self.gemini_model]
        if time.monotonic() - self._others_t > 300:
            try:
                async with httpx.AsyncClient(timeout=10) as c:
                    r = await c.get(f"{HA_URL}/api/states", headers={"Authorization": f"Bearer {HA_TOKEN}"})
                r.raise_for_status()
                self._others = sorted(s["entity_id"] for s in r.json()
                                      if s["entity_id"].startswith("ai_task.") and s["entity_id"] != self.entity
                                      and s.get("state") != "unavailable")
                self._others_t = time.monotonic()
            except (httpx.HTTPError, ValueError, KeyError, TypeError):
                pass
        return [self.entity] + self._others

    async def ask(self, prompt: str, images: list[bytes], spare: bool = False):
        """The model's answer as JSON. When the AI is busy (or Home Assistant is restarting) it waits a little and
        tries again, then tries the backups, before it gives up. An answer that is not JSON is asked for once more.
        An AI that cannot answer at all (a model no longer offered, no access, no credit) hands over to the next one.
        1.7.0, spare: work that can wait (the acts from mail) goes only to the backups, when there are any, so that it
        never uses up the main AI's daily limit, which Jarvis and the photos need."""
        busy, failed, tries = None, [], 0
        targets = await self._targets()
        if spare and len(targets) > 1:
            targets = targets[1:]
        for n, target in enumerate(targets):
            unusable = False
            for wait in TRIES if n == 0 and not spare else TRIES[:2]:
                if wait:
                    await asyncio.sleep(wait)
                tries += 1
                try:
                    if self.backend == "gemini":
                        text = await self._gemini(prompt, images, target)
                    else:
                        text = await self._ha(prompt, images, target)
                    return _parse_json(text)
                except AIBusy as e:
                    print(f"AI busy ({target}, try {tries}):", one_line(e), flush=True)
                    busy = e
                except AIError as e:
                    print(f"AI failed ({target}, try {tries}):", one_line(e), flush=True)
                    if unusable or str(e).startswith(("Home Assistant", "Gemini")):
                        failed.append((n, e))
                        break   # this one cannot answer: the next one may
                    unusable = True   # not JSON or cut short: once more
        if busy:
            backup = ", și cu AI-ul de rezervă" if len(targets) > 1 else ""
            busy.human = f"{busy.human} Am încercat de {tries} ori{backup}. Mai încearcă peste un minut."
            if failed and failed[0][0] == 0 and failed[0][1].fix:   # the main AI is not only busy: a setting is wrong
                busy.human += " " + failed[0][1].human
            raise busy
        raise failed[0][1]

    async def _ha(self, prompt, images, entity=None):
        tmp = MEDIA_DIR / "inventar" / "tmp"
        tmp.mkdir(parents=True, exist_ok=True)
        files, attachments = [], []
        try:
            for img in images:
                name = f"{uuid.uuid4().hex}.jpg"
                p = tmp / name
                p.write_bytes(img)
                files.append(p)
                attachments.append(
                    {
                        "media_content_id": f"media-source://media_source/local/inventar/tmp/{name}",
                        "media_content_type": "image/jpeg",
                    }
                )
            body = {
                "task_name": "inventar",
                "entity_id": entity or self.entity,
                "instructions": prompt,
            }
            if attachments:  # a question about words only (an item added by voice) has no photo
                body["attachments"] = attachments
            try:
                async with httpx.AsyncClient(timeout=90) as c:
                    r = await c.post(
                        f"{HA_URL}/api/services/ai_task/generate_data?return_response",
                        headers={"Authorization": f"Bearer {HA_TOKEN}"},
                        json=body,
                    )
            except httpx.TimeoutException as e:
                raise AIBusy(f"Home Assistant AI Task: timeout {e!r}", SLOW_TEXT)
            except httpx.HTTPError as e:
                raise AIBusy(f"Home Assistant AI Task: {e!r}", DOWN_TEXT)
            if r.status_code >= 400:
                raise _failure("Home Assistant AI Task", r.status_code, r.text)
            data = r.json()
            resp = data.get("service_response", data)
            return resp.get("data", resp)
        finally:
            for p in files:
                p.unlink(missing_ok=True)

    async def _gemini(self, prompt, images, model=None):
        parts = [{"text": prompt}] + [
            {"inline_data": {"mime_type": "image/jpeg", "data": base64.b64encode(i).decode()}} for i in images
        ]
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model or self.gemini_model}:generateContent"
        try:
            async with httpx.AsyncClient(timeout=90) as c:
                r = await c.post(
                    url,
                    headers={"x-goog-api-key": self.gemini_key},
                    json={"contents": [{"parts": parts}], "generationConfig": {"responseMimeType": "application/json"}},
                )
        except httpx.TimeoutException as e:
            raise AIBusy(f"Gemini: timeout {e!r}", SLOW_TEXT)
        except httpx.HTTPError as e:
            raise AIBusy(f"Gemini: {e!r}", "Nu pot ajunge la Google AI acum (internetul Home Assistant-ului?).")
        if r.status_code >= 400:
            raise _failure("Gemini", r.status_code, r.text)
        try:
            cand = r.json()["candidates"][0]
        except (ValueError, KeyError, IndexError, TypeError):
            raise AIError(f"Gemini: no answer {r.text[:200]}", "AI-ul n-a dat niciun răspuns. Mai încearcă o dată.")
        if cand.get("finishReason") == "MAX_TOKENS":   # 1.7.4: cut, maybe with no text at all (it only thought)
            raise AIError("Gemini: FinishReason.MAX_TOKENS", "Răspunsul AI-ului a ieșit tăiat. Mai încearcă o dată.", cut=True)
        try:
            return cand["content"]["parts"][0]["text"]
        except (KeyError, IndexError, TypeError):
            raise AIError(f"Gemini: no text {str(cand)[:200]}", "AI-ul n-a dat niciun răspuns. Mai încearcă o dată.")


# ---------------- prompts ----------------

KIND_WORD = {"room": "cameră", "zone": "zonă", "cupboard": "dulap", "shelf": "raft", "drawer": "sertar", "box": "cutie",
             "folder": "dosar", "car": "mașină", "door": "ușă de dulap", "vitrine": "vitrină"}


def kind_word(l):
    form = (l.get("extra") or {}).get("form") if l["kind"] == "box" else ""
    if form == "bag":
        return "plasă/sac"
    if form == "case":
        return "husă/geantă"
    return KIND_WORD.get(l["kind"], l["kind"])


def boxes_context(locations, items, path_of, conditions_of=None, only_site=None, site_of=None, with_ids=False):
    """Compact description of every place something can go, for the model to choose from.
    with_ids: the things inside carry their id ("#12 Bormașină"), so the model can say a photo shows one of them."""
    by_loc = {}
    for it in items:
        if it["location_id"] and not it.get("out_note") and it.get("kind") != "lucrare":   # a car job is not a thing
            by_loc.setdefault(it["location_id"], []).append(f"#{it['id']} {it['name']}" if with_ids else it["name"])
    locs = {l["id"]: l for l in locations}

    def virtual(l):   # 1.7.0: a place only in the app (the acts from mail): nothing can be put in it
        n = 0
        while l and n < 40:
            if (l.get("extra") or {}).get("virtual"):
                return True
            l, n = locs.get(l.get("parent_id")), n + 1
        return False

    lines = []
    for l in locations:
        if l["kind"] == "site" or virtual(l):
            continue
        if only_site and site_of and (site_of(l["id"]) or {}).get("id") != only_site:
            continue
        content = ", ".join(by_loc.get(l["id"], [])[:25])
        flags = []
        if l["full"]:
            flags.append("PLINĂ")
        if l["size"]:
            flags.append(f"mărime {l['size']}")
        cond = conditions_of(l["id"], locs) if conditions_of else ""
        if cond:
            flags.append(f"condiții: {cond}")
        lines.append(
            f"- id={l['id']} | cod={l['code'] or '-'} | {path_of(l['id'])} | tip={kind_word(l)} | temă={l['theme'] or '-'}"
            f" | {'; '.join(flags)} | conține: {content or 'nimic încă'}"
        )
    return "\n".join(lines) or "(nu există încă nicio cutie sau raft)"


def sites_context(locations, conditions_of):
    locs = {l["id"]: l for l in locations}
    return "\n".join(
        f"- id={l['id']} | {l['name']} | condiții: {conditions_of(l['id'], locs) or 'normale'}"
        for l in locations if l["kind"] == "site"
    )


def corrections_context(corrections, path_of):
    if not corrections:
        return ""
    lines = [
        f"- „{c['item_name']}”: AI-ul a propus {path_of(c['suggested_id']) or '?'}, utilizatorul a ales {path_of(c['chosen_id']) or '?'}"
        for c in corrections if c["chosen_id"]
    ]
    return "Preferințe învățate din corecturile utilizatorului (respectă-le pentru obiecte asemănătoare):\n" + "\n".join(lines)


RULES = """Reguli pentru alegerea locului:
- Potrivește după tema cutiei și după ce conține deja; obiectele dintr-un set (ex. bormașină + acumulatori + încărcător) stau împreună.
- Ține cont de mărime (un obiect mare nu încape într-o cutie S) și NU propune cutii PLINE.
- Ține cont de condiții: nu pune baterii, electronice, vopsele, lipiciuri, acte, fotografii, lumânări sau textile sensibile
  în locuri reci/neîncălzite/umede.
- Lucrurile folosite des stau acasă (Casă), cele folosite rar în Keller, cele de sezon sau foarte rar folosite la hală.
- Lucrurile mari (roți, mese, scaune, corturi mari, monitoare, PC-uri) nu intră în cutii: propune o zonă, un raft, un dulap sau locația direct.
- Lucrurile mici dintr-un dulap merg pe raftul sau în sertarul potrivit (sunt în listă ca locuri separate), nu în dulap în general.
- Textilele (haine, lenjerie, perdele, saci de dormit) stau în plase sau saci, în locuri uscate și aerisite, nu în locuri umede.
- Roțile: loc răcoros, întunecat și uscat, departe de ulei, solvenți și motoare electrice; cu jante stivuite sau agățate,
  fără jante în picioare. Fiecare set de roți separat.
- Filamentul 3D absoarbe umezeala: loc uscat, în pungă sau cutie închisă cu silicagel; NU în Keller sau hală dacă sunt umede.
- Monitoare, PC-uri, încărcătoare, acumulatori, controlere: uscat, fără îngheț și fără condens (nu în locuri neîncălzite).
- Vopsele pe bază de apă, silicon, adezivi, spumă: să nu înghețe. Spray-urile: nu la căldură sau soare. Chimicalele departe de copii.
- Corturile și sacii de dormit se depozitează doar uscați, aerisit. Undițele și lansetele întinse sau agățate, nu îndoite,
  de preferat în husa lor (husele și gențile sunt în listă ca locuri, cu ce e în ele).
- Actele (facturi, contracte, scrisori) merg în dosarul cu tema lor; dosarele stau în sertare sau dulapuri, la uscat.
- Etichetele (tags) sunt cuvinte de căutare: dă-le în română ȘI germană (plus engleză dacă e uzual), cu sinonime, fără propoziții."""


def kinds_prompt(kinds):
    """How to fill kind, extra, size and expires, from the kinds the app knows."""
    lines = ["Tipul obiectului (kind) și detaliile lui (extra), citite de pe etichete, dacă se potrivește unul:"]
    for key, k in kinds.items():
        if k.get("ai") is False:
            continue
        fields, prev = [], None
        for f in k["fields"]:
            if f.get("type") in ("car", "ref") or f.get("ai") is False:
                continue
            if f.get("type") == "select" and f["options"] is prev:   # 1.5.7: the second end of a cable, the same list
                fields.append(f"{f['k']} (aceleași)")
            elif f.get("type") == "select":
                fields.append(f"{f['k']} ({'/'.join(o[0] for o in f['options'])})")
                prev = f["options"]
            elif f.get("type") == "check":
                fields.append(f"{f['k']} (true/false)")
            elif f.get("type") == "date":
                fields.append(f"{f['k']} (YYYY-MM-DD)")
            else:
                fields.append(f"{f['k']} ({'număr' if f.get('type') == 'number' else f.get('placeholder') or 'text'})")
        lines.append(f"- \"{key}\" = {k['label']}: {', '.join(fields)}")
    lines.append(
        "Pentru roți: dimensiunea de pe flanc (ex. 205/55 R16 91V) în \"size\", cele 4 cifre DOT (săptămâna+anul) în dot, "
        "sezonul după simbolul de munte cu fulg sau M+S (iarna) ori lipsa lui (vara).\n"
        "Pentru spray-uri, vopsele, lipiciuri, trusă de prim ajutor, baterii, mâncare: data de expirare de pe ambalaj "
        "(„Haltbar bis”, „mindestens haltbar bis”, EXP, „expiră”) în \"expires\" ca YYYY-MM-DD (doar luna și anul → ultima zi a lunii); "
        "simbolul cu borcan deschis (ex. 12M) în pao, la chimice.\n"
        "Pentru medicamente (cutii, flacoane, tuburi, picături, siropuri, plasturi): kind \"medicament\"; nume = denumirea "
        "comercială și concentrația (ex. \"Ibuprofen 400 mg\"); data de expirare („Verwendbar bis”, „verw. bis”, EXP, "
        "„A se utiliza înainte de”, adesea ștanțată în carton pe o clapă) în \"expires\"; for = în română, pe scurt, pentru ce "
        "e, după ce scrie pe cutie (Anwendungsgebiete, „bei Kopfschmerzen, Fieber”) sau, dacă nu scrie, după substanța activă "
        "cunoscută (ex. paracetamol → \"dureri, febră\"); dacă nu știi sigur, lasă gol; substance = substanța activă și doza; "
        "pao_days = câte zile e bun după prima deschidere, dacă scrie („nach Anbruch 6 Monate haltbar” → 180, "
        "„4 Wochen” → 28); lot = numărul lotului (Ch.-B., Lot); form = ce e în cutie (Tabletten, Filmtabletten, "
        "Lutschtabletten, Dragées → pastile; Kapseln → capsule; Beutel, Granulat sau Pulver în plicuri → plicuri; Ampullen → "
        "fiole; Zäpfchen → supozitoare; Salbe, Creme, Gel → unguent; Sirup, Saft, Tropfen, Lösung → sirop; Spray → spray); "
        "pack = câte bucăți are cutia plină, doar la pastile, capsule, plicuri, fiole sau supozitoare, dacă scrie "
        "(„20 Filmtabletten” → 20, „12 comprimate filmate” → 12); grame și mililitri nu sunt bucăți: la unguent, sirop sau "
        "spray („25 g”, „100 ml”) lasă pack gol. Descrierea, în română: pentru ce e (ex. "
        "\"Pentru dureri de cap și febră.\"). Fără sfaturi de dozare.\n"
        "Pentru cabluri, adaptoare și prelungitoare: kind \"cablu\"; end1 și end2 = mufele de la cele două capete, după formă: "
        "USB-A dreptunghi lat cu o limbă de plastic înăuntru, USB-C oval mic și la fel pe ambele fețe, micro-USB trapez mic și "
        "plat, Lightning plat și plin, cu contacte pe ambele fețe, HDMI trapez lat, DisplayPort cu un singur colț teșit, RJ45 "
        "pătrățos cu clapetă, jack o tijă rotundă; dacă se vede un singur capăt, doar end1; what = cablu, adaptor (o mufă de "
        "trecere), prelungitor sau hub; length doar dacă scrie pe cablu sau pe ambalaj („1m” → \"1 m\", „6ft” → \"1,8 m\"), "
        "altfel lasă gol: nu o ghici din poză; spec = ce scrie despre putere sau viteză („60W”, „100W”, „USB 3.2”, „10Gbps”, "
        "„Thunderbolt 4”, „HDMI 2.1”, „Cat 6”); nume ca „Cablu USB-A – USB-C, 1 m”, „Adaptor USB-C – HDMI”, „Cablu de rețea, "
        "5 m”. Încărcătoarele și sursele rămân la \"electronic\"; cablul lor, când e separat, e la \"cablu\".\n"
        "Pentru materiale (plăci OSB, PAL, MDF, placaj, rigips, scânduri, rigle, profile, țevi, bare, tablă, role de folie sau "
        "izolație): kind \"material\"; what și mat din listă; în \"size\" dimensiunile în mm, cum scriu pe etichetă sau pe "
        "material, cu × între ele: la plăci lungime×lățime×grosime (2500×1250×18), la profile și țevi secțiunea și peretele "
        "(20×20×2, Ø22×1), la o bară filetată M8; length = lungimea unui profil, a unei țevi sau a unei scânduri, doar dacă "
        "scrie („3 m”); finish = culoarea sau finisajul (alb, stejar, eloxat). Nu ghici dimensiunile din poză. Nume ca în "
        "magazin: ce e, materialul și dimensiunile (\"Placă OSB 2500×1250×12\", \"Profil L aluminiu 20×20×2, 1 m\").\n"
        "Pentru șuruburi, piulițe, șaibe, dibluri, ancore, cuie, nituri, cârlige, balamale, colțare, glisiere, mânere, coliere: "
        "kind \"feronerie\"; în \"size\" mărimea („4x40” → 4×40, „M6x30” → M6×30, Ø8); head = capul (PZ, PH, Torx, imbus, "
        "hexagonal); finish = zincat, inox…, din ce scrie pe cutie sau se vede; nume ca \"Șuruburi lemn 4×40, Torx, zincat\".\n"
        "Pentru scule și accesoriile lor (bormașină, flex, fierăstrău, șurubelniță, cheie, burghie, biți, discuri, pânze, "
        "acumulatori și încărcătoare de scule): kind \"scula\" (nu \"electronic\"); battery = tensiunea și seria "
        "acumulatorului, cum scrie pe el (ex. \"18 V\" și numele seriei), la sculele cu acumulator, la acumulatori și la "
        "încărcătoare; în \"size\" diametrul sau mărimea unui accesoriu (Ø 8 mm, 125 mm, PH2); for_what = pentru ce material e.\n"
        "Pentru mâncare păstrată (borcane cu gem, dulceață, zacuscă, murături, brânză, untură, miere, conserve, băuturi): "
        "kind \"aliment\"; numele spune ce e înăuntru (\"Gem de caise\"); \"size\" = cât are borcanul (370 ml, 720 ml); "
        "\"expires\" doar dacă scrie pe el („mindestens haltbar bis”, EXP); made = data scrisă pe un borcan făcut în casă, "
        "dacă are zi și lună.\n"
        "Un borcan, o cutiuță sau o pungă cu un amestec de lucruri mărunte (șuruburi, cuie, piese diferite) e un singur obiect "
        "(\"Borcan cu șuruburi mici\"), fără tip; în descriere scrii pe scurt ce se vede în el (\"Șuruburi 3–5 mm, cuie mici, "
        "câteva șaibe\").\n"
        "Pentru acte (facturi, contracte, scrisori, bonuri, certificate) citește documentul: from = cine l-a emis, "
        "date = data lui (YYYY-MM-DD), amount = suma totală în €, ref = numărul facturii, contractului sau de client; "
        "în \"expires\" data până la care e valabil (buletin, pașaport, permis, contract, asigurare); "
        "cancel_by = data până la care trebuie reziliat sau prelungit, dacă scrie; keep = cât se păstrează în Germania: "
        "2 (facturi de la meșteri, bonuri și garanții), 3 (extrase, chirie și utilități), 4 (taxe, salariu, medicale), "
        "10 (credite, renovări mari, pensie), mereu (certificate, diplome, acte de proprietate, moștenire). "
        "Nu copia date personale (adrese, IBAN, numere de asigurare) în nume sau descriere.\n"
        "\"size\" = mărimea, când contează: numărul la încălțăminte și patine, câte persoane la cort, diagonala la monitor, volumul la vopsea.\n"
        "Câmpurile pe care nu le vezi le lași deoparte; nu inventa. Dacă nu se potrivește niciun tip: \"kind\": \"\".")
    return "\n".join(lines)

IDENTIFY = """Ești asistentul de inventar al casei. Utilizatorul a fotografiat UN obiect pe care vrea să-l depoziteze.
{photos}1. Recunoaște obiectul. Nume scurt și clar în română (ex. "Bormașină Bosch cu acumulator 18V"), o descriere de o propoziție,
   5-10 etichete de căutare, o categorie.
2. Dacă face parte dintr-un set cu ceva deja inventariat (vezi conținutul cutiilor) sau e un accesoriu (încărcător, acumulator,
   telecomandă, cablu specific), dă numele setului în "set" (ex. "Bormașină Bosch 18V"); altfel "".
3. Alege cele mai potrivite 3 locuri din listă. {site_hint} Pentru fiecare un motiv scurt (max 15 cuvinte).
4. Dacă nimic nu se potrivește bine, propune o cutie nouă: temă, mărime (S/M/L/XL) și unde (parent_id din listă sau id-ul unei locații).
   O cutie nouă e o cutie adevărată, pe care omul trebuie s-o aibă și s-o eticheteze. Când lucrul poate sta liber într-un sertar,
   pe un raft sau într-un dulap din listă, propune acel loc la pasul 3, nu o cutie nouă în el.
5. Dacă pe ambalaj se vede un cod de bare cu cifrele sub el, scrie cifrele în "ean" (doar cifrele); altfel "".
6. Dacă poza arată CHIAR unul dintre lucrurile deja inventariate (vezi „conține”, cu #id: același obiect, nu doar unul asemănător),
   dă id-ul lui în "same_id"; altfel null. În "like_ids" pune cel mult 3 #id-uri de lucruri inventariate de ACELAȘI fel, pe care
   omul le-ar ține laolaltă cu el (aceleași baterii, aceleași șuruburi, încă un exemplar din același model); nu pune ce e doar
   înrudit (alt cablu, altă sculă); altfel [].
7. Întrebări pentru om ("ask"): până la 3 întrebări scurte despre ACEST obiect, despre ce nu se vede în poză și contează mai
   târziu, fiecare cu 2-4 răspunsuri scurte de apăsat, cel mai probabil primul; "k" = eticheta scurtă (1-2 cuvinte) sub care
   rămâne răspunsul. Starea: k "stare", q "Funcționează?", răspunsuri doar dintre: funcționează, defect, de verificat, de
   reparat. Ce lipsește: k "complet", răspunsuri "da" și "lipsește ..." (ce poate lipsi la el). Dacă răspunsul completează un
   câmp de text al tipului (ex. lungimea unui cablu), pune cheia lui în "field". Nu întreba ce se vede în poză sau ce ai
   completat deja. Exemple: mouse → alimentare (baterii AA / acumulator / cu fir), complet (da / lipsește receptorul USB),
   stare; șurubelniță → vârf (plat / cruce PH / PZ / Torx), izolată (da, VDE / nu); bormașină → acumulatori (unul / doi /
   fără), stare; cablu fără lungime scrisă → lungime (30 cm / 1 m / 2 m), field "length"; placă fără grosime scrisă → grosime
   (12 mm / 18 mm / 22 mm), field "size"; sculă cu acumulator → acumulatori (unul / doi / fără); borcan făcut în casă →
   de la cine (făcut acasă / cumpărat / primit), field "from". La medicamente, acte și roți: [].
8. "several": dacă în poză sunt de fapt mai multe lucruri DIFERITE, puse împreună ca să fie notate deodată, scrie câte
   sunt (ex. 4); altfel 0. Nu se numără: părțile și accesoriile aceluiași obiect, un set în cutia sau husa lui, mai multe
   bucăți la fel (acelea sunt cantitatea), ce se vede doar în fundal. Dacă sunt mai multe, la pașii 1-7 vorbește
   despre cel mai mare sau cel din mijloc.
9. "qty": câte bucăți la fel sunt (3 baterii la fel → 3; pe pachet scrie 4 bucăți → 4). Un singur lucru, un set sau o
   pereche: 1. La medicamente: câte cutii.

{kinds}

{rules}

{learned}

Locații:
{sites}

Locuri disponibile:
{boxes}

Răspunde DOAR cu JSON:
{{"name": "...", "description": "...", "tags": ["..."], "category": "...", "set": "",
  "kind": "", "extra": {{}}, "size": "", "expires": "", "ean": "", "same_id": null, "like_ids": [], "several": 0, "qty": 1,
  "ask": [{{"k": "...", "q": "...", "a": ["...", "..."], "field": ""}}],
  "suggestions": [{{"location_id": 12, "reason": "..."}}],
  "new_box": {{"theme": "...", "size": "M", "parent_id": null, "reason": "..."}}}}"""

TRIAGE = """Ești asistentul de inventar al casei. Poza arată o GRĂMADĂ de lucruri pe care utilizatorul vrea să le pună în cutii.
1. Listează fiecare obiect distinct vizibil (grupează obiectele identice cu cantitate). Nume scurte în română, 4-8 etichete de căutare,
   "set" dacă face parte dintr-un set (vezi reguli), altfel "".
2. Pentru fiecare obiect alege UN loc din listă (location_id) SAU o cutie nouă (new_box = cheia unei cutii din "new_boxes").
   Grupează inteligent: lucrurile din aceeași categorie merg în același loc; propune cât mai puține cutii noi.
   O cutie nouă e o cutie adevărată, pe care omul trebuie s-o aibă și s-o eticheteze: ce poate sta liber într-un sertar,
   pe un raft sau într-un dulap din listă merge direct acolo.
3. Dacă un obiect din poză e CHIAR unul deja inventariat (vezi „conține”, cu #id), dă id-ul lui în "known_id" și pune
   în "location_id" locul lui de acum (acolo îi e locul); altfel "known_id": null.
4. "advice": un sfat scurt (cel mult 10 cuvinte), doar când chiar ajută: ai deja unul la fel (spune unde), pare expirat
   sau stricat, pare nefolosit de mult (de vândut sau de dat); altfel "".
5. Nu inventa obiecte pe care nu le vezi clar.
6. "box_2d": unde se vede fiecare obiect (sau grupul de obiecte la fel) în prima poză: [ymin, xmin, ymax, xmax], numere
   întregi de la 0 la 1000, față de colțul din stânga sus. Cu el se decupează poza fiecărui obiect, deci tot obiectul în el.
{site_hint}

{kinds}

{rules}

{learned}

Locații:
{sites}

Locuri disponibile:
{boxes}

Răspunde DOAR cu JSON:
{{"items": [{{"name": "...", "qty": 1, "tags": ["..."], "set": "", "kind": "", "extra": {{}}, "size": "", "expires": "",
              "location_id": 12, "new_box": null, "known_id": null, "advice": "", "reason": "...",
              "box_2d": [120, 80, 560, 430]}}],
  "new_boxes": [{{"key": "A", "theme": "...", "size": "M", "parent_id": null}}]}}"""

RECONCILE = """Ești asistentul de inventar al casei. Pozele arată cutia/locul „{place}” (cutiile sunt transparente,
poate fi fotografiată deschisă sau prin capac). Conținutul înregistrat până acum:
{known}
1. Care obiecte înregistrate se văd în poze? (id-uri)
2. Ce obiecte NOI se văd, care nu sunt în listă? Nume scurte în română, cantitate, 4-8 etichete de căutare (română și germană).
Nu inventa. Dacă nu ești sigur că un obiect înregistrat lipsește, consideră-l doar nevăzut.
Răspunde DOAR cu JSON: {{"seen": [3, 7], "new": [{{"name": "...", "qty": 1, "tags": ["..."]}}]}}"""

SHELF = """Ești asistentul de inventar al casei. Pozele sunt cadre dintr-un film făcut de-a lungul unui raft cu cutii transparente
(același lucru poate apărea în mai multe cadre: numără-l o singură dată). Fiecare cutie are o etichetă cu un cod mare, ex. "K-03".
Cutiile cunoscute și conținutul lor înregistrat:
{known}
Pentru fiecare cutie al cărei cod îl poți citi: ce obiecte înregistrate vezi (id-uri) și ce obiecte noi vezi.
Obiectele vizibile care nu sunt într-o cutie cu cod lizibil le pui în "unassigned".
Coduri pe care le vezi dar nu sunt în listă: pune-le tot în "boxes" (cutii noi, încă neînregistrate).
Nume scurte în română, 4-8 etichete de căutare (română și germană). Nu inventa.
Răspunde DOAR cu JSON:
{{"boxes": [{{"code": "K-03", "seen": [3, 7], "new": [{{"name": "...", "qty": 1, "tags": ["..."]}}]}}],
  "unassigned": [{{"name": "...", "qty": 1, "tags": ["..."]}}]}}"""

SEARCH_PHOTO = """Utilizatorul are în față un obiect (o poză, sau câteva cadre dintr-un film scurt cu el) și vrea să afle ce e
și unde îi e locul. Poate nu știe cum se numește, sau a găsit o piesă/un accesoriu și vrea să știe de la ce e.
1. Spune ce este și, dacă e accesoriu sau piesă, de ce aparat/set ține ("belongs_to").
2. Dacă e CHIAR unul dintre lucrurile inventariate de mai jos (același obiect, nu doar unul asemănător), dă id-ul lui
   în "same_id"; altfel null.
3. Lucruri inventariate legate de el (același set, același fel): id-urile lor în "related_ids".
4. Dacă nu e inventariat, alege din „Locuri” locul cel mai potrivit pentru el ("place_id") și spune scurt de ce ("reason");
   dacă e inventariat, "place_id": null.
5. Cuvinte de căutare în română și germană: numele, sinonime, categoria, setul ("terms").

{rules}

Lucruri inventariate (id, nume, unde sunt):
{items}

Locuri:
{boxes}

Răspunde DOAR cu JSON: {{"name": "...", "belongs_to": "", "same_id": null, "related_ids": [12], "place_id": null, "reason": "", "terms": ["..."]}}"""

PLAN = """Ești un organizator profesionist. Pozele arată lucrurile utilizatorului (grămezi, rafturi, dulapuri) înainte să le pună
în cutii transparente. Locațiile disponibile și condițiile lor:
{sites}
{existing}
Fă un plan de depozitare:
1. Categoriile principale de lucruri pe care le vezi (cu exemple) și cât volum ocupă aproximativ.
2. Câte cutii și ce mărimi pentru fiecare categorie (S≈5 L, M≈15-20 L, L≈30-45 L, XL≈60+ L).
3. În ce locație să stea fiecare categorie: des folosite acasă, rar în Keller, sezon/foarte rar la hală;
   ține cont de condiții (nimic sensibil în locuri reci/umede). Grele jos, des folosite la nivelul ochilor.
4. Lista de cumpărături de cutii (total pe mărimi) și 3-5 sfaturi scurte.
Răspunde DOAR cu JSON:
{{"categories": [{{"name": "...", "examples": ["..."], "site_id": 1, "boxes": [{{"size": "L", "count": 2}}], "shelf_hint": "...", "reason": "..."}}],
  "shopping": [{{"size": "L", "count": 6}}], "tips": ["..."]}}"""


TALON = """Ai pozele unui certificat de înmatriculare german, partea I („Zulassungsbescheinigung Teil I”,
„Fahrzeugschein”): fața și poate verso. Citește DOAR datele tehnice ale mașinii.
NU scrie niciodată numele, adresa, data nașterii sau alte date ale proprietarului (câmpurile C.1, C.4 și altele).
Răspunde doar cu JSON, exact cu aceste chei:
{{"vin": "câmpul E, numărul de identificare, 17 caractere",
 "first_reg": "câmpul B, prima înmatriculare, ca YYYY-MM-DD",
 "make": "câmpul D.1, marca",
 "model": "câmpul D.3, numele comercial",
 "hsn": "câmpul 2.1, 4 cifre",
 "tsn": "câmpul 2.2, primele 3 caractere",
 "kw": "câmpul P.2, puterea în kW (doar primul număr)",
 "ccm": "câmpul P.1, cilindreea în cm³",
 "fuel": "câmpul P.3, în română: benzină, motorină, electric, hibrid benzină, hibrid motorină, GPL",
 "tyres": ["mărimile din câmpurile 15.1 și 15.2, de exemplu 205/55 R16 91V"],
 "color": "câmpul R, culoarea, în română"}}
Ce nu se vede clar rămâne gol ("" sau []). Nu ghici și nu completa din ce știi despre model."""

FRONT = """Cineva descrie un dulap văzut din față (sau ai poza lui): uși, sertare, o vitrină, pe una sau mai multe coloane.
Ce a scris (în română, poate fără diacritice și cu greșeli de scriere): „{text}”
Desenează-l ca JSON: coloanele de la stânga la dreapta, în fiecare coloană ce se vede de sus în jos.
Răspunde DOAR cu JSON, exact așa:
{{"parts": [{{"col": 1, "text": "ușă sus cu 2 sertare"}}, {{"col": 1, "text": "un sertar"}}, {{"col": 2, "text": "vitrină"}}],
 "cols": [[{{"k": "door", "drawers": 2, "shelves": 0}}, {{"k": "drawer"}}], [{{"k": "vitrine", "shelves": 0}}]]}}
- "parts": întâi împarte ce a scris în bucăți, în ordine și fără să sari nimic: câte o bucată pentru fiecare ușă, sertar (sau
  câteva sertare spuse deodată) și vitrină, cu coloana ei (1 = cea din stânga). Sertarele „în” sau „din spatele” unei uși țin
  de bucata ușii. Dintr-o poză: ce vezi, scris de tine.
- "cols": apoi desenul, bucată cu bucată. "k": "door" pentru o ușă (cu ce e în spatele ei: "drawers" = câte sertare,
  "shelves" = câte rafturi), "drawer" pentru un sertar care se vede din față, "vitrine" pentru o vitrină sau o ușă de sticlă
  ("shelves" = rafturile de sticlă, dacă se spun sau se văd).
- „ușă cu 2 sertare (în ea)” = o ușă cu "drawers": 2, NU două sertare separate. Ce nu se spune sau nu se vede: 0.
- Numerele pot fi scrise cu litere și fără diacritice: „un”, „o” = 1, „doua”, „două” = 2, „trei” = 3, „patru” = 4, „cinci” = 5.
- „pe mijloc”, „la mijloc” poate fi coloana din mijloc („pe mijloc o vitrină”) sau rândul din mijloc al aceleiași coloane
  („un sertar pe mijloc”): alege după sens. „La fel”, „la fel ca în stânga” = aceeași coloană încă o dată; „iarăși o ușă…”
  = încă un lucru ca cel de dinainte, acolo unde spune (în aceeași coloană sau în coloana nouă).
- Exemplu: „în stânga o vitrină; în dreapta sus o ușă cu 2 sertare în ea, dedesubt trei sertare, jos iarasi o usa cu doua sertare” →
  {{"parts": [{{"col": 1, "text": "o vitrină"}}, {{"col": 2, "text": "sus o ușă cu 2 sertare în ea"}}, {{"col": 2, "text": "dedesubt trei sertare"}},
   {{"col": 2, "text": "jos iarasi o usa cu doua sertare"}}],
   "cols": [[{{"k": "vitrine"}}], [{{"k": "door", "drawers": 2}}, {{"k": "drawer"}}, {{"k": "drawer"}}, {{"k": "drawer"}}, {{"k": "door", "drawers": 2}}]]}}
- Dintr-o poză: doar ce se vede pe fața dulapului; ușile închise au 0 sertare și 0 rafturi."""

RECEIPT = """Ai poza unui bon de casă sau a unei facturi (poate fi în germană sau română).
Obiectul din inventar pentru care e bonul: "{item}".
Răspunde DOAR cu JSON valid:
{{"shop": "numele magazinului", "date": "YYYY-MM-DD", "price": prețul acestui obiect ca număr (totalul, dacă e singurul produs), "currency": "EUR",
 "warranty_years": număr de ani de garanție doar dacă scrie pe bon, altfel null,
 "lines": [{{"name": "produs", "price": 0.0}}]}}
Ce nu se vede clar pune null. Nu inventa."""

# 1.5.9: pages of papers photographed one after another: where an act ends, what each one is, which folder it goes in
SCAN = """Ești arhivarul casei. Pozele sunt PAGINI DIN DOSARE, fotografiate una după alta, în ordinea în care stau ({n} poze, numerotate de la 1).
{where}
{prev}Pentru fiecare poză spune dacă e prima pagină a unui act nou ("new": true) sau continuarea actului de dinainte ("new": false).
Continuare: pagina 2, 3… a aceleiași facturi, scrisori sau a aceluiași contract (același antet, același număr, „Seite 2 von 3”, text care continuă), anexa lui, condițiile generale (AGB) sau versoul lui.
Act nou: alt expeditor, altă dată sau alt număr, o scrisoare nouă cu adresa și data ei, alt bon.
Pe o poză pe care nu e nimic de citit (pagină albă, masa goală): "blank": true.
Aceeași pagină ca pe poza dinainte, fotografiată încă o dată (același text, doar poza mutată puțin): "dup": true.
O poză poate arăta două pagini alăturate (un biblioraft deschis): citește-le pe amândouă; contează pagina din dreapta.
Pentru prima pagină a fiecărui act scrie în "doc" ce e actul, citit de pe toate paginile lui:
- "name": scurt, cum l-ar căuta omul: ce e, de la cine, luna și anul („Factură Telekom noiembrie 2026”, „Contract de chirie 2019”, „Scrisoare Finanzamt martie 2025”);
- "doctype": {doctypes};
- "from": firma sau instituția care l-a trimis (Telekom, Finanzamt, Allianz);
- "date": data actului, YYYY-MM-DD; "amount": suma de plată sau totalul, în €, ca număr, sau null;
- "ref": numărul facturii, al contractului sau de client, sau "";
- "keep": cât se păstrează în Germania: 2 (bonuri, garanții, facturi de la meșteri), 3 (extrase, chirie, utilități), 4 (taxe, salariu, medicale), 10 (credite, renovări mari, pensie), "mereu" (certificate, diplome, acte de proprietate, moștenire);
- "expires": până când e valabil (contract, asigurare, act de identitate), YYYY-MM-DD, sau ""; "cancel_by": până când trebuie reziliat sau prelungit, dacă scrie, sau "";
- "description": o propoziție despre ce e;
- "tags": 4-8 cuvinte de căutare, în română și germană;
{car}{folders}Nu copia date personale (nume de persoane, adrese, IBAN, numere de asigurare) în nume, descriere sau cuvinte.
Ce nu se vede clar lași gol; nu inventa.
Răspunde DOAR cu JSON:
{{"pages": [{{"p": 1, "new": true, "blank": false, "dup": false, "doc": {{"name": "", "doctype": "", "from": "", "date": "", "amount": null, "ref": "", "keep": "", "expires": "", "cancel_by": "", "description": "", "tags": [], "car": null, "folder": null, "new_folder": ""}}}}, {{"p": 2, "new": false}}]}}"""

# 1.7.0: mails read from the person's own mailbox: which of them are acts to keep, what each act is, where it goes
MAIL = """Ești arhivarul casei. Mai jos sunt {n} mailuri din căsuța de mail a cuiva, cu textul lor și cu începutul atașamentelor PDF.
Omul vrea să păstreze în aplicație ACTELE care îi vin pe mail, cum ar păstra hârtiile într-un biblioraft; restul nu-l interesează.
Act = ce s-ar păstra pe hârtie: factură sau bon (și de la magazine online, cu suma), contract, schimbarea sau rezilierea unui contract, asigurare (poliță, scrisoare de la asigurare), bancă și credite (extras de cont, scrisori despre cont, card sau credit, cu sume), taxe și impozite (Finanzamt, ELSTER, Kfz-Steuer), salariu, pensie, Krankenkasse, medical (facturi, rezultate), scrisori de la firme sau de la stat (Rundfunkbeitrag, primărie, Jobcenter, Ausländerbehörde), garanție, confirmarea unei comenzi sau a unei rezervări, cu suma plătită.
Nu e act: reclame, oferte, reduceri, newslettere, sondaje, „coletul e pe drum”, coduri de logare, resetarea parolei, alerte de securitate, notificări de la rețele sociale, invitații în calendar, mailuri de la familie sau prieteni, conversații.
Un mail care doar anunță o factură („Ihre Rechnung ist online”) e act dacă scrie în el datele ei (suma, luna sau numărul); altfel nu.
{pics}La fiecare mail:
- "act": true dacă e în el cel puțin un act; false altfel (și nimic altceva la el);
- "docs": actele din el, câte unul pe rând. "file": numărul atașamentului care e actul (1, 2…), sau 0 când actul e chiar textul mailului (n-are atașament, sau atașamentul e altceva). Condițiile generale (AGB), formularele de retragere (Widerruf), broșurile și logourile NU sunt acte. Două facturi în două PDF-uri sunt două acte;
- la fiecare act:
  - "name": scurt, cum l-ar căuta omul: ce e, de la cine, luna și anul („Factură Telekom noiembrie 2026”, „Poliță Allianz 2027”, „Scrisoare Finanzamt martie 2025”);
  - "doctype": {doctypes};
  - "from": firma sau instituția (Telekom, Finanzamt, Allianz), nu adresa de mail;
  - "date": data actului (dacă nu scrie, a mailului), YYYY-MM-DD; "amount": suma de plată sau totalul, în €, ca număr, sau null;
  - "ref": numărul facturii, al contractului sau de client, sau "";
  - "keep": cât se păstrează în Germania: 2 (bonuri, garanții, facturi de la meșteri), 3 (extrase, chirie, utilități), 4 (taxe, salariu, medicale), 10 (credite, renovări mari, pensie), "mereu" (certificate, diplome, acte de proprietate, moștenire);
  - "expires": până când e valabil (contract, asigurare), YYYY-MM-DD, sau ""; "cancel_by": până când trebuie reziliat sau prelungit, dacă scrie, sau "";
  - "description": o propoziție despre ce e;
  - "tags": 4-8 cuvinte de căutare, în română și germană;
{car}{folders}Nu copia date personale (nume de persoane, adrese, IBAN, numere de asigurare, parole, coduri) în nume, descriere sau cuvinte.
Ce nu e clar lași gol; nu inventa.
Răspunde DOAR cu JSON, cu câte un rând pentru fiecare mail, în ordine:
{{"mails": [{{"m": 1, "act": true, "docs": [{{"file": 1, "name": "", "doctype": "", "from": "", "date": "", "amount": null, "ref": "", "keep": "", "expires": "", "cancel_by": "", "description": "", "tags": [], "car": null, "folder": null, "new_folder": ""}}]}}, {{"m": 2, "act": false}}]}}

{mails}"""

# 1.7.6: an act translated into Romanian when the person asks for it (the original stays as it is)
TRANSLATE = """Traduci în română un act (factură, contract, scrisoare, poliță, decizie): {what}.
Traduci tot ce scrie, în ordine, fără să rezumi, fără să sari ceva și fără să adaugi ceva al tău.
Sumele, datele, numerele (de client, de contract, de factură, IBAN), numele firmelor și ale oamenilor rămân exact cum sunt.
Păstrezi rândurile și paragrafele; un tabel îl scrii rând cu rând, cu „ · ” între coloane. Unde începe o pagină nouă scrii „[Pagina N]”.
Un termen oficial german (Steuerbescheid, Kündigung, Widerspruch, Frist) îl lași și în original, în paranteză, prima dată când apare.
Ce nu se poate citi scrii „[nu se citește]”; nu ghicești.
Dacă actul e deja în română, răspunzi doar {{"ro": true}}.
Răspunde DOAR cu JSON: {{"lang": "limba în care e scris actul, în română (germană, engleză…)", "ro": false, "text": "traducerea"}}

{body}"""

# 1.5.10: several photos of the same thing, and what is read on its label or rating plate
LABEL_FACTS = ('Ce citești clar pe o etichetă sau pe plăcuța cu date și nu are câmp la tipul lui (model, număr de serie, putere, '
               'tensiune, capacitate, an de fabricație) pune în extra "facts", ex. [{"k": "model", "v": "GSR 18V-55"}, '
               '{"k": "putere", "v": "1.500 W"}], cel mult 6, doar ce se citește clar. La medicamente, acte și roți: fără "facts".\n')


def photos_line(n: int, facts: bool = True) -> str:
    """The line about the photos: one, or several of the same thing seen from different sides, read together."""
    if n > 1:
        line = (f"Ai {n} poze ale aceluiași obiect, din părți diferite (față, spate, eticheta, plăcuța cu date, accesoriile): "
                "folosește-le pe toate pentru marcă, model, culoare și ce scrie pe el.\n")
    elif n == 1:
        line = "Ai și o poză a obiectului: folosește-o pentru marcă, model, culoare și ce scrie pe el.\n"
    else:
        return ""
    return line + (LABEL_FACTS if facts else "")


ENRICH = """Ești asistentul de inventar al casei. Utilizatorul a adăugat în inventar obiectul „{name}”{more}.
{photo}{naming}Completează ce trebuie ca să fie găsit ușor la căutare (și când îl caută în germană sau engleză) și ca să se știe ce fel de obiect e.

{kinds}
{cars}
Răspunde DOAR cu JSON:
{{"name": "",
  "tags": ["6-12 cuvinte de căutare: sinonime în română, germană și engleză, categoria, la ce folosește"],
  "description": "o propoziție scurtă despre obiect, sau \"\" dacă nu știi nimic sigur",
  "kind": "", "extra": {{}}, "size": "", "expires": ""}}"""

AD = """Ești un vânzător cu experiență pe Kleinanzeigen.de. Utilizatorul vrea să vândă lucrul de mai jos ({photos} poze cu el).
Ce știe aplicația despre el:
{facts}

Scrie anunțul ÎN GERMANĂ, cinstit și clar, ca un particular:
- "title": cel mult 65 de caractere; întâi ce e (marca, modelul, tipul), apoi ce contează (mărime, stare, accesorii).
  Pe Kleinanzeigen se caută doar în titlu.
- "text": 400-1200 de caractere, rânduri scurte: ce e, date tehnice și mărimi văzute sau știute, starea cinstit (urme de folosire,
  ce lipsește sau ce e defect, cum scrie la „Stare”), ce e inclus, „Abholung” (și „Versand möglich” doar dacă e mic și ușor),
  iar la final „Privatverkauf, keine Garantie oder Rücknahme.”. Fără nume, adrese, telefoane, e-mail sau locul din casă.
  Nu inventa date tehnice, an sau preț de cumpărare pe care nu le vezi în poze sau în listă.
- "zustand": una din "Neu", "Sehr Gut", "Gut", "In Ordnung", "Defekt" (defect sau pentru piese = "Defekt").
- "price": preț de pornire în euro întregi, realist pentru un lucru folosit în Germania (de obicei 30-60 % din prețul nou,
  mai puțin dacă e vechi sau defect); null dacă nu ai nicio idee.
- "ptype": "VB" de obicei, "Festpreis" doar la lucruri sub 10 €, "Zu verschenken" dacă nu valorează nimic.
- "category": categoria potrivită de pe Kleinanzeigen, în germană, ca „Heimwerken > Werkzeug”.
- "search": 2-4 cuvinte în germană cu care găsești anunțuri asemănătoare, ca să compari prețul.
- "note": în ROMÂNĂ, o frază scurtă despre preț și ce să verifice înainte (ex. „Modele la fel se vând cu 40-60 €.”).
Răspunde DOAR cu JSON:
{{"title": "...", "text": "...", "zustand": "Gut", "price": 40, "ptype": "VB", "category": "...", "search": "...", "note": "..."}}"""

REORG = """Ești un organizator profesionist al casei. Utilizatorul ține lucruri în mai multe locații (casa, beciul/Keller,
o hală în altă localitate, garajul comun al blocului). Propune ce merită mutat, după CÂT DE DES e folosit fiecare lucru,
după sezon și după condițiile fiecărei locații:
- ce e folosit des (de mai multe ori în ultimele 6 luni), dar stă departe (hală, garaj, Keller) → mai aproape, acasă;
- ce nu mai e folosit de mult (de peste un an) și stă acasă → Keller sau hală (lucrurile mari sau de sezon: hală);
- ce e de sezon: când vine sezonul → acasă; când s-a terminat → înapoi;
- nimic sensibil la frig sau umezeală în locuri reci sau umede (vezi condițiile); lucrurile din același set rămân împreună;
- o cutie întreagă se mută ca un tot ("k": "box"), nu lucru cu lucru, când tot ce e în ea are același motiv.
Cel mult 12 mutări, cele mai folositoare. Fără mutări fără un motiv clar din date: un lucru cu „ultima dată: necunoscut”
nu se mută doar din cauza asta. "to" e id-ul unei locații, camere, zone, dulap, raft sau cutii din listele de mai jos.

Locații:
{sites}
Sezon: {seasons}

Lucruri (id | nume | unde e | cât e folosit | ultima dată | sezon | mărime):
{items}

Cutii:
{boxes}

Alte locuri:
{places}

Răspunde DOAR cu JSON:
{{"moves": [{{"k": "item", "id": 12, "to": 3, "why": "motiv scurt, în română"}}], "tips": ["cel mult 3 sfaturi scurte"]}}"""
