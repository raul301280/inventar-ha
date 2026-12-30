# Inventar

Știi ce e în fiecare cutie, raft, sertar și dulap: acasă, în Keller, la hală și
în garaj.
Faci o poză, AI-ul propune unde să pui obiectul, iar tu poți alege altceva.

## Cum o deschizi

- **Pe PC:** din bara laterală a Home Assistant, „Inventar”.
- **Pe telefon, cu internet:** tot din Home Assistant (aplicația Companion).
- **Pe telefon, și fără semnal (Keller, hală):** în aplicație, pe prima pagină,
  „Pe telefon, și fără semnal”. Pașii se fac o singură dată:
  1. Deschizi linkul de conectare la Tailscale și apeși „Connect”.
     Apare în Tailscale un dispozitiv nou, „inventar”.
  2. Dacă aplicația cere, permiți HTTPS în Tailscale (un clic).
  3. Pe telefon instalezi Tailscale, te loghezi cu același cont și îl pornești;
     apoi scanezi codul QR și alegi în Chrome „Instalează aplicația”.

  Prima deschidere poate dura un minut (Tailscale face atunci certificatul
  HTTPS). Pe PC adresa merge doar dacă și PC-ul are Tailscale; altfel folosești
  aplicația din Home Assistant.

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

AI-ul citește toate pozele unui obiect, până la 6. Când îl adaugi, „+ Poză”
de sub poză mai face una: eticheta, plăcuța cu date (model, putere, număr de
serie) sau spatele. Ce citește clar acolo apare la „Citit din poze”, unde
schimbi sau ștergi; se vede în listă, se caută și îl știe Jarvis. O poză pusă
mai târziu pe pagina obiectului e citită și ea, cu celelalte: AI-ul completează
doar ce lipsește, nu schimbă ce ai scris tu. În „⋯” la obiect, „AI-ul citește
iar pozele” face asta oricând. La „Lucruri pe rând”, „+ Poză” mai face o poză
lucrului de dinainte.

Bucățile la fel din poză (3 baterii) le numără AI-ul: apar la „Buc.”. Dacă pare
că ai deja lucrul, „Adun la el” îi crește numărul, fără un rând nou. Când îl
salvezi unde e deja același lucru, aplicația întreabă: „Adun” (un singur rând)
sau „Rând separat”. Medicamentele, actele, roțile, borcanele și lucrurile cu
altă dată de expirare nu se adună.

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
Setări (la „Cine NU le vede” poate lăsa pe cineva deoparte; atunci nici Jarvis nu
le spune). Din Home Assistant fiecare intră cu contul lui; pe adresa de telefon
aplicația întreabă o dată „Al cui e telefonul acesta?”. Profilurile vin din
Home Assistant: Setări › Persoane, cu „Permite conectarea”.

## Etichete

Fiecare cutie are o etichetă cu cod QR și codul scris mare (de exemplu K-07).
Le tipărești în trei feluri:

- **Imprimantă de etichete NIIMBOT B1 (sau B21), prin Bluetooth:** în Chrome,
  pe telefon sau pe PC, pe o adresă cu https (adresa de telefon prin Tailscale
  sau Home Assistant prin Nabu Casa). Prima dată alegi imprimanta din listă; apoi
  se leagă singură. Merge și fără semnal. Etichete recomandate: 50 × 30 mm.
- **NIIMBOT prin Home Assistant:** instalezi integrarea „Niimbot” din
  Setări › Marketplace (fostul HACS) și adaugi imprimanta; Home Assistant
  tipărește prin Bluetooth-ul lui. Trebuie semnal. Merge și din aplicația Home
  Assistant de pe telefon.
- **Imprimanta de etichete a PC-ului** (Brother, Dymo și altele): se deschide
  fereastra de tipărire cu pagina de mărimea etichetei; tipărești la 100 %.
- **Foaie A4 la imprimanta obișnuită:** alegi formatul foii, poziția primei
  etichete libere și tipărești la 100 %, fără „potrivire în pagină”. Conținutul
  stă la cel puțin 4 mm de marginea foii.

**Câte bucăți:** la tipărire alegi „Bucăți” de la 1 la 5 (la mai multe etichete,
„Bucăți din fiecare”), de exemplu pentru o cutie cu etichetă pe două părți. Pe
foaia A4, etichetele la fel stau una lângă alta; o poți schimba și pe foaie.

„Etichete noi, goale” scoate coduri nefolosite, care continuă de unde ai rămas.
O etichetă nouă scanată prima dată deschide formularul cutiei, cu codul completat.

**Etichetă înăuntru, la sertar sau raft:** pe pagina sertarului, „⋯ Mai mult ›
Cod nou și etichetă, de lipit înăuntru” îi dă următorul cod liber și deschide
tipărirea. Când deschizi sertarul, scanezi eticheta din el, fără s-o cauți pe
cea a dulapului. Pe eticheta unui sertar, a unui raft, a unei uși sau a unei
vitrine scrie sub nume și în ce dulap e (de exemplu „Dulapul din hol · Casă”).

**Numerele de pe etichete** se dau pe rând, după ultimul folosit în locație, și nu
se refolosesc: o etichetă veche nu ajunge niciodată la alt loc. Golurile (de
exemplu o cutie ștearsă) nu contează, pentru că nu trebuie să ții minte numărul:
scanezi eticheta sau cauți după nume.

**Etichetă pentru dosar:** pe pagina dosarului, „Etichetă”. Pe ea scrie ce e în
dosar (secțiunile lui sau felul actelor: facturi, asigurări…) și unde îi e locul
(sertarul și dulapul), ca să știi unde îl pui înapoi.

**Cu camera telefonului:** în Setări › „Codul QR de pe etichete”:

- **Camera telefonului** (implicit): codul QR e un link de etichetă Home
  Assistant. Deschizi camera, apeși pe link și aplicația Home Assistant se
  deschide direct la locul de pe etichetă. Prima dată îți cere permisiunea
  „Afișare peste alte aplicații”. Fără aplicația Home Assistant, linkul nu
  deschide Inventarul: folosești „Scanează”.
- **Adresa HA:** linkul duce la adresa ta de Home Assistant (de exemplu Nabu
  Casa) și se deschide în browser, pe orice telefon sau PC cu cont.
- **Doar codul:** ca până acum (INV:C-01), cel mai mic cod QR.

Se schimbă doar etichetele tipărite de acum încolo. Etichetele vechi merg mai
departe cu „Scanează”.

## Codul de bare al unui produs

