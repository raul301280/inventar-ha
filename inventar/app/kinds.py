"""Kinds of things that need more than a name and a place.

Car tires, 3D printer filament, electronics (monitors, PCs, chargers, simulator
controllers), cables and adapters, building materials (boards, panels, profiles), screws and fittings, tools,
food in jars, sprays and paints, sport, fishing and camping gear, papers (invoices,
contracts, letters) and jobs for a car. Each kind has
its own fields, kept in the item's `extra`. Every item also has a condition
(works, broken, for parts...), an owner, a size and an expiry date.

The app draws the forms from KINDS (sent with the snapshot, so it works
offline too) and the AI fills the fields from what it reads on labels.
"""
import datetime as dt
import re
import unicodedata

# 1.5.7: the ends of a cable or an adapter, the most common first: [key, label in the list, short name for the
# item's name, other words people and the AI use for it]
CONNECTORS = [
    ["usb-c", "USB-C", "USB-C", ["type-c", "usbc"]],
    ["usb-a", "USB-A", "USB-A", ["usba"]],
    ["micro-usb", "micro-USB", "micro-USB", ["microusb"]],
    ["lightning", "Lightning (iPhone)", "Lightning", []],
    ["hdmi", "HDMI", "HDMI", []],
    ["displayport", "DisplayPort", "DisplayPort", ["dp"]],
    ["mini-usb", "mini-USB", "mini-USB", ["miniusb"]],
    ["usb-b", "USB-B (imprimantă)", "USB-B", ["usbb"]],
    ["micro-usb3", "micro-USB 3.0 (hard disk)", "micro-USB 3.0", []],
    ["mini-hdmi", "mini-HDMI", "mini-HDMI", []],
    ["micro-hdmi", "micro-HDMI", "micro-HDMI", []],
    ["mini-displayport", "mini-DisplayPort", "mini-DisplayPort", ["mini-dp"]],
    ["dvi", "DVI", "DVI", []],
    ["vga", "VGA", "VGA", []],
    ["rj45", "rețea (RJ45)", "RJ45", ["retea", "ethernet", "lan", "netzwerk", "cat5", "cat6"]],
    ["jack35", "jack 3,5 mm", "jack 3,5 mm", ["jack", "aux", "klinke"]],
    ["jack63", "jack 6,3 mm", "jack 6,3 mm", []],
    ["rca", "RCA (cinch)", "RCA", ["cinch"]],
    ["toslink", "optic (Toslink)", "optic", ["optic", "spdif"]],
    ["coaxial", "antenă (coaxial)", "antenă", ["antena", "coax"]],
    ["xlr", "XLR", "XLR", []],
    ["dc", "mufă rotundă DC", "DC", ["hohlstecker"]],
    ["schuko", "priză 230 V (Schuko)", "Schuko", ["230v", "priza", "steckdose"]],
    ["euro", "ștecăr plat (Euro)", "Euro", ["eurostecker"]],
    ["c13", "C13 (PC, monitor)", "C13", ["kaltgeratestecker"]],
    ["c7", "C7 (în formă de 8)", "C7", []],
    ["c5", "C5 (trifoi)", "C5", ["mickey"]],
    ["sata", "SATA", "SATA", []],
    ["molex", "Molex", "Molex", []],
    ["pcie", "PCIe (placa video)", "PCIe", []],
    ["magsafe", "MagSafe", "MagSafe", []],
    ["altul", "altul", "", []],
]

