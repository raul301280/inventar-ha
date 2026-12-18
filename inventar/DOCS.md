# Inventar

Știi ce e în fiecare cutie, raft și dulap: acasă, în Keller și la hală.
Faci o poză, AI-ul propune unde să pui obiectul, iar tu poți alege altceva.

## Cum o deschizi

- **Pe PC:** din bara laterală a Home Assistant, „Inventar”.
- **Pe telefon, cu internet:** tot din Home Assistant (aplicația Companion).
- **Pe telefon, și fără semnal (Keller, hală):** în aplicație, pe prima pagină,
  „Pe telefon, și fără semnal”. Pașii se fac o singură dată:
  1. Deschizi linkul de conectare la Tailscale și apeși „Connect”.
     Apare în Tailscale un dispozitiv nou, „inventar”.
  2. Dacă aplicația cere, permiți HTTPS în Tailscale (un clic).
  3. Pe telefon pornești Tailscale, scanezi codul QR și alegi în Chrome
     „Instalează aplicația”.

  De atunci aplicația merge și fără semnal. Ce adaugi offline se trimite singur
  când revine netul. Ca să nu ceară conectarea din nou peste câteva luni, în
  consola Tailscale, la dispozitivul „inventar”, alege „Disable key expiry”.

## Poze

Pozele se fac din aplicație, nu ajung în galeria telefonului. Pe server se
păstrează o poză micșorată și o miniatură, în copia de siguranță a Home
Assistant (folderul aplicației).

Un obiect poate avea mai multe poze (altă parte, eticheta, accesoriile). Pe
pagina obiectului alegi poza principală sau ștergi una. Fără semnal, poza
așteaptă în telefon, micșorată, și pleacă singură când revine netul.

## Vocea

Pe prima pagină apeși microfonul și spui „adaugă maus în cutia H-03” sau „unde
e bormașina?”. Pe pagina unei cutii spui doar ce pui în ea: „ciocan, șurubelniță
și trei clești”. După ce adaugi, aplicația întreabă dacă vrei o poză, în ce stare
e obiectul, ce piese sau accesorii are (se pun în aceeași cutie, în același set)
și ce trebuie ținut minte data viitoare. În aplicația Home Assistant, unde
browserul nu recunoaște vorbirea, folosești microfonul de pe tastatură.

## Profiluri

Fiecare om din casă care are cont în Home Assistant are profilul lui, iar tot ce
e „Comun” vede toată familia. Un loc devine personal din formularul lui, la „Al
cui”: îl vede doar cel căruia îi aparține, și familia dacă el alege asta în
Setări. Din Home Assistant fiecare intră cu contul lui; pe adresa de telefon
aplicația întreabă o dată „Al cui e telefonul acesta?”. Profilurile vin din
Home Assistant: Setări › Persoane, cu „Permite conectarea”.

## Etichete

Fiecare cutie are o etichetă cu cod QR și codul scris mare (de exemplu K-07).
Le tipărești în trei feluri:

- **Imprimantă de etichete NIIMBOT B1 (sau B21), prin Bluetooth:** în Chrome,
  pe telefon sau pe PC, pe o adresă cu https (adresa de telefon prin Tailscale
  sau Home Assistant prin Nabu Casa). Prima dată alegi imprimanta din listă; apoi
  se leagă singură. Merge și fără semnal. Etichete recomandate: 50 × 30 mm.
- **NIIMBOT prin Home Assistant:** instalezi din HACS integrarea „Niimbot” și
  adaugi imprimanta; Home Assistant tipărește prin Bluetooth-ul lui. Trebuie
  semnal. Merge și din aplicația Home Assistant de pe telefon.
- **Imprimanta de etichete a PC-ului** (Brother, Dymo și altele): se deschide
  fereastra de tipărire cu pagina de mărimea etichetei; tipărești la 100 %.
- **Foaie A4 la imprimanta obișnuită:** alegi formatul foii, poziția primei
  etichete libere și tipărești la 100 %, fără „potrivire în pagină”. Conținutul
  stă la cel puțin 4 mm de marginea foii.

„Etichete noi, goale” scoate coduri nefolosite, care continuă de unde ai rămas.
O etichetă nouă scanată prima dată deschide formularul cutiei, cu codul completat.

## Codul de bare al unui produs

Cu „Scanează” citești și codul de bare de pe un produs sau de pe cutia lui:
aplicația spune ce produs e (din Open Food Facts, Open Products Facts, Open
Beauty Facts sau UPCitemdb), dacă îl ai deja și unde. Îl adaugi cu o atingere,
cu poza produsului. Codul rămâne la obiect, deci data viitoare îl găsește direct.

## Aspect

În Setări alegi „Modern 3D” sau „Clasic” și culorile: ca telefonul, luminos sau
întunecat. „Vedere 3D” arată rafturile și cutiile pe nivelurile lor (nivelul și
poziția le scrii în formularul cutiei): tragi cu degetul sau cu mouse-ul ca să
rotești, căutarea aprinde cutia, o atingere o deschide. Pe PC listele stau pe
două coloane.