Cu „Scanează” citești și codul de bare de pe un produs sau de pe cutia lui:
aplicația spune ce produs e (din Open Food Facts, Open Products Facts, Open
Beauty Facts sau UPCitemdb), dacă îl ai deja și unde. Îl adaugi cu o atingere,
cu poza produsului. Codul rămâne la obiect, deci data viitoare îl găsește direct.
„Caută codul … pe internet ↗” îl caută pe Google când nu e în baze; un cod
negăsit e căutat din nou în bazele de produse după o zi.

În aplicația Home Assistant de pe telefon, „Scanează” deschide scanerul de coduri
al aplicației, care merge și acasă, pe adresa http. „Scriu codul” din scaner te
lasă să scrii codul de mână. În Chrome, camera merge doar pe o adresă https
(Nabu Casa sau Tailscale).

## Aspect

În Setări › Aspect alegi „Modern 3D”, „Clasic”, „Neon”, „Matrix” sau „Jarvis”.
La Modern 3D și Clasic alegi și culorile: ca telefonul, luminos sau întunecat;
Neon, Matrix și Jarvis sunt mereu întunecate. „Vedere 3D” arată rafturile și
cutiile pe nivelurile lor (nivelul și poziția le scrii în formularul cutiei):
tragi cu degetul sau cu mouse-ul ca să rotești, căutarea aprinde cutia, o
atingere o deschide. Pe PC listele stau pe două coloane.

**Neon, Matrix și Jarvis.** La „Locuri și cutii”, sus, locurile sunt dosare 3D
pe un inel, plus „Mașini” și „Acte”. Tragi cu degetul ca să le rotești;
„Stânga-dreapta” și „Sus-jos” schimbă felul în care se rotesc, iar ‹ › le mută
pe rând. Atingi un dosar (sau numele lui de dedesubt) și se deschide: locurile
din el ies ca niște carduri cu pozele lor. Atingi un card: vine aproape, îl
învârți cu degetul și îl întorci cu încă o atingere (pe spate: ce e în el).
„Deschide” te duce la pagina lui.

**Dulapul în 3D.** Pe pagina unui dulap cu forma din față, la „Din față”,
dulapul se vede în 3D, cu poza lui pe față (în Modern 3D și Clasic: butonul
„3D”). Tragi ca să-l rotești. Atingi un sertar și iese spre tine; atingi o ușă
și se deschide, cu sertarele și rafturile din spatele ei (atingi unul ca să mergi
la el). Dedesubt apare ce e înăuntru. Cu mărimea în cm (Editează › „Mărime în
cm”: lățime, înălțime, adâncime) dulapul iese la scară; o poți scrie și la
rafturi și cutii.

**Unde sunt butoanele.** Pe pagina unui loc, sus: Editează, Mută, Etichetă, 3D
și „⋯ Mai mult” (lucruri pe rând, poză la loc, poze la rafturi, verifică cu o
poză, filmează, marchează plin, lista de drum, eticheta A4, NFC, Șterge). Sub
ele, „Adaugă aici”: cu poză, vocal, cutie sau loc. Pe pagina unui lucru: Cum
ajungi, Mută, Am scos-o și „⋯ Mai mult” (lista de drum, când l-ai folosit,
Șterge), iar dedesubt „Nu-l mai folosești? Vând / Dau / Arunc”. În „Locuri și
cutii” săgeata din stânga deschide un loc. Un lucru fără poză primește o iconiță
după ce e (vin, baterii, cabluri, scule, haine…).

## Setări

| Setare | Ce face |
| --- | --- |
| AI | `ha` folosește entitatea AI Task din Home Assistant (recomandat). `gemini` folosește API-ul Gemini cu cheia ta. |
| Entitate AI Task | De exemplu `ai_task.google_ai_task`. Când AI-ul e aglomerat, aplicația reîncearcă singură de 3 ori, apoi încearcă celelalte entități AI Task din Home Assistant (de exemplu una de rezervă, cu alt model Gemini, sau Claude prin integrarea „Anthropic”). Un AI care nu poate răspunde deloc (model retras, fără credit) trece imediat la următorul. |
| Lista lui Jarvis | Lista în care caută scriptul „Unde găsesc ceva”. Fiecare obiect e copiat acolo ca „obiect → loc”. Gol = oprit. |
| Acces de pe telefon | Pornește adresa privată pentru telefon, prin Tailscale. |
| Liste de cumpărături | Unde caută „Ai deja”. Gol = listele cu „shopping”, „cumpărături” sau „Einkauf” în nume (de exemplu lista Alexa). |
| Calendare | Ce calendare aduc în față cutiile de sezon. Gol = toate, fără calendarele unui cont personal. |

## Ce apare singur pe prima pagină

- **De făcut:** TÜV, schimbul de ulei, alte termene ale mașinilor, lucruri care
  expiră sau au expirat (nu și actele, vezi „Acte și dosare”), garanții care se
  termină, roțile de schimbat la început de sezon, anvelope vechi sau uzate,
  filament pe terminate, lucruri care se strică la îngheț și stau iarna într-un
  loc rece. Roșu = a trecut termenul, portocaliu = în cel mult 30 de zile.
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

## Ce nu mai folosești și ce merită mutat

Aplicația ține minte când folosești un lucru: când îl scoți și îl pui înapoi,
când deschizi „Cum ajungi” la el sau apeși „L-am folosit” pe pagina lui. Acolo
vezi și când l-ai folosit ultima dată și de câte ori în ultimele 6 luni. La
început nu știe nimic, așa că la lucrurile vechi apeși „Când?” și alegi cam când
(azi, luna asta, anul ăsta, acum 1–2 ani, de peste 2 ani).

- **Ce nu mai folosești** (pe prima pagină): ce n-ai mai folosit de 6 luni, un an
  sau 2 ani. Lucrurile de sezon apar abia după 18 luni. La fiecare alegi: îl vând,
  îl dau, îl arunc sau îl păstrez (cel păstrat nu mai apare un an).
- **Anunț pe Kleinanzeigen:** la „Îl vând”, AI-ul se uită la poze și la ce știe
  aplicația (marcă, stare, ce lipsește, accesorii, bon) și scrie în germană
  titlul (cel mult 65 de caractere, singurul în care caută Kleinanzeigen),
  textul, starea (Zustand) și un preț de pornire, VB sau preț fix. Le schimbi,
  apeși „Copiază titlul”, „Copiază textul” și „Trimite pozele”, apoi „Deschide
  Kleinanzeigen” și le lipești acolo. „Prețuri la anunțuri asemănătoare” caută
  modele la fel. Anunțul nu conține nume, adresă, telefon sau e-mail. După ce l-ai
  pus, apeși „L-am pus pe Kleinanzeigen”, iar când l-ai vândut, „Vândut”.