# 1.5.8: a stock like a DIY store's, one thing for each size. An option is [key, label in the list, short name for the
# thing's name, other words people, shops and the AI use for it (German too: the labels in the shops are German)].
MAT_WHAT = [
    ["placa", "placă", "Placă", ["placi", "panou", "Platte", "Platten"]],
    ["scandura", "scândură", "Scândură", ["scanduri", "Brett", "Bretter", "dusumea", "lambriu"]],
    ["rigla", "riglă, șipcă, grindă", "Riglă", ["rigle", "sipca", "sipci", "grinda", "Latte", "Kantholz", "Balken"]],
    ["profil_l", "profil L (cornier)", "Profil L", ["profil", "cornier", "Winkelprofil", "Winkel"]],
    ["profil_u", "profil U", "Profil U", ["profil", "U-Profil"]],
    ["profil_t", "profil T", "Profil T", ["profil", "T-Profil"]],
    ["profil", "alt profil (Z, rigips, mobilă)", "Profil", ["profile", "Profil"]],
    ["teava_p", "țeavă pătrată, dreptunghiulară", "Țeavă pătrată", ["teava", "tevi", "Vierkantrohr", "Rechteckrohr"]],
    ["teava_r", "țeavă rotundă", "Țeavă", ["teava", "tevi", "tub", "Rohr", "Rundrohr"]],
    ["platbanda", "platbandă (bară plată)", "Platbandă", ["Flachstahl", "Flachstange", "Flacheisen"]],
    ["bara", "bară, tijă (și filetată)", "Bară", ["bare", "tija", "tije", "filetata", "Rundstange", "Gewindestange", "Stange"]],
    ["tabla", "tablă, foaie", "Tablă", ["foaie", "Blech"]],
    ["rola", "rolă (folie, plasă, izolație)", "Rolă", ["folie", "plasa", "Rolle", "Folie"]],
    ["altul", "altceva", "", []],
]
MAT_MAT = [
    ["lemn", "lemn masiv (molid, pin, fag, stejar)", "lemn", ["molid", "pin", "brad", "fag", "stejar", "Holz", "Fichte", "Kiefer", "Buche", "Eiche"]],
    ["osb", "OSB", "OSB", ["Grobspan", "OSB3"]],
    ["pal", "PAL, PAL melaminat", "PAL", ["melaminat", "Spanplatte", "Spanplatten"]],
    ["mdf", "MDF, HDF", "MDF", ["HDF", "pfl", "Hartfaser"]],
    ["placaj", "placaj, multiplex", "placaj", ["multiplex", "Sperrholz", "Multiplex"]],
    ["rigips", "gips-carton (rigips)", "rigips", ["gips", "carton", "Gipskarton", "Trockenbau"]],
    ["aluminiu", "aluminiu", "aluminiu", ["alu", "Aluminium"]],
    ["otel", "oțel", "oțel", ["fier", "metal", "Stahl", "Eisen"]],
    ["zincat", "oțel zincat", "zincat", ["galvanizat", "verzinkt"]],
    ["inox", "inox", "inox", ["Edelstahl", "rostfrei", "V2A"]],
    ["cupru", "cupru, alamă", "cupru", ["alama", "Kupfer", "Messing"]],
    ["pvc", "PVC, plastic", "PVC", ["plastic", "Kunststoff"]],
    ["plexi", "plexiglas, policarbonat", "plexi", ["plexiglas", "policarbonat", "Acrylglas", "Polycarbonat"]],
    ["sticla", "sticlă", "sticlă", ["Glas"]],
    ["izolatie", "izolație (polistiren, vată)", "izolație", ["polistiren", "vata", "XPS", "EPS", "Styropor", "Dämmung", "Mineralwolle"]],
    ["altul", "altul", "", []],
]
HW_WHAT = [
    ["surub_lemn", "șurub pentru lemn, PAL (Spax)", "Șuruburi lemn", ["surub", "suruburi", "Spax", "autofiletant", "Holzschraube", "Spanplattenschraube", "Schrauben"]],
    ["surub_metric", "șurub metric (cu piuliță)", "Șuruburi metrice", ["surub", "suruburi", "Maschinenschraube", "Zylinderschraube", "Sechskantschraube", "Schrauben"]],
    ["surub_tabla", "șurub pentru tablă, autoforant", "Șuruburi autoforante", ["surub", "suruburi", "Blechschraube", "Bohrschraube", "Schrauben"]],
    ["surub_rigips", "șurub pentru rigips", "Șuruburi rigips", ["surub", "suruburi", "Schnellbauschraube", "Trockenbauschraube", "Schrauben"]],
    ["piulita", "piuliță", "Piulițe", ["piulite", "Mutter", "Muttern"]],
    ["saiba", "șaibă", "Șaibe", ["saibe", "grower", "Unterlegscheibe", "Scheiben"]],
    ["diblu", "diblu", "Dibluri", ["dibluri", "Dübel", "Duebel"]],
    ["ancora", "ancoră, conexpand", "Ancore", ["conexpand", "Anker", "Schwerlastanker"]],
    ["cui", "cui", "Cuie", ["cuie", "Nagel", "Nägel"]],
    ["nit", "nit", "Nituri", ["nituri", "Niete", "Popniete"]],
    ["carlig", "cârlig, inel, agățătoare", "Cârlige", ["carlige", "inel", "Haken", "Öse"]],
    ["balama", "balama", "Balamale", ["balamale", "Scharnier", "Topfband"]],
    ["coltar", "colțar, plăcuță, vinclu", "Colțare", ["coltare", "vinclu", "placuta", "Winkelverbinder", "Lochplatte"]],
    ["glisiera", "glisieră", "Glisiere", ["glisiere", "Schubladenauszug", "Auszug"]],
    ["maner", "mâner, buton", "Mânere", ["manere", "buton", "Griff", "Knopf"]],
    ["colier", "colier, bridă", "Coliere", ["coliere", "brida", "Schelle", "Rohrschelle", "Kabelbinder"]],
    ["altul", "altceva", "", []],
]
HW_HEAD = [
    ["pz", "Pozidriv (PZ)", "PZ", ["pozidriv"]],
    ["ph", "Phillips (PH)", "PH", ["phillips", "cruce"]],
    ["torx", "Torx (TX)", "Torx", ["tx", "stea"]],
    ["imbus", "imbus", "imbus", ["inbus", "allen", "Innensechskant"]],
    ["hex", "hexagonal", "cap hexagonal", ["hexagonal", "Sechskant"]],
    ["plat", "drept (−)", "cap drept", ["Schlitz"]],
    ["altul", "altul", "", []],
]
HW_FINISH = [
    ["zincat", "zincat", "zincat", ["galvanizat", "verzinkt"]],
    ["inox", "inox (A2, A4)", "inox", ["A2", "A4", "Edelstahl", "rostfrei"]],
    ["negru", "negru, fosfatat", "negru", ["schwarz", "phosphatiert"]],
    ["galben", "zincat galben", "zincat galben", ["gelb verzinkt"]],
    ["alama", "alamă", "alamă", ["Messing"]],
    ["altul", "altul", "", []],
]
TOOL_WHAT = [
    ["manuala", "sculă de mână", "", ["unealta", "unelte", "Werkzeug", "Handwerkzeug"]],
    ["electrica", "sculă electrică", "", ["electrica", "Elektrowerkzeug", "Maschine"]],
    ["acumulator", "acumulator, încărcător", "", ["acumulator", "acumulatori", "baterie", "incarcator", "Akku", "Ladegerät"]],
    ["accesoriu", "accesoriu: burghiu, bit, disc, pânză", "", ["burghiu", "burghie", "bit", "biti", "disc", "discuri", "panza",
                                                            "Bohrer", "Bits", "Trennscheibe", "Sägeblatt"]],
    ["masura", "de măsurat, de marcat", "", ["ruleta", "nivela", "metru", "Wasserwaage", "Zollstock", "Maßband"]],
    ["altul", "altceva", "", []],
]
TOOL_FOR = [
    ["lemn", "lemn", "", ["Holz"]],
    ["metal", "metal", "", ["Metall", "Stahl"]],
    ["beton", "beton, zidărie", "", ["zidarie", "caramida", "Beton", "Stein", "Mauerwerk"]],
    ["faianta", "faianță, gresie", "", ["gresie", "Fliesen", "Keramik"]],
    ["universal", "universal", "", []],
]

