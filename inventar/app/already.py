"""„Ai deja”: what is on the shopping list although the inventory already has it.

Shown only in the app (the user asked for no voice announcements). Matching is
plain word matching on the item's name, search words (Romanian and German) and
set, so it costs no AI calls and works the moment the list changes.
"""
from .seasons import norm

STOP = {
    "de", "si", "cu", "la", "pentru", "din", "un", "o", "buc", "bucati", "pachet", "set", "nou", "noi", "mare", "mic",
    "mica", "und", "mit", "fur", "der", "die", "das", "ein", "eine", "fuer", "the", "and", "of", "for", "new", "pack",
}
SHOP_WORDS = ("shopping", "cumpar", "einkauf", "bring")
ENDINGS = {"e", "i", "a", "le", "ul", "uri", "urile", "ele", "ii", "ri", "n", "en", "s", "es"}


def is_shopping(entity_id: str, name: str | None) -> bool:
    text = norm(f"{entity_id} {name or ''}")
    return any(w in text for w in SHOP_WORDS)


def tokens(s: str) -> list[str]:
    return [t for t in norm(s).split() if len(t) >= 3 and t not in STOP and not t.isdigit()]


def close(a: str, b: str) -> bool:
    """Same word, give or take an ending: baterii/baterie, becuri/bec, Glühbirne/gluhbirnen."""
    if a == b:
        return True
    short, long_ = sorted((a, b), key=len)
    if len(short) <= 4:  # short words only take a usual ending: bec/becuri, cuie but not cuier
        return long_.startswith(short) and long_[len(short):] in ENDINGS
    n = len(short) - 1
    return n >= 5 and long_[:n] == short[:n]


def match(entries: list[dict], items: list[dict], limit: int = 3) -> list[dict]:
    """entries: [{"text", "list"}] from the shopping lists; items: inventory items with "path"."""
    prepared = [(it, tokens(f"{it['name']} {it.get('tags') or ''} {it.get('set_name') or ''} {it.get('words') or ''}"))
                for it in items]
    hits = []
    for e in entries:
        want = tokens(e["text"])
        if not want:
            continue
        found = []
        for it, toks in prepared:
            score = sum(1 for w in want if any(close(w, t) for t in toks))
            if score:
                name_hit = any(close(w, t) for w in want for t in tokens(it["name"]))
                found.append((score + (1 if name_hit else 0), it))
        found.sort(key=lambda x: -x[0])
        if found:
            hits.append({
                "text": e["text"], "list": e["list"],
                "items": [{"id": it["id"], "name": it["name"], "qty": it.get("qty") or 1, "path": it.get("path") or "",
                           "out_note": it.get("out_note") or ""} for _, it in found[:limit]],
            })
    return hits