- **Ce merită mutat** (pe prima pagină): ce folosești des și stă la hală sau în
  Keller vine acasă; ce stă degeaba acasă de peste un an merge în Keller sau la
  hală; cutiile de sezon vin când începe sezonul și pleacă după. „Pe lista de
  drum” îl pune pe lista de drum, „Nu acum” îl ascunde 3 luni. „Cere și AI-ului
  propuneri”: AI-ul se uită la tot inventarul și la cât e folosit fiecare lucru.
  Nimic nu se mută singur.

## Locuri: dulapuri, rafturi, sertare, zone

În „Locuri și cutii” fiecare locație (Casă, Keller, Hală, Garaj) are locurile ei,
unele în altele: cameră › dulap › raft › cutie › cutie mai mică.

- **Adaugă:** butonul de sus din „Locuri și cutii” întreabă ce adaugi: un obiect,
  un borcan, o cutie, o plasă, o husă, un dosar, un raft sau un sertar într-un
  dulap, un dulap, un raft deschis, un loc fără etichetă (un colț, un perete) sau
  o idee pentru mașină. La cutie, plasă și husă scrii ce pui în ea și alegi unde
  stă; codul îl primește singură, iar „Tipărește eticheta” scoate eticheta pe
  loc. La raft și sertar alegi dulapul; eticheta lui (de lipit pe dinăuntru) iese
  la fel. Dulapul și raftul deschis au formularul lor, cu rafturile și sertarele.
- **Obiect fără cutie:** o bicicletă, schiurile, o scară stau direct în locație
  („Direct în Hală”) sau într-o cameră. Atunci aplicația întreabă „Unde exact?”:
  scrii „în stânga” sau „lângă ușă” (sau atingi un loc scris deja acolo). Se face
  un loc fără etichetă, „Hală › În stânga”, și toate lucrurile puse la fel stau
  împreună acolo. La un obiect nou, „Unde exact?” e și sub locul ales; la „Mută”
  întreabă la fel. „Nu contează” îl lasă direct în locație.

- **Dulap sau raft cu niveluri:** la „Loc nou” alegi Dulap (sau Raft) și scrii
  câte rafturi și sertare are; se fac singure, numărate de sus (dulap) sau de jos
  (raft). Apoi, din „⋯ Mai mult”, „Poză la loc” pentru tot dulapul și „Poze la
  rafturi, pe rând”; cu „Arată pe poză unde e fiecare” atingi pe poză raftul sau
  sertarul.
- **Încă un raft:** „+ Raft” (sau „+ Sertar”, „+ Nivel”), lângă „Rafturi și
  sertare” pe pagina dulapului.
  Dacă lipsește unul la mijloc (de ex. ai șters Raftul 3), te întreabă dacă îl
  pui la loc sau adaugi unul nou după ultimul. La „Editează” schimbi al câtelea
  raft e: dacă numărul e luat, le renumerotează pe celelalte sau le schimbă între
  ele. Numele „Raftul 3” se schimbă singur cu numărul; un nume pus de tine rămâne.
- **Dulap cu uși, sertare și vitrină:** pe pagina dulapului, „⋯ Mai mult” ›
  „Forma dulapului” (sau, la „Loc nou”, „Cum arată din față: Uși, sertare,
  vitrină”). Scrii cum arată, coloană cu coloană, de la stânga la dreapta și de
  sus în jos (de ex. „în stânga sus o ușă cu 2 sertare, dedesubt un sertar; în
  dreapta o vitrină”) și apeși „Desenează-l”: îl desenează telefonul, și fără
  semnal. Dacă n-a înțeles tot, „Întreabă AI-ul” trimite textul la AI. Mai poți
  face o poză din față cu „Din poză” (merge la AI) sau îl faci de mână: „+ Ușă”,
  „+ Sertar”, „+ Vitrină”, „Încă o coloană”, „Copiază”. Verifici
  desenul și apeși „Creează ușile și sertarele”: ușile primesc nume ca „Ușa de
  sus din stânga”, iar sertarele din spatele lor „Sertarul 1”, „Sertarul 2”.
  Pe pagina dulapului atingi pe desen o ușă sau un sertar și vezi ce e înăuntru;
  pe pagina unui lucru și la „Cum ajungi” locul lui e colorat pe desen.
  „Etichete pentru uși și sertare” scoate câte o etichetă pentru fiecare, de lipit
  înăuntru. „Schimbă forma” o modifică oricând; ce are lucruri în el nu se șterge.
- **Raft lung, ca în depozite:** la „Loc nou” alegi Raft și scrii câte
  deschideri are (spațiile dintre stâlpi), câte niveluri are fiecare și, dacă
  are, câte sertare. Raftul primește o literă (A, B…), iar la „Deschiderea 1 e
  în” alegi capătul de unde numeri (stânga sau dreapta, de obicei dinspre
  intrare). Se fac singure toate locurile, cu adrese ca în depozite: **A-2-3**
  e raftul A, deschiderea 2, nivelul 3 de jos. Pe pagina raftului îl vezi
  desenat din față; pe pagina unui lucru și la „Cum ajungi” căsuța lui e
  aprinsă. „Copiază” face raftul de vizavi (B), numărat de la același capăt al
  culoarului. „+ Deschidere” adaugă una ca ultima; un raft care are deja
  niveluri se împarte din „⋯ Mai mult” › „Raft lung: împarte în deschideri”.
  „Etichete pentru fiecare nivel” scoate câte o etichetă cu adresa, de lipit pe
  muchia nivelului. Un raft cu o singură deschidere (de exemplu unul cumpărat,
  cu sertare) are adrese scurte: A-3 pentru nivelul 3, A-S1 pentru primul
  sertar. Cauți „A-2-3” sau spui „a doi trei”. Sfat: litera mare pe capătul
  raftului, numărul deschiderii sus, numerele nivelurilor pe stâlp.
- **Zonă:** pentru ce nu încape în cutii (cort, mese, scaune), la hală sau în
  garaj. **Plasă/sac** pentru textile, **Husă/geantă** pentru undițe sau scule,
  **Dosar** pentru acte. Ce n-are nevoie de etichetă (o bicicletă, schiurile,
  pernele în huse) îl pui direct în zonă, pe raft sau în cameră.
- **Cutii în cutii:** orice loc poate sta în altul: „Cutie, loc” la „Adaugă
  aici” face un loc nou înăuntru (de exemplu o cutie care stă în sertar). Ca să
  schimbi doar numele sau codul sertarului, folosește „Editează” pe pagina lui. „Mută mai multe” (în „⋯ Mai mult”) mută dintr-o dată lucrurile și
  cutiile bifate.
- **Mutat:** „Mută” pe pagina unui dulap, a unei cutii sau a unui dosar: alegi
  unde, apoi îi poți da alt nume și scrii unde exact stă acolo. Tot ce e în el
  merge cu el; codul de pe etichetă rămâne. Dacă îl duci abia mai târziu, pune-l
  „Pe lista de drum”.
