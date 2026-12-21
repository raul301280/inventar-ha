"""Image understanding. Two backends:

* "ha"     – Home Assistant's AI Task (the same Google AI that Jarvis uses). Photos are written to
             /media/inventar/tmp and passed as media-source attachments. No extra API key needed.
* "gemini" – direct call to the Gemini API with an API key from the app options.
"""
import base64
import json
import os
import re
import uuid
from pathlib import Path

import httpx

HA_URL = os.environ.get("HA_URL", "http://supervisor/core")
HA_TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
MEDIA_DIR = Path(os.environ.get("MEDIA_DIR", "/media"))


class AIError(Exception):
    pass


def _parse_json(text):
    if isinstance(text, (dict, list)):
        return text
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if m:
        text = m.group(1)
    start = min([i for i in (text.find("{"), text.find("[")) if i >= 0], default=-1)
    if start < 0:
        raise AIError(f"Răspuns AI fără JSON: {text[:200]}")
    try:
        return json.loads(text[start:])
    except json.JSONDecodeError:
        # trim trailing chatter after the last closing bracket
        end = max(text.rfind("}"), text.rfind("]"))
        return json.loads(text[start : end + 1])


class AI:
    def __init__(self, backend="ha", ai_task_entity="ai_task.google_ai_task", gemini_key="", gemini_model="gemini-2.5-flash"):
        self.backend = backend
        self.entity = ai_task_entity
        self.gemini_key = gemini_key
        self.gemini_model = gemini_model

    @property
    def available(self):
        return bool(self.gemini_key) if self.backend == "gemini" else bool(HA_TOKEN)

    async def ask(self, prompt: str, images: list[bytes]):
        if self.backend == "gemini":
            text = await self._gemini(prompt, images)
        else:
            text = await self._ha(prompt, images)
        return _parse_json(text)

    async def _ha(self, prompt, images):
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
                "entity_id": self.entity,
                "instructions": prompt,
            }
            if attachments:  # a question about words only (an item added by voice) has no photo
                body["attachments"] = attachments
            async with httpx.AsyncClient(timeout=90) as c:
                r = await c.post(
                    f"{HA_URL}/api/services/ai_task/generate_data?return_response",
                    headers={"Authorization": f"Bearer {HA_TOKEN}"},
                    json=body,
                )
            if r.status_code >= 400:
                raise AIError(f"Home Assistant AI Task: {r.status_code} {r.text[:300]}")
            data = r.json()
            resp = data.get("service_response", data)
            return resp.get("data", resp)
        finally:
            for p in files:
                p.unlink(missing_ok=True)

    async def _gemini(self, prompt, images):
        parts = [{"text": prompt}] + [
            {"inline_data": {"mime_type": "image/jpeg", "data": base64.b64encode(i).decode()}} for i in images
        ]
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.gemini_model}:generateContent"
        async with httpx.AsyncClient(timeout=90) as c:
            r = await c.post(
                url,
                headers={"x-goog-api-key": self.gemini_key},
                json={"contents": [{"parts": parts}], "generationConfig": {"responseMimeType": "application/json"}},
            )
        if r.status_code >= 400:
            raise AIError(f"Gemini: {r.status_code} {r.text[:300]}")
        return r.json()["candidates"][0]["content"]["parts"][0]["text"]


# ---------------- prompts ----------------

KIND_WORD = {"room": "cameră", "zone": "zonă", "cupboard": "dulap", "shelf": "raft", "drawer": "sertar", "box": "cutie",
             "folder": "dosar", "car": "mașină"}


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
    lines = []
    for l in locations:
        if l["kind"] == "site":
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
        fields = []
        for f in k["fields"]:
            if f.get("type") in ("car", "ref"):
                continue
            if f.get("type") == "select":
                fields.append(f"{f['k']} ({'/'.join(o[0] for o in f['options'])})")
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
1. Recunoaște obiectul. Nume scurt și clar în română (ex. "Bormașină Bosch cu acumulator 18V"), o descriere de o propoziție,
   5-10 etichete de căutare, o categorie.
2. Dacă face parte dintr-un set cu ceva deja inventariat (vezi conținutul cutiilor) sau e un accesoriu (încărcător, acumulator,
   telecomandă, cablu specific), dă numele setului în "set" (ex. "Bormașină Bosch 18V"); altfel "".
3. Alege cele mai potrivite 3 locuri din listă. {site_hint} Pentru fiecare un motiv scurt (max 15 cuvinte).
4. Dacă nimic nu se potrivește bine, propune o cutie nouă: temă, mărime (S/M/L/XL) și unde (parent_id din listă sau id-ul unei locații).
5. Dacă pe ambalaj se vede un cod de bare cu cifrele sub el, scrie cifrele în "ean" (doar cifrele); altfel "".
6. Dacă poza arată CHIAR unul dintre lucrurile deja inventariate (vezi „conține”, cu #id: același obiect, nu doar unul asemănător),
   dă id-ul lui în "same_id"; altfel null.

{kinds}

{rules}

{learned}

Locații:
{sites}

Locuri disponibile:
{boxes}

Răspunde DOAR cu JSON:
{{"name": "...", "description": "...", "tags": ["..."], "category": "...", "set": "",
  "kind": "", "extra": {{}}, "size": "", "expires": "", "ean": "", "same_id": null,
  "suggestions": [{{"location_id": 12, "reason": "..."}}],
  "new_box": {{"theme": "...", "size": "M", "parent_id": null, "reason": "..."}}}}"""

TRIAGE = """Ești asistentul de inventar al casei. Poza arată o GRĂMADĂ de lucruri pe care utilizatorul vrea să le pună în cutii.
1. Listează fiecare obiect distinct vizibil (grupează obiectele identice cu cantitate). Nume scurte în română, 4-8 etichete de căutare,
   "set" dacă face parte dintr-un set (vezi reguli), altfel "".
2. Pentru fiecare obiect alege UN loc din listă (location_id) SAU o cutie nouă (new_box = cheia unei cutii din "new_boxes").
   Grupează inteligent: lucrurile din aceeași categorie merg în același loc; propune cât mai puține cutii noi.
3. Dacă un obiect din poză e CHIAR unul deja inventariat (vezi „conține”, cu #id), dă id-ul lui în "known_id" și pune
   în "location_id" locul lui de acum (acolo îi e locul); altfel "known_id": null.
4. "advice": un sfat scurt (cel mult 10 cuvinte), doar când chiar ajută: ai deja unul la fel (spune unde), pare expirat
   sau stricat, pare nefolosit de mult (de vândut sau de dat); altfel "".
5. Nu inventa obiecte pe care nu le vezi clar.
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
              "location_id": 12, "new_box": null, "known_id": null, "advice": "", "reason": "..."}}],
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


RECEIPT = """Ai poza unui bon de casă sau a unei facturi (poate fi în germană sau română).
Obiectul din inventar pentru care e bonul: "{item}".
Răspunde DOAR cu JSON valid:
{{"shop": "numele magazinului", "date": "YYYY-MM-DD", "price": prețul acestui obiect ca număr (totalul, dacă e singurul produs), "currency": "EUR",
 "warranty_years": număr de ani de garanție doar dacă scrie pe bon, altfel null,
 "lines": [{{"name": "produs", "price": 0.0}}]}}
Ce nu se vede clar pune null. Nu inventa."""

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
