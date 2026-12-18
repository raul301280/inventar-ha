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
iar garanția se pune singură la 2 ani. Din „Locuri și cutii” scoți lista pentru
asigurare, cu valori.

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