- **Șters:** „⋯ Mai mult” › „Șterge” întreabă ce faci cu ce e înăuntru: urcă un
  nivel sau se șterge tot.
- **Cum ajungi:** pe pagina unui lucru, drumul pas cu pas, cu pozele și semnul
  pe raft. Vocal: „bateriile sunt în dulapul din living, în raftul al 3-lea”.

## Grămadă și „Unde îi e locul?”

- **Grămadă:** o poză la mai multe lucruri deodată. Întâi alegi: rămân pe loc,
  le împarte AI-ul pe cutii sau alegi tu locul. Ce e deja în inventar se mută,
  nu apare de două ori. Dacă AI-ul propune o cutie nouă, „Fără cutie: direct în
  …” pune lucrurile direct în sertarul sau pe raftul unde ar fi stat cutia.
  Fiecare lucru primește partea lui din poză (o vezi mică, pe rândul lui); ce
  scrii tu în plus primește toată poza.
- **Mai multe lucruri într-un loc:** pe pagina locului, „Cu poză”: dacă AI-ul
  vede în poză mai multe lucruri diferite, te întreabă dacă le adaugă separat
  acolo („E un singur lucru” păstrează unul). Sau direct: „⋯ › Mai multe lucruri
  dintr-o poză”. La medicamente, acte și roți nu întreabă.
- **Cutie nouă propusă de AI:** e o cutie adevărată, cu eticheta ei. Lângă ea
  vezi și „Direct aici, fără cutie nouă”; cutia se face doar dacă o alegi.
- **Unde îi e locul?:** o poză sau un film scurt la un lucru. Dacă îl ai deja,
  vezi unde stă; dacă nu, AI-ul spune unde i-ar fi locul și îl adaugi acolo.
- **Filmează (în „⋯” la un loc):** butonul roșu pornește filmarea; mergi încet
  de-a lungul raftului, cu etichetele cutiilor la vedere, și apeși iar ca să
  oprești (după 12 secunde se oprește singură). AI-ul citește cutiile din film.
  Pe un calculator fără cameră alegi un film sau poze făcute înainte: filmul e
  citit în pagină, câte un cadru pe secundă, și nu se păstrează.

## Acte și dosare

Dulapul cu acte: dulap › raft sau sertar › dosar (biblioraft). Un dosar nou:
**„Dosar nou”** la „Acte și dosare” (sau „+ Dosar nou” lângă „Dosare”, ori pe
pagina sertarului în care stau dosarele). Îi scrii numele (ce acte ții în el),
alegi unde stă (un sertar, un raft, o cutie, sau direct în locație dacă nu știi
încă) și apeși „Tipărește eticheta”: pe ea scrie numele, ce e în dosar și unde îi
e locul, cu codul QR. Codul îl primește când tipărești eticheta; o lipești pe
cotor. Un nume pe care îl ai deja întreabă dacă e continuarea lui („Facturi 2”).

Pe pagina dosarului apeși **„Răsfoiește”**: camera rămâne deschisă deasupra dosarului.
Ține telefonul deasupra foii (la un biblioraft deschis, deasupra paginii din
dreapta), cu toată foaia în cadru. Când foaia stă nemișcată, aplicația face
singură poza, cu un bip, iar tu întorci foaia. O poză neclară o face din nou
singură; o pată de lumină o spune, iar „Refă ultima” o face din nou. „Poză
singură” se poate opri: atunci faci poza cu butonul. Merge și fără semnal:
paginile pleacă la Home Assistant când revine.

AI-ul citește paginile câte 6: unde începe un act și unde continuă (pagina 2 a
unei facturi, condițiile de pe verso), de la cine e, data, suma, numărul și cât
se păstrează după regulile din Germania pentru persoane private: 2 ani (facturi
de la meșteri, bonuri, garanții), 3 ani (extrase, chirie, utilități), 4 ani
(taxe, salariu, medicale), 10 ani (credite, renovări mari, pensie), pentru
totdeauna (certificate, diplome, acte de proprietate). Paginile goale și cele
fotografiate de două ori merg la coș. Pe ecranul de verificare: „Desparte” și
„Unește cu cel de sus” când AI-ul a greșit; un act care pare din alt dosar (de
exemplu un extras de bancă între facturi) are „Mută-l” și „Rămâne aici”.

- **Hârtii noi:** la „Acte și dosare”, „Hârtii noi”. Prima dată alegi locul unde
  se adună (un sertar, o cutie). Le fotografiezi pe rând, la fel, iar aplicația
  scrie lângă fiecare în ce dosar merge, după actele care sunt deja acolo. Pui
  foile la locul lor și apeși „Le-am pus unde scrie”. „Alt dosar” schimbă locul
  unei foi; pentru un dosar nou, întreabă unde stă.
- **Dosar plin:** „⋯ Mai mult” › „Marchează plin” propune „Facturi 2” lângă el
  (sau să-l muți într-o cutie de arhivă). Actele noi de acel fel merg apoi în
  „Facturi 2”, iar paginile celor două dosare se trimit una la alta.
- **Dosar mutat:** „Mută” pe pagina dosarului (de exemplu în Keller, într-o
  cutie). Locul de unde a plecat spune 90 de zile „Mutate de aici: … → …”.
- **PDF din mail:** „PDF din mail” la „Acte și dosare” (merge în partea ta
  digitală, în dosarele ei) sau în „⋯ Mai mult” al unui dosar (merge în dosarul
  acela): alegi PDF-urile salvate din mail (sau poze), unul sau mai multe.
  PDF-ul se păstrează („Deschide PDF-ul”), paginile lui devin pozele actului, iar
  AI-ul îl pune singur în dosarul lui. Actul e marcat „doar în aplicație”, fără
  hârtie, și așa îl spune și Jarvis. Un PDF cu parolă se păstrează, dar nu se
  poate citi.
- **Tipărit:** cu imprimanta pusă în Configurare („Imprimantă”, de exemplu
  „HP=192.168.1.50”; mai multe, separate prin virgulă, fiecare cu numele ei), pe
  pagina actului apare „Tipărește”. Alegi câte copii (1–99), „O față” sau „Ambele
  fețe”, apoi imprimanta; fiecare își arată starea (gata, fără hârtie, nu
  răspunde), iar una care nu e gata primește actul doar dacă spui „Trimite”.
  Merge și când nu ești acasă. Cu „Data viitoare trimite direct” pleacă singur,
  la fel, cât timp imprimanta e gata (oprești din Setări). „De pe telefon sau
  calculator” deschide actele ca pagini, pentru meniul de tipărire al telefonului
  sau al calculatorului: orice imprimantă de lângă tine, și la alții acasă, cu
  parola ei. Din aplicația Home Assistant, paginile se deschid în Chrome, pe
  adresa pentru telefon. Dă-i imprimantei o adresă fixă în router, ca s-o
  găsească mereu. Mai multe deodată: „⋯ Mai mult” al dosarului › „Alege mai
  multe acte”, bifezi și apeși „Tipărește” sau „Șterge”.