KINDS = {
    "roti": {
        "label": "Roți, anvelope",
        "size_hint": "205/55 R16 91V",
        "fields": [
            {"k": "car", "label": "Mașina", "type": "car"},
            {"k": "season", "label": "Sezon", "type": "select",
             "options": [["vara", "vară"], ["iarna", "iarnă"], ["all", "toate anotimpurile"]]},
            {"k": "rims", "label": "Jante", "type": "select",
             "options": [["aliaj", "aliaj"], ["otel", "oțel"], ["fara", "fără jante"]]},
            {"k": "rim", "label": "Janta (lățime, ET, prindere)", "placeholder": "6,5Jx16 ET45 5x112"},
            {"k": "dot", "label": "DOT (săptămâna și anul)", "placeholder": "2321"},
            {"k": "tread", "label": "Profil (mm)", "type": "number", "step": "0.5"},
            {"k": "alpine", "label": "Au fulgul de zăpadă pe flanc (3PMSF)", "type": "check"},
            {"k": "bolts", "label": "Șuruburi / piulițe", "type": "select",
             "options": [["aceleasi", "aceleași ca la celălalt set"], ["proprii", "separate, stau cu roțile"],
                         ["de_cumparat", "trebuie cumpărate"]]},
            {"k": "lock", "label": "Antifurt: unde e cheia, codul", "placeholder": "cheia în torpedou, cod pe card"},
            {"k": "tpms", "label": "Au senzori de presiune (RDKS)", "type": "check"},
            {"k": "pressure", "label": "Presiune (bar)", "placeholder": "2,3 față / 2,1 spate"},
            {"k": "torque", "label": "Strângere (Nm)", "type": "number", "step": "5"},
            {"k": "km_total", "label": "Km făcuți cu ele (aprox.)", "type": "number", "step": "100"},
            # 1.5.1: a size that is not in the car's papers, allowed by the user (CoC, ABE)
            {"k": "size_ok", "label": "Mărimea e permisă la mașină, chiar dacă nu e în talon", "type": "check", "ai": False},
        ],
    },
    "filament": {
        "label": "Filament 3D",
        "size_hint": "1,75 mm",
        "fields": [
            {"k": "material", "label": "Material", "type": "select",
             "options": [[m, m] for m in ("PLA", "PLA+", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PVA", "altul")]},
            {"k": "color", "label": "Culoare", "placeholder": "negru mat"},
            {"k": "brand", "label": "Marcă", "placeholder": "Bambu, eSun, Sunlu…"},
            {"k": "weight", "label": "Greutate (g)", "type": "number", "step": "50"},
            {"k": "left", "label": "Rămas (%)", "type": "number", "step": "5"},
            {"k": "opened", "label": "Deschis pe", "type": "date"},
            {"k": "dry", "label": "Ținut la uscat (pungă sau cutie cu silicagel)", "type": "check"},
        ],
    },
    "electronic": {
        "label": "Electronice, PC, încărcătoare",
        "size_hint": "27 inch",
        "fields": [
            {"k": "specs", "label": "Specificații", "placeholder": "i5-8500, 16 GB, SSD 512 GB · 27\" 1440p"},
            {"k": "for_device", "label": "Merge cu", "placeholder": "Laptop Lenovo T480, PC, PS5"},
            {"k": "power", "label": "Alimentare, ieșire", "placeholder": "19,5 V 3,33 A · USB-C 65 W"},
        ],
    },
    # 1.5.7: cables and adapters. Both ends come from one list, so „USB-C la Lightning” is found whichever end is
    # written first and USB-A is not taken for USB-C; then the length and what it carries (power, speed, video).
    "cablu": {
        "label": "Cabluri, adaptoare",
        "size_hint": "3×1,5 mm² la 230 V",
        "fields": [
            {"k": "what", "label": "Ce e", "type": "select",
             "options": [["cablu", "cablu"], ["adaptor", "adaptor, mufă"], ["prelungitor", "prelungitor"], ["hub", "hub, distribuitor"]]},
            {"k": "end1", "label": "Capăt 1", "type": "select", "options": CONNECTORS},
            {"k": "end2", "label": "Capăt 2", "type": "select", "options": CONNECTORS},
            {"k": "length", "label": "Lungime", "placeholder": "1 m, 30 cm"},
            {"k": "spec", "label": "Putere, viteză", "placeholder": "100 W, USB 3.2, HDMI 2.1, Cat 6"},
            {"k": "for_device", "label": "Merge cu", "placeholder": "telefon, laptop, imprimantă"},
        ],
    },
    # 1.5.8: boards, panels, profiles, tubes. The size goes to the item's size, written the same way (2500×1250×18,
    # 20×20×2): the search finds „osb 18” and „20x20”; the name is made from what it is, the material and the size.
    "material": {
        "label": "Materiale: plăci, lemn, profile",
        "size_hint": "2500×1250×18 · 20×20×2 · Ø22×1",
        "fields": [
            {"k": "what", "label": "Ce e", "type": "select", "options": MAT_WHAT},
            {"k": "mat", "label": "Material", "type": "select", "options": MAT_MAT},
            {"k": "length", "label": "Lungime", "placeholder": "3 m, 250 cm"},
            {"k": "finish", "label": "Culoare, finisaj", "placeholder": "alb, stejar, eloxat"},
        ],
    },
    # 1.5.8: screws, nuts, plugs, hinges: the size (4×40, M6×30), the head, zinc or stainless; „puțin” puts it on the
    # shopping list (nobody counts screws: the box is full, half full or nearly empty)
    "feronerie": {
        "label": "Șuruburi, feronerie",
        "size_hint": "4×40, M6×30, Ø8",
        "fields": [
            {"k": "what", "label": "Ce e", "type": "select", "options": HW_WHAT},
            {"k": "head", "label": "Cap", "type": "select", "options": HW_HEAD},
            {"k": "finish", "label": "Material", "type": "select", "options": HW_FINISH},
            {"k": "level", "label": "Cât a rămas", "type": "select",
             "options": [["plin", "plin"], ["jumatate", "pe jumătate"], ["putin", "puțin, de luat"]], "ai": False},
        ],
    },
    # 1.5.8: hand and power tools, their batteries and chargers, drill bits, discs, blades: which battery a tool takes
    # (one battery fits all the tools of its series) and the size of an accessory
    "scula": {
        "label": "Scule, accesorii",
        "size_hint": "Ø 8 mm, 125 mm, PH2",
        "fields": [
            {"k": "what", "label": "Ce e", "type": "select", "options": TOOL_WHAT},
            {"k": "battery", "label": "Acumulator", "placeholder": "ex. 18 V Bosch"},
            {"k": "for_what", "label": "Pentru", "type": "select", "options": TOOL_FOR},
        ],
    },
    # 1.5.8: food in jars and other food kept for later (jam, cheese, lard, preserves): what is inside is its name;
    # from whom, when it was put there, and until about when it is good (the reminder comes as for anything that expires)
    "aliment": {
        "label": "Alimente, borcane",
        "size_hint": "370 ml, 720 ml, 1 kg",
        "fields": [
            {"k": "from", "label": "De la cine", "placeholder": "făcut acasă, cumpărat, primit"},
            {"k": "made", "label": "Pus pe", "type": "date"},
        ],
    },
    "chimice": {
        "label": "Spray-uri, vopsele, chimicale",
        "size_hint": "400 ml, 2,5 l",
        "fields": [
            {"k": "opened", "label": "Deschis pe", "type": "date"},
            {"k": "pao", "label": "Bun după deschidere (luni)", "type": "number", "step": "1"},
            {"k": "frost", "label": "Se strică dacă îngheață (pe bază de apă, silicon, adeziv)", "type": "check"},
        ],
    },
    # 1.5: medicines. The box says until when it is good (EXP, „Verwendbar bis”) and often how long after opening
    # (drops, syrups, creams); the AI reads both and says in Romanian what it is for. „L-am deschis azi” starts the
    # count; the reminder comes for whichever ends first. The square code on the box (DataMatrix) has the exact date.
    # 1.5.2: several boxes of the same medicine, each with its own date, pills left and the day it was opened ("packs");
    # the item's count, expiry and opening day follow them (see clean_item).
    "medicament": {
        "label": "Medicamente",
        "size_hint": "20 comprimate, 100 ml",
        "fields": [
            {"k": "for", "label": "Pentru ce e", "placeholder": "dureri de cap, febră"},
            {"k": "substance", "label": "Substanța activă și doza", "placeholder": "paracetamol 500 mg"},
            {"k": "opened", "label": "Deschis pe", "type": "date"},
            {"k": "pao_days", "label": "Bun după deschidere (zile)", "type": "number", "step": "1", "placeholder": "28; 6 luni = 180"},
            {"k": "lot", "label": "Lot (Ch.-B.)", "placeholder": "AB1234"},
            # 1.5.6: what is counted in a box: pills, capsules, sachets…; an ointment, a syrup or a spray is not counted
            {"k": "form", "label": "Ce e în cutie", "type": "select",
             "options": [["pastile", "pastile, comprimate"], ["capsule", "capsule"], ["plicuri", "plicuri"], ["fiole", "fiole"],
                         ["supozitoare", "supozitoare"], ["unguent", "unguent, cremă, gel"], ["sirop", "sirop, picături, soluție"],
                         ["spray", "spray"], ["altul", "altceva"]]},
            {"k": "pack", "label": "Bucăți într-o cutie plină", "type": "number", "step": "1", "placeholder": "20"},
            {"k": "packs", "label": "Cutii", "type": "packs", "ai": False},
        ],
    },
    "sport": {
        "label": "Sport, pescuit, camping",
        "size_hint": "38, 4 persoane",
        "fields": [
            {"k": "activity", "label": "Pentru", "type": "select",
             "options": [["pescuit", "pescuit"], ["patinaj", "patinaj"], ["schi", "schi, sanie"], ["camping", "camping"],
                         ["bicicleta", "bicicletă"], ["apa", "apă, înot"], ["altul", "altceva"]]},
        ],
    },
    # papers in folders: invoices, contracts, letters. The photo is of the paper itself; the AI reads it.
    "act": {
        "label": "Acte, facturi, scrisori",
        "size_hint": "",
        "fields": [
            {"k": "doctype", "label": "Ce fel de act", "type": "select",
             "options": [["factura", "factură"], ["bon", "bon, chitanță"], ["contract", "contract"], ["asigurare", "asigurare"],
                         ["talon", "talon (partea I, Fahrzeugschein)"], ["carte", "cartea mașinii (partea a II-a, Fahrzeugbrief)"],
                         ["scrisoare", "scrisoare"], ["banca", "bancă, extras de cont"], ["taxe", "taxe, impozite"],
                         ["salariu", "salariu, pensie"], ["medical", "medical"], ["oficial", "act oficial, certificat, diplomă"],
                         ["garantie", "garanție, manual"], ["altul", "altul"]]},
            {"k": "from", "label": "De la cine", "placeholder": "Telekom, Finanzamt, Allianz"},
            {"k": "date", "label": "Data actului", "type": "date"},
            {"k": "amount", "label": "Suma (€)", "type": "number", "step": "0.01"},
            {"k": "ref", "label": "Număr (factură, contract, client)", "placeholder": "RE-2026-1234"},
            {"k": "cancel_by", "label": "De reziliat sau prelungit până pe", "type": "date"},
            {"k": "keep", "label": "Se păstrează", "type": "select",
             "options": [["2", "2 ani"], ["3", "3 ani"], ["4", "4 ani"], ["10", "10 ani"], ["mereu", "pentru totdeauna"]]},
            {"k": "car", "label": "Pentru mașina", "type": "car"},
            {"k": "phone", "label": "Telefon (asistență, daune)", "placeholder": "+49 …"},
            # 1.5: the car's papers (talon, insurance) stay only in Home Assistant: no AI reads their photos
            {"k": "no_ai", "label": "Fără AI: pozele nu pleacă din Home Assistant", "type": "check", "ai": False},
            # 1.5.9: the folder it should go in, as the AI read it (a new paper, or one in the wrong folder);
            # "new:<name>" when none fits and a new folder is proposed
            {"k": "to", "label": "De pus în dosarul", "type": "ref", "ai": False},
            # 1.5.9: it came by mail: only its PDF is kept, in the app; there is no paper of it in the folder
            {"k": "digital", "label": "Doar în aplicație (PDF din mail, fără hârtie)", "type": "check", "ai": False},
            # 1.7.0: it came from a mailbox by itself: which account, who sent it, the subject, when, a link to the mail
            {"k": "mail", "label": "Din mail", "type": "obj", "ai": False},
            # 1.7.0: added by the app, not looked over yet (the list „De verificat”); gone once he says it is right
            {"k": "review", "label": "De verificat (venit singur din mail)", "type": "check", "ai": False, "hide": True},
        ],
    },
    # not a thing on a shelf: a job for a car (a problem to fix, an idea for later), with its text and photos.
    # It lives "in" the car, so it gets photos, notes and history like any item; the AI never picks it.
    "lucrare": {
        "label": "Lucrare la mașină (problemă, idee)",
        "size_hint": "",
        "ai": False,
        "fields": [
            {"k": "car", "label": "Mașina", "type": "car"},
            {"k": "type", "label": "Ce e", "type": "select",
             "options": [["problema", "problemă de rezolvat"], ["idee", "idee pe viitor"]]},
            {"k": "prio", "label": "Cât de urgent", "type": "select",
             "options": [["urgent", "urgent"], ["curand", "curând"], ["candva", "când am timp"]]},
            {"k": "status", "label": "Stare", "type": "select",
             "options": [["de_facut", "de făcut"], ["in_lucru", "în lucru"], ["facut", "făcut"]]},
            {"k": "parts", "label": "Piese, materiale", "placeholder": "becuri H7, siguranțe, cabluri"},
            {"k": "cost", "label": "Cost (€)", "type": "number", "step": "1"},
            {"k": "due", "label": "Până când", "type": "date"},
            {"k": "done", "label": "Făcut pe", "type": "date"},
            {"k": "km", "label": "La km", "type": "number", "step": "1"},
            {"k": "doc", "label": "Factura", "type": "ref"},   # the paper (an "act" item) with the invoice
        ],
    },
}
TASK = "lucrare"

CONDITIONS = [["", "funcționează"], ["de rezervă", "de rezervă"], ["incomplet", "incomplet"],
              ["de verificat", "de verificat"], ["de reparat", "de reparat"], ["defect", "defect"],
              ["pentru piese", "pentru piese"], ["de vândut", "de vândut"], ["de aruncat", "de aruncat"]]
NOT_USABLE = {"defect", "pentru piese", "de aruncat"}


def _date(v):
    """YYYY-MM-DD, or YYYY-MM (last day of that month), or '' when it is not a date."""
    s = str(v or "").strip()
    m = re.match(r"^(\d{4})-(\d{2})(?:-(\d{2}))?", s)
    if not m:
        return ""
    y, mo = int(m.group(1)), int(m.group(2))
    try:
        if m.group(3):
            return dt.date(y, mo, int(m.group(3))).isoformat()
        nxt = dt.date(y + (mo == 12), mo % 12 + 1, 1)
        return (nxt - dt.timedelta(days=1)).isoformat()
    except ValueError:
        return ""


# 1.5.6: how a medicine's pieces are called; a form missing here (ointment, syrup, spray) is not counted at all
MED_PIECES = {"": ("pastilă", "pastile"), "pastile": ("pastilă", "pastile"), "capsule": ("capsulă", "capsule"),
              "plicuri": ("plic", "plicuri"), "fiole": ("fiolă", "fiole"), "supozitoare": ("supozitor", "supozitoare")}
MED_WORDS = {"pastile": "pastile tablete comprimate Tabletten", "capsule": "capsule pastile Kapseln",
             "plicuri": "plicuri Beutel", "fiole": "fiole Ampullen", "supozitoare": "supozitoare Zäpfchen",
             "unguent": "unguent cremă gel Salbe Creme", "sirop": "sirop picături soluție Saft Sirup Tropfen",
             "spray": "spray Spray", "altul": ""}
_FORMS = [   # from the name (or the search words) of a medicine kept before 1.5.6; the first that matches
    ("unguent", r"salbe|unguent|\bcrem[aeă]\b|creme\b|\bgel\b|(?:schmerz|k[uü]hl|wund|heil|haut|zahn|mund|augen|nasen|sport|emul)gel\b|paste\b"),
    ("spray", r"spray"),
    ("supozitoare", r"z[aä]pfchen|supozit"),
    ("fiole", r"ampull|\bfiol"),
    ("plicuri", r"beutel|\bplicuri\b|sachet|granulat"),
    ("capsule", r"kapsel|capsul"),
    ("sirop", r"sirup|\bsirop|\bsaft\b|hustensaft|tropfen|pic[aă]turi|fluid|l[oö]sung|solu[tț]ie"),
    ("pastile", r"tablette|tablete|comprimat|dragee|drajeu|lutsch|pastil"),
]


def infer_form(name, words="") -> str:
    """The form a medicine most likely has, from its name first, then its search words; "" when nothing says it."""
    for text in (name or "", words or ""):
        low = str(text).lower()
        for form, pat in _FORMS:
            if re.search(pat, low):
                return form
    return ""


def med_pieces(it):
    """("pastilă", "pastile") or the like for a medicine whose pieces are counted, None for an ointment, a syrup or a spray."""
    return MED_PIECES.get((it.get("extra") or {}).get("form") or "")


def fold(s) -> str:
    """Lower case, without diacritics: „Rețea” → „retea”."""
    return "".join(c for c in unicodedata.normalize("NFD", str(s or "").lower()) if not unicodedata.combining(c))


# 1.5.7: a connector written in many ways is one word: „usb c”, „USB Type-C”, „Typ-C” → usb-c; „micro usb” → micro-usb.
# The same rules are in app.js (connNorm), for the search.
_CONN_RE = [(re.compile(p), w) for p, w in (
    (r"\bmicro[\s-]*usb[\s-]*3(?:[.,]0)?\b", "micro-usb3"),
    (r"\bmicro[\s-]*usb\b", "micro-usb"),
    (r"\bmini[\s-]*usb\b", "mini-usb"),
    (r"(?<![\w-])usb[\s-]*(?:type|typ|tip)?[\s-]*c\b", "usb-c"),
    (r"(?<![\w-])usb[\s-]*(?:type|typ|tip)?[\s-]*a\b", "usb-a"),
    (r"(?<![\w-])usb[\s-]*(?:type|typ|tip)?[\s-]*b\b", "usb-b"),
    (r"\btype?[\s-]*c\b", "usb-c"),
    (r"\btype[\s-]*a\b", "usb-a"),
    (r"\bmicro[\s-]*hdmi\b", "micro-hdmi"),
    (r"\bmini[\s-]*hdmi\b", "mini-hdmi"),
    (r"\bmini[\s-]*(?:dp|display[\s-]*port)\b", "mini-displayport"),
    (r"(?<![\w-])(?:dp|display[\s-]*port)\b", "displayport"),
    (r"\brj[\s-]*45\b", "rj45"),
)]
CONN_BY_KEY = {c[0]: c for c in CONNECTORS}
CONN_KEYS = {c[0] for c in CONNECTORS if c[0] != "altul"}
CONN_ALIAS = {a: c[0] for c in CONNECTORS for a in c[3]}
# a cable named after one end only is the same at both: „Cablu HDMI” (not „Cablu USB-C”: A or C at the other end)
_SAME_BOTH = {"hdmi", "displayport", "rj45", "toslink", "coaxial", "xlr", "jack35", "jack63", "rca", "dvi", "vga"}
_CABLE_HEAD = re.compile(r"^(?:\d+\s*x\s*)?(cablu\w*|kabel\w*|cable|adapt\w*|prelungitor\w*|verlangerung\w*|hub)\b")


def conn_norm(t: str) -> str:
    for r, w in _CONN_RE:
        t = r.sub(w, t)
    return t


def clean_length(v) -> str:
    """„1.5m” → „1,5 m”, „150cm” → „150 cm”; what is not a length stays as written."""
    s = str(v or "").strip()
    m = re.fullmatch(r"(\d+(?:[.,]\d+)?)\s*(m|cm|mm|metri|metru|meter|metre)\.?", s, re.I)
    if not m:
        return s[:120]
    unit = m.group(2).lower()
    return f"{m.group(1).replace('.', ',')} {'m' if unit.startswith('met') else unit}"


def infer_cable(name):
    """1.5.7: „Cablu USB-C la Lightning, 1 m”, typed or said, is a cable with its two ends; None for anything else."""
    t = conn_norm(fold(name))
    m = _CABLE_HEAD.match(t)
    if not m:
        return None
    ends = [k for k in (w if w in CONN_KEYS else CONN_ALIAS.get(w) for w in re.findall(r"[a-z0-9-]+", t[m.end():])) if k]
    if not ends:
        return None
    head = m.group(1)
    what = ("adaptor" if head.startswith("adapt") else "prelungitor" if head.startswith(("prelung", "verlang"))
            else "hub" if head == "hub" else "cablu")
    x = {"what": what, "end1": ends[0]}
    if len(ends) > 1:
        x["end2"] = ends[1]
    elif what == "cablu" and ends[0] in _SAME_BOTH:
        x["end2"] = ends[0]
    n = re.search(r"(\d+(?:[.,]\d+)?)\s*(m|cm)\b", t)
    if n:
        x["length"] = clean_length(n.group(0))
    return x


# 1.5.8: a size is written one way, so the search finds it however it was typed: „20 x 20 x 2” → „20×20×2”,
# „m6x30” → „M6×30”, „4.5x50” → „4,5×50”, „ø 8” → „Ø8”, „18mm” → „18 mm”. The same rules are in app.js (sizeNorm).
SIZE_KINDS = {"material", "feronerie", "scula"}
_DIM_X = re.compile(r"(?<=\d)\s*[xX*×]\s*(?=[\dMmØø⌀])")


def clean_size(v) -> str:
    s = " ".join(str(v or "").split())
    s = _DIM_X.sub("×", s)
    s = re.sub(r"(?<=\d)\.(?=\d)", ",", s)
    s = re.sub(r"\bm(?=\d)", "M", s)
    s = re.sub(r"[øØ⌀]\s*(?=\d)", "Ø", s)
    s = re.sub(r"(?<=\d)(mm|cm)\b", r" \1", s)
    return s[:60]


_NUM = r"\d+(?:[.,]\d+)?"
_DIMS = re.compile(rf"(?:[øØ⌀]\s*)?{_NUM}(?:\s*[x×*]\s*{_NUM})+|[øØ⌀]\s*{_NUM}")
_THICK = re.compile(rf"\b({_NUM})\s*mm\b")
_LEN = re.compile(rf"\b({_NUM})\s*(m|cm|metri|metru)\b")
_MAT_HEAD = [   # the first word of the name: what it is
    (r"plac[aie]", "placa"), (r"scandur\w*", "scandura"), (r"(?:rigl|sipc|grind)\w*", "rigla"), (r"cornier\w*", "profil_l"),
    (r"profil\w*\s+(?:in\s+)?l\b", "profil_l"), (r"profil\w*\s+(?:in\s+)?u\b", "profil_u"),
    (r"profil\w*\s+(?:in\s+)?t\b", "profil_t"), (r"profil\w*", "profil"),
    (r"tea?v\w*\s+(?:patrat|dreptunghi|rectangular)\w*", "teava_p"), (r"tea?v\w*", "teava_r"), (r"platband\w*", "platbanda"),
    (r"(?:bar[aei]|tij[aei])\b", "bara"), (r"tabl[aei]\b", "tabla"), (r"rol[aei]\b", "rola"),
]
_MAT_WORDS = [   # anywhere in the name: the material
    (r"\bosb", "osb"), (r"\bpal\b", "pal"), (r"\b[mh]df\b", "mdf"), (r"\b(?:placaj|multiplex|sperrholz)", "placaj"),
    (r"\b(?:rigips|gips)", "rigips"), (r"\bal(?:u|uminiu)\b", "aluminiu"), (r"\binox", "inox"),
    (r"\b(?:zincat|galvanizat)", "zincat"), (r"\b(?:otel|fier)\b", "otel"), (r"\b(?:cupru|alama)\b", "cupru"),
    (r"\bpvc\b", "pvc"), (r"\b(?:plexi|policarbonat)", "plexi"), (r"\bsticla\b", "sticla"),
    (r"\b(?:polistiren|vata|izolatie|xps|eps)\b", "izolatie"), (r"\b(?:lemn|molid|pin|brad|fag|stejar)\b", "lemn"),
]
_NOT_MAT = re.compile(r"\b(?:video|de baza|de retea|de sunet|de calcat|de tocat|de surf|de sah|de protectie|portbagaj|magnetic|scolar"
                      r"|de pescuit|de filament|pentru filament)")
_HW_HEAD = [
    (r"surub(?!elni)\w*", "surub"), (r"piulit\w*", "piulita"), (r"saib\w*", "saiba"), (r"dibl\w*", "diblu"), (r"(?:conexpand|ancor)\w*", "ancora"),
    (r"cui(?:e|ul)?\b", "cui"), (r"nit(?:uri)?\b", "nit"), (r"carlig\w*", "carlig"), (r"balama\w*", "balama"),
    (r"(?:coltar|vinclu)\w*", "coltar"), (r"glisier\w*", "glisiera"), (r"maner\w*", "maner"), (r"(?:colier|brid[aei])\w*", "colier"),
]
_NOT_HW = re.compile(r"\b(?:pescuit|undit|crap|nada|auto|masina|remorc|barc|perl|aur\b|argint|bijuter|extensibil|canapea)")   # a hook for fishing, a boat anchor, a necklace (colier), a corner sofa (colțar)
_HW_SIZE = re.compile(rf"\bm\s*{_NUM}(?:\s*[x×*]\s*{_NUM})?\b|\b{_NUM}\s*[x×*]\s*{_NUM}\b|[øØ⌀]\s*{_NUM}|\b(?:{_NUM}\s*[-–]\s*)?{_NUM}\s*mm\b")   # 1.5.8: a hose clamp „20-32 mm”


def infer_stock(name):
    """1.5.8: „Placă OSB 12 mm 2500x1250”, „Șuruburi 4x40 Torx inox”, typed or said: (kind, extra, size), or None.
    A board or a profile needs its material or its size too, so a cutting board or a video card is not taken for one."""
    t = fold(name).strip()
    for pat, what in _HW_HEAD:
        m = re.match(pat, t)
        if m and not _NOT_HW.search(t):
            rest = t[m.end():]
            sz = _HW_SIZE.search(rest)
            size = clean_size(sz.group(0)) if sz else ""
            if what == "surub":
                what = ("surub_tabla" if re.search(r"\b(?:tabla|autoforant)", rest) else "surub_rigips" if "rigips" in rest
                        else "surub_metric" if re.search(r"\bmetric|^m\d", size.lower()) else "surub_lemn")
            x = {"what": what}
            for pat2, k in ((r"\btorx|\btx\s*\d", "torx"), (r"\bpz\s*\d?\b", "pz"), (r"\bph\s*\d?\b", "ph"),
                            (r"\b(?:imbus|inbus)", "imbus"), (r"\bhexagonal", "hex")):
                if re.search(pat2, rest):
                    x["head"] = k
                    break
            for pat2, k in ((r"\binox", "inox"), (r"\b(?:zincat|galvanizat)", "zincat"), (r"\balama\b", "alama"), (r"\bnegr", "negru")):
                if re.search(pat2, rest):
                    x["finish"] = k
                    break
            return "feronerie", x, size
    what = next((w for pat, w in _MAT_HEAD if re.match(pat, t)), None)
    mat = next((k for pat, k in _MAT_WORDS if re.search(pat, t)), None)
    if not what and mat in ("osb", "pal", "mdf", "placaj", "rigips") and re.match(_MAT_WORDS[[k for _, k in _MAT_WORDS].index(mat)][0], t):
        what = "placa"   # „OSB 12 mm”: a panel
    if not what or _NOT_MAT.search(t):
        return None
    dims, thick = _DIMS.search(t), _THICK.search(t)
    size = clean_size(dims.group(0)) if dims else ""
    if thick and (not dims or thick.start() < dims.start() or thick.start() > dims.end()):
        size = f"{size}×{thick.group(1)}" if size and size.count("×") == 1 and what in ("placa", "scandura", "tabla") \
            else size or clean_size(thick.group(0))
    if not size and what == "bara":   # a threaded rod: „Bară filetată M8”
        m8 = re.search(rf"\bm\s*{_NUM}\b", t)
        size = clean_size(m8.group(0).replace(" ", "")) if m8 else ""
    if not mat and not size and not (what == "rola" and re.search(r"\b(?:folie|plasa|banda|membrana)", t)):
        return None
    x = {"what": what, **({"mat": mat} if mat else {})}
    n = _LEN.search(t)
    if n and not (dims and dims.start() <= n.start() < dims.end()):
        x["length"] = clean_length(n.group(0).replace("metri", "m").replace("metru", "m"))
    return "material", x, size


def clean_packs(v) -> list:
    """A medicine's boxes: pills left (n) and when full (of), expiry, opening day, batch and serial (from the square code)."""
    out = []
    for p in (v if isinstance(v, list) else [])[:60]:
        if not isinstance(p, dict):
            continue
        q = {}
        for k in ("n", "of"):
            try:
                x = int(float(str(p.get(k)).replace(",", "."))) if p.get(k) not in (None, "") else None
            except ValueError:
                x = None
            if x is not None and 0 <= x <= 100000:
                q[k] = x
        if "n" in q and "of" in q and q["n"] > q["of"]:
            q["of"] = q["n"]
        for k in ("exp", "opened"):
            d = _date(p.get(k))
            if d:
                q[k] = d
        for k in ("lot", "sn"):
            t = str(p.get(k) or "").strip()[:40]
            if t:
                q[k] = t
        out.append(q)
    return out


def clean_facts(v) -> list:
    """1.5.7: the answers to the AI's questions about a thing („alimentare: baterii AA”), kept whatever its kind."""
    out = []
    for f in (v if isinstance(v, list) else [])[:40]:
        if len(out) >= 8:   # 1.5.10: eight different ones (the person's answers and what is read on a label), not the first eight given
            break
        if isinstance(f, dict):
            k, val = " ".join(str(f.get("k") or "").split())[:30], " ".join(str(f.get("v") or "").split())[:80]
            if k and val and k.lower() not in {x["k"].lower() for x in out}:
                out.append({"k": k, "v": val})
    return out


def clean_ask(v, kind) -> list:
    """1.5.7: up to 3 questions about this very thing (a mouse: batteries or a cable, complete, works?), each with 2-5
    short answers to tap; "field" = a text field of its kind that the answer fills (the length of a cable)."""
    if kind in ("medicament", "act", "roti"):   # these have their own forms
        return []
    fields = {f["k"] for f in KINDS.get(kind, {}).get("fields", []) if f.get("type") is None} | {"size"}   # 1.5.8: a board's thickness
    out = []
    for q in (v if isinstance(v, list) else [])[:3]:
        if not isinstance(q, dict):
            continue
        text, k = " ".join(str(q.get("q") or "").split())[:90], " ".join(str(q.get("k") or "").split())[:30]
        ans = []
        for a in q.get("a") if isinstance(q.get("a"), list) else []:
            a = " ".join(str(a or "").split())[:40]
            if a and a.lower() not in {x.lower() for x in ans}:
                ans.append(a)
        if text and k and len(ans) >= 2 and k.lower() not in {x["k"].lower() for x in out}:
            field = str(q.get("field") or "")
            out.append({"k": k, "q": text, "a": ans[:5], **({"field": field} if field in fields else {})})
    return out


def option_label(kind, key, value):
    """The words of a chosen option: „factura” → „factură”."""
    for f in KINDS.get(kind, {}).get("fields", []):
        if f["k"] == key and f.get("type") == "select":
            for o in f["options"]:
                if o[0] == value:
                    return o[1]
    return str(value or "")


def clean(kind, extra):
    """Keep only a known kind and the fields that belong to it, with the right types; the answers about it (facts) always."""
    kind = kind if kind in KINDS else ""
    facts = clean_facts(extra.get("facts")) if isinstance(extra, dict) else []
    if not kind or not isinstance(extra, dict):
        return kind, ({"facts": facts} if facts else {})
    out = {"facts": facts} if facts else {}
    for f in KINDS[kind]["fields"]:
        v = extra.get(f["k"])
        if v in (None, ""):
            continue
        t = f.get("type")
        if t == "number":
            try:
                v = float(str(v).replace(",", "."))
            except ValueError:
                continue
            v = int(v) if v == int(v) else v
        elif t == "check":
            v = v is True or str(v).lower() in ("1", "true", "da", "yes", "on")
            if not v:
                continue
        elif t == "date":
            v = _date(v)
            if not v:
                continue
        elif t == "select":
            v = str(v).strip()
            keys = {o[0] for o in f["options"]}
            if v not in keys:
                low = {o[0].lower(): o[0] for o in f["options"]} | {o[1].lower(): o[0] for o in f["options"]}
                low |= {fold(o[2]): o[0] for o in f["options"] if len(o) > 2 and o[2]}   # 1.5.7: „Lightning”, „Type-C”
                low |= {fold(a): o[0] for o in f["options"] if len(o) > 3 for a in o[3]}
                v = low.get(v.lower()) or low.get(fold(v)) or low.get(conn_norm(fold(v))) or ""
            if not v:
                continue
        elif t == "packs":   # 1.5.2: a medicine's boxes; an empty list = none left
            v = clean_packs(v)
        elif t in ("car", "ref"):   # the id of a car, or of another item (a temporary id until it syncs)
            v = int(v) if str(v).isdigit() else str(v)[:40]
        elif t == "obj":   # 1.7.0: a few words about where it came from (the mail)
            v = clean_obj(v)
            if not v:
                continue
        else:
            v = clean_length(v) if f["k"] == "length" else str(v).strip()[:120]
        out[f["k"]] = v
    return kind, out


OBJ_KEYS = {"acc": 0, "who": 64, "addr": 200, "from": 200, "subj": 300, "date": 20, "link": 700, "file": 160,
            "mid": 250}   # 1.7.6: the mail's Message-ID, to find it again when it was moved


def clean_obj(v) -> dict:
    """1.7.0: where a mail act came from: short texts under known keys only (the mail account's id as a number)."""
    if not isinstance(v, dict):
        return {}
    out = {}
    for k, n in OBJ_KEYS.items():
        x = v.get(k)
        if x in (None, ""):
            continue
        if k == "acc":
            if str(x).isdigit():
                out[k] = int(x)
            continue
        x = " ".join(str(x).split())[:n]
        if k == "link" and not x.startswith("https://"):
            continue
        if x:
            out[k] = x
    return out


def words(item) -> str:
    """Searchable text from an item's kind, fields, condition, owner and size."""
    kind = item.get("kind") or ""
    x = item.get("extra") or {}
    parts = [item.get("cond") or "", item.get("cond_note") or "", item.get("owner") or "", item.get("size") or ""]
    parts += [f"{f['k']} {f['v']}" for f in clean_facts(x.get("facts"))]   # 1.5.7: „alimentare baterii AA”
    if kind in KINDS:
        parts.append(KINDS[kind]["label"])
        for f in KINDS[kind]["fields"]:
            v = x.get(f["k"])
            if v in (None, "", False) or f.get("type") in ("car", "ref", "date", "number", "packs") or f.get("hide"):
                continue
            if f.get("type") == "obj":   # 1.7.0: who sent the mail and its subject can be searched
                parts += [str(v.get(k)) for k in ("from", "subj") if isinstance(v, dict) and v.get(k)]
                continue
            if f.get("type") == "select":   # its label and, 1.5.8, the other words for it („cornier”, „Spax”, „ethernet”)
                o = next((o for o in f["options"] if o[0] == v), None)
                if o and len(o) > 3:
                    parts += [w for w in o[3] if w not in parts]
                v = o[1] if o else v
            elif f.get("type") == "check":
                v = f["label"].split(" (")[0]
            parts.append(str(v))
    if kind == "roti":
        parts += ["anvelope", "cauciucuri", "Reifen", "Räder"]
    elif kind == "filament":
        parts += ["filament", "3D"]
    elif kind == "medicament":   # 1.5.4: „am pastile pentru…”, „ceva pentru…”; 1.5.6: an ointment is no pill
        form = x.get("form") or ""
        parts += ["medicament", "Medikament", MED_WORDS.get(form, MED_WORDS["pastile"]) if form else "pastile tablete Tabletten"]
    elif kind == "cablu":   # 1.5.7: each end with the other words used for it („ethernet”, „AUX”): above
        parts += ["cablu", "Kabel", "adaptor", "Adapter"]
    elif kind == "aliment":
        parts += ["mâncare", "aliment", "borcan", "Lebensmittel"]
    elif kind == "act":
        parts += ["act", "document", "hârtie", "Dokument", "Unterlagen"]
        if x.get("date"):
            parts.append(str(x["date"])[:4])
    return " ".join(p for p in parts if p)


def keep_until(item):
    """The last day a paper has to be kept (German rules for private persons: the years count from the end of
    the year it is dated), None when it is kept for good or nothing is known."""
    x = item.get("extra") or {}
    k = str(x.get("keep") or "")
    if not k.isdigit():
        return None
    d = _date(x.get("date"))
    year = int(d[:4]) if d else dt.date.fromtimestamp(item.get("created") or 0).year
    return dt.date(year + int(k), 12, 31)


def clean_car(extra):
    """A car's own data: plate, TÜV month, oil change, km readings, other deadlines, periodic work
    (gearbox oil, filters...), the km at the last tire swap, the log of what was done (each entry may point
    to the paper with its invoice), the year it was made, when and from whom it was bought, the owners
    before, the price and km then, and the folder its papers usually go in."""
    out = {}
    if not isinstance(extra, dict):
        return out

    def num(v):
        try:
            return int(float(str(v).replace(".", "").replace(",", ".") if isinstance(v, str) else v))
        except (TypeError, ValueError):
            return None

    if str(extra.get("plate") or "").strip():
        out["plate"] = str(extra["plate"]).strip().upper()[:20]
    m = re.match(r"^(\d{4})-(\d{1,2})", str(extra.get("tuv") or ""))
    if m and 1 <= int(m.group(2)) <= 12:
        out["tuv"] = f"{m.group(1)}-{int(m.group(2)):02d}"
    for k in ("oil_date", "km_date"):
        v = _date(extra.get(k))
        if v and len(str(extra.get(k))) >= 10:
            out[k] = v
    for k in ("oil_km", "oil_every_km", "oil_every_months", "km"):
        v = num(extra.get(k))
        if v is not None and v >= 0:
            out[k] = v
    log = []
    for p in extra.get("km_log") or []:
        if isinstance(p, (list, tuple)) and len(p) == 2 and _date(p[0]) and num(p[1]) is not None:
            log.append([_date(p[0]), num(p[1])])
    if log:
        out["km_log"] = sorted(log)[-24:]
    dls = []
    for d in extra.get("deadlines") or []:
        if isinstance(d, dict) and str(d.get("name") or "").strip() and _date(d.get("due")):
            dls.append({"name": str(d["name"]).strip()[:40], "due": _date(d["due"])})
    if dls:
        out["deadlines"] = dls[:12]
    v = num(extra.get("swap_km"))
    if v is not None and v >= 0:
        out["swap_km"] = v
    this_year = dt.date.today().year
    v = num(extra.get("year"))
    if v and 1900 <= v <= this_year + 1:
        out["year"] = v
    m = re.match(r"^(\d{4})(?:-(\d{1,2}))?$", str(extra.get("bought") or "").strip())
    if m and 1900 <= int(m.group(1)) <= this_year + 1 and (not m.group(2) or 1 <= int(m.group(2)) <= 12):
        out["bought"] = m.group(1) + (f"-{int(m.group(2)):02d}" if m.group(2) else "")
    v = num(extra.get("owners"))
    if v is not None and 0 <= v <= 50:
        out["owners"] = v
    for k in ("bought_km", "folder"):
        v = num(extra.get(k))
        if v is not None and v > 0:
            out[k] = v
    if str(extra.get("bought_from") or "").strip():
        out["bought_from"] = " ".join(str(extra["bought_from"]).split())[:80]
    try:
        p = float(str(extra.get("price")).replace(",", ".")) if extra.get("price") not in (None, "") else None
    except ValueError:
        p = None
    if p is not None and p >= 0:
        out["price"] = round(p, 2)
    # periodic work besides the engine oil: gearbox oil, filters, brake fluid... each by km and/or months
    svcs = []
    for d in extra.get("services") or []:
        if not isinstance(d, dict) or not str(d.get("name") or "").strip():
            continue
        s = {"name": str(d["name"]).strip()[:40]}
        for k in ("every_km", "every_months", "last_km"):
            n = num(d.get(k))
            if n is not None and n > 0:
                s[k] = n
        if _date(d.get("last_date")) and len(str(d.get("last_date"))) >= 10:
            s["last_date"] = _date(d["last_date"])
        if str(d.get("note") or "").strip():
            s["note"] = str(d["note"]).strip()[:120]
        svcs.append(s)
    if svcs:
        out["services"] = svcs[:20]
    # what was done and when (the car's service book)
    log = []
    for d in extra.get("log") or []:
        if not isinstance(d, dict) or not str(d.get("what") or "").strip() or not _date(d.get("date")):
            continue
        e = {"date": _date(d["date"]), "what": str(d["what"]).strip()[:80]}
        n = num(d.get("km"))
        if n is not None and n > 0:
            e["km"] = n
        try:
            c = float(str(d.get("cost")).replace(",", ".")) if d.get("cost") not in (None, "") else None
        except ValueError:
            c = None
        if c is not None and c >= 0:
            e["cost"] = round(c, 2)
        if str(d.get("note") or "").strip():
            e["note"] = str(d["note"]).strip()[:200]
        if str(d.get("doc") or "").strip():   # the paper with the invoice
            e["doc"] = int(d["doc"]) if str(d["doc"]).isdigit() else str(d["doc"]).strip()[:40]
        log.append(e)
    if log:
        out["log"] = sorted(log, key=lambda e: e["date"])[-200:]
    t = clean_tech(extra.get("tech"))
    if t:
        out["tech"] = t
    return out


TIRE = re.compile(r"(\d{3})\s*/\s*(\d{2})\s*Z?R\s*F?\s*(\d{2}(?:[.,]5)?)", re.I)


def tire_size(v):
    """205/55 R16 91V → 205/55 R16 (what has to match between a set of wheels and the car's papers)."""
    m = TIRE.search(str(v or ""))
    return f"{m.group(1)}/{m.group(2)} R{m.group(3).replace(',', '.')}" if m else ""


def clean_tech(t):
    """1.5.1: the technical data of a car, read from its registration paper (talon) and approved by the user.
    Only the car's own data: never the owner (name, address)."""
    if not isinstance(t, dict):
        return {}
    out = {}
    vin = re.sub(r"[^A-Z0-9]", "", str(t.get("vin") or "").upper())
    if len(vin) == 17 and not re.search(r"[IOQ]", vin):
        out["vin"] = vin
    hsn = re.sub(r"\D", "", str(t.get("hsn") or ""))
    if len(hsn) == 4:
        out["hsn"] = hsn
    tsn = re.sub(r"[^A-Z0-9]", "", str(t.get("tsn") or "").upper())[:3]
    if len(tsn) == 3:
        out["tsn"] = tsn
    d = _date(t.get("first_reg"))
    if d and len(str(t.get("first_reg"))) >= 10:
        out["first_reg"] = d
    for k, n in (("make", 40), ("model", 60), ("fuel", 30), ("color", 30)):
        v = " ".join(str(t.get(k) or "").split())[:n]
        if v:
            out[k] = v
    for k, lo, hi in (("kw", 5, 2000), ("ccm", 50, 10000)):
        try:
            v = int(float(str(t.get(k) or "").replace(",", ".").split()[0]))
        except (ValueError, IndexError):
            continue
        if lo <= v <= hi:
            out[k] = v
    tyres = []
    for v in t.get("tyres") or []:
        sz = tire_size(v)
        if sz and sz not in tyres:
            tyres.append(sz)
    if tyres:
        out["tyres"] = tyres[:4]
    return out