## Setări

| Setare | Ce face |
| --- | --- |
| AI | `ha` folosește entitatea AI Task din Home Assistant (recomandat). `gemini` folosește API-ul Gemini cu cheia ta. |
| Entitate AI Task | De exemplu `ai_task.google_ai_task`. |
| Lista lui Jarvis | Lista în care caută scriptul „Unde găsesc ceva”. Fiecare obiect e copiat acolo ca „obiect → loc”. Gol = oprit. |
| Acces de pe telefon | Pornește adresa privată pentru telefon, prin Tailscale. |
| Liste de cumpărături | Unde caută „Ai deja”. Gol = listele cu „shopping”, „cumpărături” sau „Einkauf” în nume (de exemplu lista Alexa). |
| Calendare | Ce calendare aduc în față cutiile de sezon. Gol = toate, fără calendarele unui cont personal. |

## Ce apare singur pe prima pagină

- **De făcut:** TÜV, schimbul de ulei, alte termene ale mașinilor, lucruri care
  expiră sau au expirat, garanții care se termină, roțile de schimbat la început
  de sezon, anvelope vechi sau uzate, filament pe terminate, lucruri care se
  strică la îngheț și stau iarna într-un loc rece. Roșu = a trecut termenul,
  portocaliu = în cel mult 30 de zile.
- **De sezon, acum:** cutiile de Crăciun din noiembrie, de Paște cu trei săptămâni
  înainte, de camping când ai concediu în calendar, de petrecere înainte de o zi
  de naștere, de pescuit din aprilie. Apar și lucrurile care nu sunt într-o cutie
  de sezon, de exemplu patinele iarna. După sezon îți amintește ce a rămas acasă.
- **Ai deja:** ce e pe lista de cumpărături, dar există deja în inventar (doar în
  aplicație, nu pe boxe).
- **Listă de drum:** ce trebuie dus sau adus între casă, Keller și hală. O bifezi
  pe loc, și fără semnal.

La fiecare obiect poți fotografia bonul: AI-ul citește magazinul, data și prețul,
iar garanția se pune singură la 2 ani. Din Setări scoți lista pentru asigurare,
cu valori, și „Tabel pentru Excel”, cu tot inventarul.

## Tipuri de obiecte

La fiecare obiect alegi tipul, iar AI-ul îl completează singur din poză, citind
etichetele:

- **Roți, anvelope:** mașina, sezonul, jantele, DOT-ul (săptămâna și anul
  fabricației), profilul. Dimensiunea de pe flanc merge la „Mărime”.
- **Filament 3D:** material, culoare, marcă, greutate, cât a rămas, când l-ai
  deschis și dacă e ținut la uscat.
- **Electronice, PC, încărcătoare:** specificații, cu ce merge, alimentarea
  (de exemplu 19,5 V 3,33 A). Merge și pentru monitoare și controlere de simulator.
- **Spray-uri, vopsele, chimicale:** când l-ai deschis, câte luni e bun după
  deschidere și dacă se strică la îngheț.
- **Sport, pescuit, camping:** pentru ce e (pescuit, patinaj, schi, camping…).

Orice obiect are și **stare** (funcționează, de verificat, de reparat, defect,
pentru piese, de vândut, de aruncat), **al cui e**, **mărime** și **expiră pe**.
Toate se pot căuta, de exemplu „PETG”, „19V”, „defect” sau „36”.

## Mașini și roți

În „Mașini și roți” adaugi fiecare mașină: numărul, luna TÜV-ului, ultimul schimb
de ulei (data și km), intervalul (implicit 15.000 km sau 12 luni) și alte termene
(asigurare, rovinietă, ITP, revizie). Pe pagina mașinii ai butoane pentru „Km
acum”, „Schimb de ulei făcut”, „TÜV făcut” și „Am schimbat roțile”: setul de pe
mașină merge unde stătea celălalt, iar celălalt trece pe mașină. Cu km notați din
când în când, aplicația estimează când vine schimbul de ulei.

## Mementouri pe telefon

Cele urgente vin ca notificare prin aplicația Home Assistant de pe telefon, în
fiecare zi la 9:00 și doar când e ceva nou: cu o lună înainte de termen și în ziua
în care a trecut. Prima dată când deschizi aplicația din Home Assistant, se alege
telefonul tău; în „Mementouri pe telefon” alegi alte telefoane și trimiți un test.
Notificările nu merg niciodată pe boxe.

## Jarvis

Aplicația ține la zi lista `todo.unde_sunt_lucrurile`. Scriptul existent
„Unde găsesc ceva” caută în ea, deci „Jarvis, unde e bormașina?” merge fără
alte setări. Aplicația schimbă doar intrările scrise de ea (cele care au în
descriere „inventar:”), nu și pe cele puse de tine de mână.

## Siguranță

Aplicația răspunde doar prin Home Assistant (cu contul tău) și prin adresa
Tailscale (doar dispozitivele din rețeaua ta Tailscale). Nu deschide niciun
port în rețeaua de acasă.