- **Acte pe rând:** în „⋯ Mai mult”: câte o poză de act (mai multe pagini cu
  „+ Pagină”), ca înainte.

„Acte și dosare” are căutare și filtre. Pozele și PDF-urile actelor rămân pe
Home Assistant-ul tău.

**Căutarea la acte** găsește cuvintele în orice ordine, și pe cele în germană:
„contract curent nou” sau „contract strom nou” găsesc contractul de curent, iar
„chirie” găsește și un „Mietvertrag”. „Nou”, „ultimul”, „recent” pun cele mai noi
întâi. La actele din mail caută și în subiectul mailului și la cine l-a trimis.
Când nimic n-are toate cuvintele, apar cele mai apropiate.

**Tradu în română:** pe pagina unui act scris în altă limbă, „Tradu în română”.
Traducerea apare sub act, doar ca să-l înțelegi; actul rămâne cum e, în original.
Data viitoare se deschide imediat, fără să întrebe din nou AI-ul. Un act lung se
traduce câteva pagini o dată („Tradu și restul”). Un act „Fără AI” nu se trimite.

**Actele rămân, și după ce au expirat.** O vinietă veche, o poliță sau un
contract încheiat pot fi dovadă, așa că aplicația nu-ți propune niciodată să
arunci un act. La un act cu dată scrie doar „valabil până pe …”, fără roșu, fără
„a expirat” și fără notificări. „Se păstrează cel puțin până în …” spune doar
cât cere legea, nu că trebuie aruncat după. Singurul memento: la un act oficial
(buletin, pașaport, permis) cu 30 de zile înainte să se termine, ca să-l faci din
timp pe cel nou. „De reziliat sau prelungit până pe” îți amintește în continuare
de termen.

**Acte puse de mai multe ori.** Când același act e în aplicație de două ori
(același PDF salvat încă o dată, același mail venit din nou), la „Acte și dosare”
apare „Acte puse de mai multe ori”. Aplicația compară ce scrie în ele, pagină cu
pagină, și pozele paginilor scanate, nu numele sau cine le-a trimis: două acte de
la același expeditor, cu alte date înăuntru, rămân amândouă. „Sigur la fel”:
același fișier, același text sau aceleași pagini scanate. „Par la fel”: același
text, dar cu altă poză în el (o semnătură, o ștampilă), sau acte scanate pe care
AI-ul a citit același expeditor, aceeași dată și același număr; la acestea te uiți
tu. „Păstrez acesta” le pune pe celelalte în coș (30 de zile; „Anulează” sau
„Pune înapoi” le aduce la loc), „Nu sunt la fel” nu le mai arată. Un act care
are o copie spune asta și pe pagina lui. Un act nou cu același conținut ca unul pe
care îl ai deja (din mail sau cu „PDF din mail”) nu se mai adaugă a doua oară. O
hârtie din dosar și PDF-ul ei nu se pun niciodată împreună. Nimic nu se șterge
singur.

### Acte din mail, adăugate singure

În **Setări › Acte din mail** pui o dată adresa de mail și parola. Aplicația
încearcă întâi logarea; dacă nu merge, îți spune de ce. Apoi citește singură
căsuța: întâi ce e nou, apoi mailurile vechi, de la cele mai noi spre cele mai
vechi, și pe urmă mailurile noi, la fiecare sfert de oră. Poți pune mai multe
adrese; „De când” limitează mailurile vechi (de exemplu doar din ultimii 5 ani).

- **Ce ia:** doar actele: facturi și bonuri, contracte, asigurări, bancă, taxe,
  salariu, scrisori de la firme sau de la stat, confirmări de comandă cu sumă.
  Sare reclamele, newsletterele, mailurile trimise, schițele, spamul, coșul și
  mailurile de la familie și prieteni (de la adrese Gmail, GMX, WEB.DE… se uită
  doar la cele care au în subiect cuvinte de act, ca „Rechnung” sau „Vertrag”).
- **Unde le pune:** în partea ta digitală (locul tău „doar în aplicație”; dacă
  ai câte o parte pentru fiecare om, cea cu numele tău; dacă nu ai niciuna, o
  face, „Acte din mail”), fiecare în dosarul lui. Când partea
  digitală are deja dosare, alege doar dintre ele: un nume nou merge în dosarul
  care îl cuprinde („Asigurări auto” în Asigurări), apoi unde sunt actele de la
  același expeditor, apoi în „Altele”. Dosare noi face doar cât timp nu are
  niciunul (Facturi, Contracte, Asigurări…), cu numele biblioraftului tău de
  hârtie când se potrivește. Ce a
  citit AI-ul (de la cine, data, suma, numărul, cât se păstrează) e pe act, ca la
  hârtiile răsfoite.
- **Ce păstrează:** PDF-ul așa cum a venit (sau poza bonului), plus o poză a
  primei pagini. Un mail fără atașament devine el însuși actul, ca PDF de o
  pagină A4. Un PDF cu parolă se păstrează, dar nu se poate citi.
- **De verificat:** fiecare act venit singur stă pe lista „De verificat”, la
  „Acte și dosare”. „E bine” îl scoate de pe listă, „Mută” îl duce în alt dosar,
  „Șterge” îl pune în coș (în mail rămâne). Până te uiți, stau unde le-a pus
  aplicația.
- **Căsuța de mail nu se schimbă:** aplicația doar citește: nu șterge, nu mută,
  nu marchează nimic ca citit. Dacă scoți adresa, actele aduse rămân.
- **Deschide mailul:** pe pagina actului, „Deschide mailul” arată mailul din care a
  venit: de la cine, când, textul lui (fără pozele și linkurile din el) și
  fișierele lui, care se deschid. Îl ia din căsuța de mail, și când l-ai mutat în
  alt dosar; dacă l-ai șters, actul rămâne. La Gmail e și „Deschide în Gmail”.
- **Doar ale tale:** le vezi doar tu, și în dosarele pe care le vede familia,
  oriunde le muți și după ce scoți adresa; nici ceilalți, nici Jarvis. Dacă vrei să le vadă și cei care îți văd locurile,
  bifezi „Le văd și cei care îmi văd locurile” în Setări › Acte din mail (Jarvis
  tot nu le spune).
  Parola stă doar în Home Assistant; aplicația n-o mai arată nicăieri.
- **Gmail:** cere o „parolă de aplicație” (myaccount.google.com/apppasswords),
  care se poate face doar cu verificarea în doi pași pornită. **GMX, WEB.DE:**
  întâi pornești accesul IMAP (E-Mail › Einstellungen › POP3/IMAP Abruf).
  **Outlook, Hotmail:** nu primesc parola în aplicații ca asta; trimiți de acolo
  actele mai departe, pe altă adresă, sau le pui cu „PDF din mail”.
- **Cât durează:** mailurile întreabă doar AI-ul de rezervă (al doilea AI Task din
  Home Assistant), când există, de cel mult 30 de ori pe zi, câte cel mult 12
  mailuri o dată; cu un singur AI, de 8 ori pe zi, ca să rămână loc pentru Jarvis
  și poze. Când răspunsul AI-ului nu încape (Google îl taie), aceleași mailuri
  merg din nou, câte jumătate, fără să se piardă vreunul; un mail prea lung chiar
  și singur se mai încearcă de două ori, apoi așteaptă cu „Verifică acum”.
  Când AI-ul spune că și-a atins limita, citirea așteaptă o oră, sau până a doua
  zi dimineață. Prima trecere printr-o căsuță mare poate dura câteva zile. La
  „Acte și dosare” fiecare adresă are rândul ei: cât a citit sau ce nu merge.
- **Spațiu:** când pe discul Home Assistant-ului rămân mai puțin de 1,5 GB
  liberi, nu mai aduce acte noi până se face loc.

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
- **Cabluri, adaptoare:** ce e (cablu, adaptor, prelungitor, hub), mufa de la
  fiecare capăt (USB-A, USB-C, micro-USB, Lightning, HDMI, rețea, jack…),
  lungimea, puterea sau viteza (100 W, USB 3.2, Cat 6) și cu ce merge. Numele
  se face singur din capete și lungime („Cablu USB-A – USB-C, 1 m”) până scrii
  tu altul. Căutarea „usb c la lightning” găsește cablul oricum ar fi scris și
  în orice ordine. Mai multe cabluri la fel sunt un singur obiect cu mai multe
  bucăți. Sfat: o cutie „Cabluri”, cu câte o pungă pentru fiecare fel.
- **Materiale: plăci, lemn, profile:** ce e (placă, scândură, riglă sau grindă,
  profil L, U sau T, țeavă, bară, platbandă, tablă, rolă), materialul (OSB,
  PAL, MDF, placaj, lemn masiv, aluminiu, oțel, inox, cupru, PVC…), mărimea
  (2500×1250×18, 20×20×2, Ø22), lungimea și culoarea sau finisajul. Numele se
  face singur („Placă OSB 2500×1250×18”) până scrii tu altul. Resturile mici
  stau împreună, ca un obiect („Resturi OSB”); doar bucățile mari separat.
- **Șuruburi, feronerie:** ce e (șurub pentru lemn, metric, pentru tablă sau
  rigips, diblu, ancoră, piuliță, șaibă, cui, nit, balama, colțar…), mărimea
  (4×40, M6×30), capul (PZ, PH, Torx, imbus, hexagonal), materialul (zincat,
  inox, alamă) și cât a rămas. La „puțin, de luat” intră singur, o dată, pe
  lista de cumpărături din Home Assistant; după ce cumperi, pui „plin”.
- **Scule, accesorii:** sculă de mână sau electrică, acumulator și încărcător,
  burghiu, bit, disc, pânză, ruletă; acumulatorul (18 V și seria, care merge la
  toate sculele ei) și pentru ce e (lemn, metal, beton, faianță). La burghie și
  discuri, mărimea e diametrul.
- **Alimente, borcane:** gem, zacuscă, brânză, untură, murături. Numele spune ce
  e înăuntru; mai scrii de la cine e, când l-ai pus (se pune singur azi) și când
  expiră, cu „3 luni”, „6 luni”, „1 an” sau „2 ani” la o apăsare. Un borcan cu
  amestec e un singur obiect, cu ce e în el la descriere. Mai multe borcane la
  fel sunt un obiect cu mai multe bucăți.

**Căutare după mărime:** „osb 18” găsește placa de 18 mm, nu și pe cea de 1800;
„m6x30” doar M6×30; merg și „profil 20x20”, „4,5x50”, „ø22”, „teava 22” și
alte cuvinte pentru același lucru: „cornier”, „Spax”, „tx”. Un nume ca „Placă
OSB 18 mm 2500x1250” sau „Șuruburi 4x40 Torx” primește singur tipul și mărimea,
scrisă mereu la fel.

Orice obiect are și **stare** (funcționează, de rezervă, incomplet, de verificat,
de reparat, defect, pentru piese, de vândut, de aruncat), **ce are sau ce
lipsește** (de exemplu „acumulatorul e defect”), **al cui e**, **mărime** și
**expiră pe**. Toate se pot căuta, de exemplu „PETG”, „19V”, „defect” sau „36”.
Într-o cutie sau husă, „Stare la fiecare” le schimbă pe rând; pagina „Stări”
le arată pe toate. La materiale, șuruburi și borcane formularul e mai scurt:
fără stare și fără „Folosit ultima dată”; la materiale, șuruburi și scule nu e
nici „Expiră pe” (apare dacă are deja o dată).

### Întrebările de după poză

După poza unui obiect, AI-ul te întreabă 2–3 lucruri doar despre el, cu
răspunsuri de apăsat sub nume, la „Despre el”: la un mouse dacă merge cu
baterii sau cu cablu, dacă e complet și dacă funcționează; la o șurubelniță ce
vârf are; la un cablu lungimea. Apeși răspunsul (a doua apăsare îl ia înapoi).
„Defect” sau „lipsește sursa” trec la stare și la ce lipsește. Lungimea unui
cablu intră în câmpul ei. Celelalte răspunsuri rămân la obiect, de exemplu
„alimentare: baterii AA”: se văd în listă, se caută și le știe Jarvis. Pe
pagina obiectului, la „Tip, stare, mărime”, le schimbi sau le ștergi. La
medicamente, acte și roți nu întreabă nimic.

## Medicamente

Felul „Medicamente” ține pentru ce e (scris în română), substanța și doza, lotul
și cât e bun după deschidere. Faci o poză la cutie și AI-ul citește numele, data
de expirare („Verwendbar bis”), cât ține după deschidere și scrie pentru ce e.
Nu dă sfaturi de dozare. Codul pătrat de pe cutie (DataMatrix) are data exactă
de expirare și lotul: îl citești cu „Scanează”. „L-am deschis azi” notează ziua,
iar aplicația îți amintește când nu mai e bun. Un medicament expirat nu se
aruncă în chiuvetă sau la WC: întrebi la farmacie unde îl duci.

### Cutiile unui medicament

Dacă ai mai multe cutii din același medicament, fiecare își are rândul ei: câte
pastile mai are, câte are una plină, când expiră și din ce zi e deschisă. Sus
vezi „3 cutii · 47 de pastile” și butonul „Am luat una”: scade o pastilă din
cutia deschisă (sau, dacă nu e niciuna deschisă, din cea care expiră prima) și o
notează deschisă azi. La fiecare cutie ai „−1” și ✎, ca să scrii câte sunt de
fapt sau altă dată. Când o cutie se golește, aplicația te întreabă dacă o scoate.
„Încă o cutie” adaugă una plină, iar „Scanează cutia” citește din codul pătrat
data, lotul și seria. Aceeași cutie nu se pune de două ori, iar dacă numărul de
pe cutie e altul (de exemplu altă mărime de cutie), te întreabă dacă e tot el. Toate au „Anulează” și merg și fără semnal.

La un medicament nou formularul e scurt: numele, pentru ce e și cutiile (câte
pastile are acum, câte are una plină, luna când expiră). Data de expirare se
scrie ca pe cutie, luna și anul: 05/2028 (ajunge să scrii 052028). Se ține ca
ultima zi a lunii. Îl primești și când scanezi
medicamentul și apeși „Da, îl adaug”. „Încă o cutie” o copiază pe
cea de dinainte, așa că schimbi doar ce e altfel. Substanța, lotul și descrierea
stau sub „Mai mult”.

„Ce e în cutie” spune ce se numără: pastile, capsule, plicuri, fiole sau
supozitoare. La un unguent, un sirop sau un spray nu se numără nimic (grame și
mililitri nu sunt bucăți): fiecare cutie are doar data ei, iar „Am luat una”
nu apare. AI-ul alege singur, după cutie („Salbe” e unguent, „Kapseln” sunt
capsule), iar medicamentele de dinainte de 1.5.6 l-au primit după nume. Îl
schimbi oricând din pagina medicamentului.

Dacă ai scris același medicament de două ori, „⋯ Mai mult › Unește cu alt
medicament” le face unul singur, cu toate cutiile. Fiecare cutie își păstrează
data ei de expirare și ziua deschiderii. Rămâne medicamentul de pe pagina pe
care ești; celălalt stă 30 de zile în coș, iar „Anulează” le desparte la loc.

Un medicament adăugat înainte de 1.5.3 are doar un număr de cutii: „Pastilele
din fiecare cutie” (sau „Plicurile…”, „Capsulele…”) îl împarte pe cutii, iar
ziua deschiderii rămâne la prima.
Când muți doar câteva cutii, pleacă cele nedeschise care expiră ultimele, iar
cea deschisă rămâne unde o folosești. Fiecare loc își păstrează cutiile lui.

Când scanezi un medicament apare butonul mare „Prospect și detalii pe internet
↗”: caută prospectul după nume sau, la cutiile din Germania, după numărul PZN,
chiar dacă produsul nu e în nicio bază de date. Codul pătrat de pe aceste cutii
are numărul PZN, data de expirare, lotul și seria; aplicația le citește pe toate.

Pe pagina sertarului cu medicamente (și a dulapului în care e) vezi sus ce a
expirat (în roșu) și ce expiră în următoarele 30 de zile, cu data. Merge la fel
pentru spray-uri, vopsele sau orice are o dată de expirare, în afară de acte.

## Mașini și roți

În „Mașini și roți” adaugi fiecare mașină: numărul, luna TÜV-ului, ultimul schimb
de ulei (data și km), intervalul (implicit 15.000 km sau 12 luni) și alte termene
(asigurare, rovinietă, ITP, revizie). Pe pagina mașinii ai butoane pentru „Km
acum”, „Schimb de ulei făcut”, „TÜV făcut” și „Am schimbat roțile”: setul de pe
mașină merge unde stătea celălalt, iar celălalt trece pe mașină. Cu km notați din
când în când, aplicația estimează când vine schimbul de ulei.

- **Despre mașină:** anul fabricației, când ai cumpărat-o, de la cine, câți
  proprietari au fost înainte, prețul și km de atunci. Aplicația arată vechimea,
  de cât timp o ai și câți km ai făcut cu ea.
- **Poza mașinii:** „Poza mașinii” pe pagina ei (pe PC, o poză din calculator);
  apare sus pe pagină și în listă. „Altă poză” o schimbă.
- **Roți:** un set se adaugă și fără poză („Fără poză: scriu eu datele”):
  dimensiune, jante, dacă trebuie alte piulițe sau șuruburi, antifurt, cuplu,
  presiune, profil, fulgul de zăpadă (3PMSF). La schimb îți amintește ce să
  verifici.
- **Întreținere:** pe lângă uleiul de motor, ulei la cutia de viteze, filtre,
  lichid de frână, distribuție…, fiecare din câți în câți km sau luni.
- **De rezolvat și idei:** probleme (de exemplu „refac iluminatul”) și idei pe
  viitor, cu text, poze, piese și cost.
- **Istoric și facturi:** tot ce s-a făcut, cu costuri. Atingi o lucrare ca să-i
  adaugi factura: o fotografiezi și alegi dosarul, sau alegi un act pus deja.
  La „Acte și facturi” vezi toate actele mașinii și în ce dosar stă fiecare.
- **Actele mașinii:** talonul (față și verso), cartea mașinii și asigurarea, cu
  poze și locul unde le ții. Pozele lor stau doar în Home Assistant: AI-ul nu
  le vede. La asigurare pui firma, până când e valabilă și telefonul de
  asistență, care se poate suna direct de pe pagina mașinii.
- **Seturi de roți:** când adaugi al doilea set, aplicația te întreabă care e
  montat și unde stă celălalt. În lista „Seturi de roți” fiecare set are
  „Modifică” și „Șterge”.
- **Datele din talon:** „Citește datele tehnice din talon” trimite pozele
  talonului o dată la AI (prin Google), doar când apeși. Se iau doar datele
  mașinii, nu numele și adresa, și se pun pe pagină după „Da”. Un set de roți cu
  altă mărime decât cea din talon e semnalat până spui „Sunt permise”.
- **În caz de accident sau pană:** pe pagina mașinii, cu 112, 110, asistența
  asigurării și datele de care ai nevoie la telefon.

## Mementouri pe telefon

Cele urgente vin ca notificare prin aplicația Home Assistant de pe telefon, în
fiecare zi la 9:00 și doar când e ceva nou: cu o lună înainte de termen și în ziua
în care a trecut. Prima dată când deschizi aplicația din Home Assistant, se alege
telefonul tău; în „Mementouri pe telefon” alegi alte telefoane și trimiți un test.
Notificările nu merg niciodată pe boxe.

## Lucruri lăsate de alții („Las un lucru”)

Pentru cine nu vrea să caute locul unui lucru: scanează eticheta „Las un lucru”
cu camera telefonului, face o poză și apasă unul dintre butoanele mari (de
exemplu Bucătărie, Birou, Hol), cu o notă dacă vrea. Atât. Lucrul e salvat chiar
acolo, cu poza; AI-ul îi dă numele și caută locul potrivit pentru el.

Cine a ales locurile primește notificare prin aplicația Home Assistant (nimic pe
boxe): poza, unde e acum, locul propus și nota. Pe notificare: „L-am pus acolo”
(îl mută în locul propus) sau „Aleg alt loc” (deschide lucrul în aplicație). Pe
prima pagină apare „De pus la loc”, cu un buton pentru fiecare loc propus și
„Alt loc”. Până e pus la loc, căutarea și Jarvis îl găsesc unde a fost lăsat
(„lăsat de …, de pus la loc”). Când pleacă de acolo, din orice ecran, sau e
șters, iese de pe listă și notificarea dispare de pe telefon.

**Lucruri care seamănă sau au mai multe bucăți.** AI-ul numără bucățile din poză
și caută ce ai deja de același fel. Locurile propuse sunt, în ordine: unde e
chiar acel lucru, unde ții același fel de lucru (de exemplu bateriile: „C-05,
unde ai deja Baterii AA ×4” și „La fel ai și în: K-02 (×8)”), apoi locurile
propuse de AI. Pui lucrul unde e deja același fel de lucru și aplicația întreabă:

- **Adun**: un singur rând, bucățile se adună (4 + 2 = 6);
- **Erau de acolo**: bucățile fuseseră scoase de acolo, numărul rămâne;
- **Rând separat**: rămân două rânduri.

Dacă pare chiar lucrul tău (de exemplu bormașina care era împrumutată), întreabă
„E același lucru?”: dacă da, rămâne doar rândul lui, la locul lui, și nu mai e
„scos”. Poza lăsată merge în coș (30 de zile). Pe notificare, butonul face ce
scrie pe el: „Pus acolo: ×6 în total”, „Da, pus la loc” sau „L-am pus acolo”.
Medicamentele, actele, roțile, borcanele și lucrurile cu altă dată de expirare
nu se adună niciodată: fiecare rămâne cu data lui.

În Setări › „Lucruri lăsate de alții”:

- **Locurile**: un buton face trei locuri fără etichetă în Casă (Bucătărie,
  Birou, Hol; le poți redenumi), sau alegi tu, cel mult 4. Trebuie să fie locuri
  pe care le vede toată familia.
- **Cine primește**: cine a ales locurile; altcineva apasă „Le primesc eu”.
  Notificarea vine pe telefonul ales la „Mementouri pe telefon”.
- **Eticheta**: „Tipărește eticheta «Las un lucru»” (imprimanta de etichete sau
  foaie A4). O lipești unde se lasă lucrurile.

Cine scanează are nevoie de contul lui în Home Assistant (fără drept de
administrator) și de aplicația Home Assistant pe telefon, conectată cu acel cont.
Prima dată, telefonul cere „Afișare peste alte aplicații”: „Permite”. Codul QR
de pe etichete trebuie să fie pe „Camera telefonului” (Setări).

## Jarvis

Jarvis e asistentul din Home Assistant (Assist) cu un model AI. Aplicația ține
la zi lista „Unde sunt lucrurile” (`todo.unde_sunt_lucrurile`): fiecare obiect
apare acolo ca „obiect → loc”. Scriptul „Unde găsesc ceva” caută în ea, deci
merge „Jarvis, unde e bormașina?”. Tot el reține ce îi spui („reține că
pașapoartele sunt în sertarul de sus”). Aplicația schimbă doar intrările scrise
de ea (cele care au în descriere „inventar:”), nu și pe cele puse de tine de mână.

Cum îl pui, o singură dată:

1. **Lista:** Setări › Dispozitive și servicii › Adaugă integrare › „Local
   To-do”, cu numele „Unde sunt lucrurile”. Dacă entitatea nu iese
   `todo.unde_sunt_lucrurile`, scrii numele ei în setările aplicației, la
   „Lista lui Jarvis”.
2. **Scriptul:** deschizi
   [jarvis/unde_gasesc.yaml](https://github.com/raul301280/inventar-ha/blob/main/jarvis/unde_gasesc.yaml)
   și copiezi tot. În Home Assistant: Setări › Automatizări și scene › Scripturi
   › Script nou › meniul ⋮ › Editează în YAML, lipești și salvezi.
3. **Asistentul:** la Setări › Asistenți vocali, asistentul tău folosește un
   agent de conversație cu AI (de exemplu Google Gemini), cu voie să controleze
   Home Assistant.
4. **Scriptul la vedere:** în fila „Expune” adaugi scriptul „Unde găsesc ceva”,
   ca Jarvis să-l poată folosi.
5. **Proba:** în Assist întrebi „unde e bormașina?”. Răspunde cu locul din
   aplicație.

La ce are o dată de expirare, Jarvis află și dacă mai e bun: după loc scrie
„expiră pe 31.05.2027” sau „a expirat pe 30.11.2026” (la acte: „valabil până
pe …”), iar la medicamentele
ținute pe cutii, câte cutii și câte pastile, capsule sau plicuri ai (la un
unguent sau un sirop, doar cutiile). Textul se schimbă singur după
miezul nopții. Medicamentele se găsesc și după „pentru ce e”, deci merge și
„Jarvis, am ceva pentru dureri de gât?”.

Jarvis știe și câte bucăți ai: când la „Buc.” e mai mult de 1, după loc scrie
„4 bucăți” (la un medicament ținut fără cutii, „2 cutii”), iar când e 0,
„nicio bucată”. La „câte pungi de cafea am?” răspunde cu bucățile, și le adună
când același lucru e în mai multe locuri.

Jarvis înțelege și pluralul: la „câte telecomenzi am?” găsește fiecare
„Telecomandă…”, iar la „unde sunt roțile?” găsește și „Roată…”. Dacă ai pus
scriptul mai demult, îl deschizi în Home Assistant, meniul ⋮ › Editează în
YAML, și lipești peste el fișierul nou de la pasul 2.

## Actualizări

După „Actualizează” în Home Assistant, aplicația se încarcă singură în versiunea
nouă (o pagină deja deschisă trece la ea la următorul ecran). Versiunea se vede
jos pe pagina de setări a aplicației.

## Siguranță

Aplicația răspunde doar prin Home Assistant (cu contul tău) și prin adresa
Tailscale (doar dispozitivele din rețeaua ta Tailscale). Nu deschide niciun
port în rețeaua de acasă.
Pentru „Acte din mail” se conectează ea la serverul tău de mail (IMAP, criptat,
cu certificatul verificat) și doar citește.
