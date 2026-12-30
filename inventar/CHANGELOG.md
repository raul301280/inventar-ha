# Changelog

## 1.7.7

- **Acte puse de mai multe ori:** la „Acte și dosare” apare „Acte puse de mai
  multe ori” când același act e de două ori în aplicație (același PDF salvat încă
  o dată, același mail venit din nou). Actele se compară după ce scrie în ele,
  pagină cu pagină, și după pozele paginilor scanate, nu după nume sau expeditor:
  două acte de la același expeditor, cu alte date înăuntru, rămân amândouă. Le vezi
  unul lângă altul și alegi „Păstrez acesta” (celelalte merg în coș, 30 de zile)
  sau „Nu sunt la fel”. Cele sigure se pot curăța deodată; cele care doar par la
  fel le verifici tu. Pagina actului spune când mai ai o copie.
- **Fără copii noi:** un act din mail sau pus cu „PDF din mail” care are același
  conținut cu unul pe care îl ai deja nu se mai adaugă a doua oară (și când e alt
  fișier, de exemplu descărcat din nou).
- **Ștersul se vede imediat:** ce ștergi iese din listă înainte ca lista să se
  redeseneze, iar mesajul spune ce ai șters. Dacă mai ai un act cu același nume,
  mesajul spune asta: pe acela nu l-a atins. Un act deschis direct (dintr-un link
  sau dintr-o notificare) și șters nu mai închide aplicația: te duce în dosarul lui.

## 1.7.6

- **„Deschide mailul”:** pe un act venit din mail, butonul deschide mailul din care
  a venit, în aplicație: de la cine, când, pe ce adresă, textul lui și fișierele
  lui, care se deschid. Merge la orice adresă (nu doar la Gmail) și pe telefon.
  Mailul se ia din nou din căsuța de mail, doar citit: în căsuță nu se schimbă
  nimic. Dacă l-ai mutat în alt dosar îl găsește acolo; dacă l-ai șters, spune
  asta, iar actul rămâne. La Gmail rămâne și „Deschide în Gmail”. Mailul îl vede
  doar cel căruia i-a venit (sau cei cărora le-a dat voie).
- **Căutarea:** găsește actul și când cuvintele sunt în altă ordine sau în germană:
  „contract curent nou” sau „contract strom nou” găsesc contractul de curent.
  „Nou”, „ultimul”, „recent” nu mai trebuie să scrie pe act: pun cele mai noi
  întâi. La acte caută și în subiectul mailului și la cine l-a trimis, și
  înțelege aceleași cuvinte în română și germană (factură/Rechnung, chirie/Miete,
  asigurare/Versicherung…). Când nimic n-are toate cuvintele, arată cele mai
  apropiate. „Acte și dosare” caută la fel.
- **„Tradu în română”:** pe pagina unui act (PDF sau poze), doar când apeși. Actul
  rămâne cum e, în original; traducerea stă sub el și se deschide imediat data
  viitoare. Un act lung merge câteva pagini o dată („Tradu și restul”), o pagină
  scanată sau fotografiată se citește din poză, iar un act deja în română spune
  asta. Un act „Fără AI” nu se trimite niciodată.

## 1.7.5

- **Actele rămân, și după ce au expirat:** o vinietă, o poliță sau alt act cu dată
  nu mai apare ca „expirat” (în roșu, pe prima pagină, în dosar sau pe telefon), ci
  doar „valabil până pe …”, pentru că un act vechi poate fi dovadă.
- **Nimic de aruncat la acte:** lista „Se pot arunca”, memento-ul „Acte care se pot
  arunca” și „poate fi aruncat” nu mai există. „Se păstrează” scrie acum „cel puțin
  până în …”: cât cere legea, nu când se aruncă.
- **Buletin, pașaport:** la actele oficiale rămâne un memento cu 30 de zile înainte
  să se termine, ca să-l faci din timp pe cel nou. După, nimic.
- **Jarvis** spune la acte „valabil până pe …”.

## 1.7.4

- **Fiecare adresă pe rândul ei:** la „Acte și dosare”, la „Acte din mail” apare
  fiecare adresă de mail cu cât a citit din ea, nu doar cea la care lucrează acum.
- **Răspunsul tăiat al AI-ului:** când AI-ul primea prea multe mailuri deodată,
  Google îi tăia răspunsul și, după trei încercări, mailurile acelea erau sărite.
  Acum aceleași mailuri merg din nou, câte jumătate, fără să piardă vreo încercare,
  iar aplicația ține minte câte încap. Mailurile sărite așa până acum se citesc din
  nou, o singură dată, singure.
- **„Pune adresa”:** butonul arată că încearcă logarea, iar adresa apare imediat
  după ce e pusă, fără refresh; și când răspunsul se pierde pe drum, dar adresa
  s-a salvat.
- **PDF-urile din mail după o repornire:** un lot rămas la „AI-ul citește…” când
  aplicația s-a oprit (o actualizare, o repornire) merge mai departe singur, iar
  „atinge ca să mai încerci” merge și pe el.

## 1.7.3

- **Mailurile aduse singure merg în dosarele tale:** actele din mail ajung în
  partea ta digitală de acum, nu într-un loc nou și nici în „Acte din mail” făcut
  de aplicație înainte. Dacă ai câte o parte pentru fiecare om, merg în cea cu
  numele tău. Aleg doar dintre dosarele ei, ca PDF-urile puse de mână: un nume
  nou merge în dosarul care îl cuprinde, apoi unde sunt actele de la același
  expeditor, apoi în „Altele”. Dosare noi se fac doar cât timp partea ta nu are
  niciunul.
- **Partea fiecăruia:** și un PDF pus de mână vede doar dosarele părții în care
  îl pui, nu și pe ale celorlalți din același loc digital.
- **Tot doar ale tale:** actele aduse din mail le vezi doar tu, și în dosarele pe
  care le vede familia, oriunde le muți (și într-un biblioraft comun), și după ce
  scoți adresa. În coș le vezi tot doar tu. În Setări › Acte din mail poți bifa
  „Le văd și cei care îmi văd locurile”. Jarvis nu le spune.
- **După expeditor:** un PDF nou de la cineva de la care ai deja acte merge lângă
  ele, când AI-ul nu știe dosarul.

## 1.7.2

- **Actele din mail:** dosarele părții digitale se văd la citire și când locurile
  tale nu sunt partajate cu familia. Înainte, AI-ul nu le vedea și făcea dosare
  noi („Software”, „Educatie si Scoala”).

## 1.7.1

- **Actele din mail în dosarele tale:** când partea digitală are deja dosare,
  AI-ul alege doar dintre ele (și unul gol, după nume), nu mai inventează
  dosare noi. Un nume nou pe care tot l-ar da merge în dosarul care îl
  cuprinde: „Asigurări Auto” în Asigurări, „Mașini” sau „Auto” în Mașină,
  „Software” în Facturi, altfel în „Altele”.

## 1.7.0

- **Actele din mail vin singure:** în Setări › Acte din mail pui o dată adresa de
  mail (Gmail, GMX, WEB.DE, T-Online, Yahoo, iCloud sau alt mail cu IMAP).
  Aplicația citește singură căsuța: întâi ce e nou, apoi mailurile vechi, de la
  cele mai noi spre cele mai vechi. Ia doar actele (facturi, bonuri, contracte,
  asigurări, bancă, taxe, scrisori de la firme sau de la stat) și sare reclamele,
  newsletterele, mailurile trimise, spamul și mailurile de la familie și
  prieteni. Mailurile noi le vede la fiecare sfert de oră.
- **Fiecare act la locul lui:** actul merge într-un dosar al părții digitale
  („Acte din mail”), după cine l-a trimis și ce fel de act e. Un dosar care
  lipsește îl face singur; dacă ai un biblioraft de hârtie cu același nume, îi ia
  numele. PDF-ul se păstrează așa cum a venit; un mail fără atașament devine el
  însuși actul, ca PDF. Condițiile generale (AGB) și formularele nu se păstrează.
  Același PDF venit de două ori (sau pus deja de tine) e un singur act.
- **De verificat:** fiecare act venit singur stă pe lista „De verificat”, la
  „Acte și dosare”: „E bine”, „Mută” (în alt dosar) sau „Șterge” (în coș; în mail
  rămâne), sau „Toate sunt bune”. Pe pagina actului scrie de unde a venit; de la
  Gmail, „Deschide mailul în Gmail” îl deschide.
- **Căsuța de mail nu se schimbă:** aplicația doar citește. Nu șterge, nu mută și
  nu marchează nimic ca citit.
- **Doar ale tale:** actele din mailul tău le vezi doar tu, nici ceilalți din
  familie, nici Jarvis. Parola se scrie o dată în aplicație și stă doar în Home
  Assistant; nu se mai arată nicăieri. Gmail cere o „parolă de aplicație” (pașii
  sunt în aplicație); la GMX și WEB.DE trebuie pornit întâi accesul IMAP.
- **AI-ul are loc și pentru restul:** mailurile întreabă doar AI-ul de rezervă,
  când există, și de cel mult 30 de ori pe zi (8, când e unul singur), câte 12
  mailuri o dată. Când AI-ul spune că și-a atins limita, citirea așteaptă o oră,
  sau până a doua zi dimineață. Așa că prima trecere printr-o căsuță mare poate
  dura câteva zile.
- **PDF din mail, pus de tine:** de la „Acte și dosare” merge tot în partea ta
  digitală, în dosarul potrivit.

## 1.6.0

- **Cinci aspecte:** în Setări › Aspect alegi Modern 3D, Clasic, Neon, Matrix sau
  Jarvis. Neon (lumini cyan și roz), Matrix (verde pe negru, cu codul care cade
  încet în spate) și Jarvis (albastru, ca un ecran holografic) sunt mereu
  întunecate și se văd pe toate ecranele. Literele lui Jarvis (Chakra Petch,
  licență SIL OFL 1.1) sunt în aplicație, deci merg și fără internet.
- **Locurile ca dosare 3D:** în Neon, Matrix și Jarvis, „Locuri și cutii” începe
  cu locurile ca dosare pe un inel, plus Mașini și Acte. Le rotești cu degetul,
  stânga-dreapta sau sus-jos. Atingi un dosar: se deschide, iar locurile din el
  ies ca niște carduri cu pozele lor. Un card atins vine aproape; cu degetul îl
  învârți, cu încă o atingere îl întorci, iar pe spate scrie ce e în el.
- **Dulapul în 3D:** dulapul cu forma din față se vede în 3D, cu poza lui pe
  față. Atingi un sertar și iese spre tine; atingi o ușă și se deschide, cu
  sertarele și rafturile din spatele ei. Dedesubt vezi ce e înăuntru. În Modern
  3D și Clasic îl vezi cu butonul „3D” de la „Din față”.
- **Mărime în cm:** la dulapuri, rafturi și cutii poți scrie lățimea, înălțimea
  și adâncimea, dacă vrei. Dulapul 3D iese atunci la scară.

## 1.5.18

- **Întâi întreabă imprimanta:** înainte de tipărire, aplicația verifică dacă
  imprimanta e pornită, are hârtie și nu are hârtia blocată sau ușa deschisă.
  Dacă nu e gata, nu trimite nimic și îți spune de ce (poți trimite totuși).
- **Mai multe imprimante:** în Configurare › Imprimantă le pui cu un nume,
  separate prin virgulă („HP=192.168.1.50, Birou=192.168.1.51”). Când tipărești,
  le vezi pe toate, fiecare cu starea ei; una care nu răspunde nu se poate alege.
  Imprimanta de acasă merge și când nu ești acasă, fiindcă aplicația e acasă.
- **Copii și față-verso:** alegi 1–99 copii (ies în ordine: 1 2 3, 1 2 3) și
  „O față” sau „Ambele fețe”, dacă imprimanta poate.
- **Imprimante fără PDF** (de exemplu HP ENVY): paginile actului pleacă ca poze,
  toate într-o singură lucrare, pe măsură ce sunt gata, cu spatele foii întors
  cum îl vrea imprimanta. Un bon fotografiat iese pe hârtie albă.
- **Tipărire directă:** cu „Data viitoare trimite direct” nu te mai întreabă:
  trimite la aceeași imprimantă, cu aceleași copii și fețe, cât timp e gata. O
  oprești din Setări.
- **De pe telefon sau calculator:** actele se deschid ca pagini, iar meniul de
  tipărire al telefonului (Chrome) sau al calculatorului găsește orice imprimantă
  de lângă tine, și la alții acasă, și îți cere parola ei, dacă are. Aplicația
  Home Assistant nu poate tipări, așa că de acolo paginile se deschid în Chrome,
  pe adresa pentru telefon.
- **Doar actele tale:** se tipăresc numai actele pe care le vede cel care
  tipărește.
- **Partajare fără cineva:** în Setări, „Cine NU le vede”: familia îți vede
  locurile, dar cel ales nu. Cât timp le ascunzi de cineva, nici Jarvis nu le
  spune, pentru că îl poate întreba oricine din casă.

## 1.5.17

- **Tipărește la imprimantă:** pe pagina unui act, „Tipărește la imprimantă” îl
  trimite direct la imprimanta din rețea (HP și altele, prin IPP), fără driver și
  fără să deschizi PDF-ul. Un act fără PDF se tipărește din pozele lui. Imprimanta
  se pune în Configurare, la „Imprimantă” (ipp://IP/ipp/print sau doar IP-ul).
- **Mai multe acte deodată:** în „⋯ Mai mult” al unui dosar, „Alege mai multe
  acte”: le bifezi (sau „Toate”), din dosar și din dosarele din el, apoi
  „Tipărește” sau „Șterge” (la coș, cu „Anulează”).
- **Partea digitală:** un loc poate fi „doar în aplicație” (actele venite pe mail),
  cu dosarele lui, făcute de AI sau de tine. Un PDF din mail merge doar în
  dosarele din partea digitală a aceluiași om, niciodată
  într-un biblioraft de pe raft sau în mailul altcuiva. Când AI-ul crede că un act
  e în alt dosar, întreabă („Mută-l” / „Rămâne aici”).

## 1.5.16

- Lucruri care seamănă, de mai multe bucăți, ținute în mai multe locuri: AI-ul
  numără bucățile din poză (3 baterii → 3) și spune ce ai deja de același fel.
- „Las un lucru”: locul propus e întâi acolo unde ai deja același lucru (de
  exemplu „C-05, unde ai deja Baterii AA ×4”, „La fel ai și în: K-02 (×8)”), apoi
  locurile propuse de AI; câte un buton pentru fiecare loc, plus „Alt loc”, și
  − / + pentru bucăți. Unde e deja același fel de lucru, o întrebare: „Adun”
  (un singur rând, se adună bucățile), „Erau de acolo” (numărul rămâne) sau
  „Rând separat”. Dacă pare chiar lucrul tău (bormașina împrumutată): „E același
  lucru”, rămâne doar rândul lui, nu mai e „scos”. Cu „Anulează”.
- Notificarea spune același lucru, iar butonul face ce scrie pe el: „Pus acolo:
  ×6 în total”, „Da, pus la loc” sau „L-am pus acolo”.
- Nu se adună niciodată: medicamente, acte, roți, borcane și lucruri cu altă
  dată de expirare (fiecare rămâne cu data lui).
- „Adaugă” cu poză: „Buc.” vine din poză; la „Pare că îl ai deja”, „Adun la el”;
  salvat unde e deja același lucru, aceeași întrebare: „Adun” sau „Rând separat”.

## 1.5.15

- „Las un lucru”: cine nu vrea să caute locul unui lucru scanează eticheta „Las
  un lucru” cu camera telefonului, face o poză și apasă unde l-a lăsat (butoane
  mari: de exemplu Bucătărie, Birou, Hol), cu o notă dacă vrea. Lucrul e salvat chiar acolo, iar AI-ul îi dă numele din poză
  și caută locul potrivit pentru el.
- Cine a ales locurile primește pe telefon (doar prin aplicația Home Assistant,
  nimic pe boxe) poza, unde e acum și locul propus, cu butoanele „L-am pus
  acolo” și „Aleg alt loc”. Pe prima pagină: „De pus la loc”, cu „Pus acolo” și
  „Alt loc”; pe pagina lucrului, același lucru. Când lucrul pleacă de acolo (din
  orice ecran) sau e șters, iese de pe listă și notificarea dispare.
- Până e pus la loc, căutarea și Jarvis îl găsesc unde a fost lăsat („lăsat de
  …, de pus la loc”).
- Setări › „Lucruri lăsate de alții”: trei locuri făcute cu un buton (Bucătărie,
  Birou, Hol, în Casă; le poți redenumi) sau alese de tine, cel mult 4, cine primește, eticheta de tipărit (și pe foaie A4).
- În Setări, jos, versiunea adevărată a aplicației.

## 1.5.14

- „Dosar nou” la „Acte și dosare” (și „+ Dosar nou” lângă „Dosare” sau pe pagina
  sertarului cu dosare): scrii numele, alegi unde stă și tipărești eticheta pe
  loc. Pe etichetă: numele, ce e în dosar și unde îi e locul, cu codul QR.
  Un nume pe care îl ai deja întreabă dacă e continuarea lui („Facturi 2”).
- „Adaugă” sus la „Locuri și cutii”: alegi ce adaugi (obiect, borcan, cutie,
  plasă, husă, dosar, raft sau sertar într-un dulap, dulap, raft deschis, loc
  fără etichetă, idee pentru mașină). Cutia: ce pui în ea, unde stă, eticheta.
- Obiect direct în locație (o bicicletă la hală): „Unde exact?” („în stânga”,
  „lângă ușă”) face un loc fără etichetă acolo, „Hală › În stânga”, unde stau
  împreună toate lucrurile puse la fel. Merge la obiect nou și la „Mută”.
- Un dosar făcut din formular („Cutie, loc” › Dosar) arată și el „Tipărește
  eticheta”; „Răsfoiește” fără niciun dosar te duce direct la dosarul nou.

## 1.5.13

- „Filmează” arată acum ca o cameră video: butonul de jos e roșu, iar cât
  filmezi vezi câte cadre a luat (cel mult 12, câte unul pe secundă).
- Pe un calculator fără cameră, „Filmează” nu mai deschide direct pozele: spune
  că aici nu e cameră și te lasă să alegi un film sau poze făcute înainte.
  Filmul e citit în pagină, câte un cadru pe secundă, și nu se păstrează.
- Unde aplicația nu are voie la cameră, telefonul deschide camera lui direct pe
  filmare, nu pe poze. În camera aplicației, „Din fișier” primește și un film.
- La fel la „Unde îi e locul?” (filmat din mai multe părți) și la „Plan de
  cutii”.

## 1.5.12

- Jarvis știe câte bucăți ai: în lista lui, după loc, scrie „4 bucăți” când la
  „Buc.” ai pus mai mult de 1 („2 cutii” la un medicament ținut fără cutii,
  „nicio bucată” la 0). Așa, la „câte pungi de cafea am?” răspunde cu bucățile,
  nu cu numărul de rânduri, și le adună când sunt în mai multe locuri.

## 1.5.11

- Câte etichete să iasă: la tipărire alegi „Bucăți” de la 1 la 5 (la mai multe
  etichete, „Bucăți din fiecare”). Merge la NIIMBOT prin Bluetooth (imprimanta
  repetă eticheta), prin Home Assistant, la imprimanta PC-ului și pe foaia A4
  (fiecare etichetă de câte ori ai ales, una lângă alta). Data viitoare pornește
  iar de la 1.
- Mai multe lucruri într-o poză: când faci „Cu poză” și în poză sunt mai multe
  lucruri diferite, aplicația te întreabă dacă le adaugă pe fiecare separat,
  acolo unde ai ales. Fiecare primește partea lui din poză (decupată), cu numele
  și cuvintele de căutare puse de AI; „E un singur lucru” păstrează unul.
- Pe pagina unui loc, în „⋯”: „Mai multe lucruri dintr-o poză”, direct în locul
  acela, fără altă întrebare.
- „Grămadă” de pe prima pagină dă acum și ea fiecărui lucru poza lui decupată;
  pe fiecare rând vezi poza mică a lucrului, ca să știi la ce s-a gândit AI-ul.
  Fără semnal, ce scrii tu primește toată poza.
- La medicamente, acte și roți, „Cu poză” rămâne ca până acum.

## 1.5.10

- Mai multe poze la un obiect, citite toate de AI. Când adaugi un obiect, sub
  poză e „+ Poză”: eticheta, plăcuța cu date, spatele sau accesoriile (până la 6
  poze). AI-ul se uită la toate odată, iar ce citește clar pe etichetă (model,
  număr de serie, putere, tensiune, capacitate, an) apare la „Citit din poze”,
  unde poți schimba sau șterge. Toate pozele rămân la obiect.
- Ce ai scris tu rămâne: AI-ul completează doar ce e gol, iar numele sau
  descrierea date de el le poate face mai exacte după poza nouă.
- O poză pusă mai târziu pe pagina obiectului e citită și ea: AI-ul se uită iar
  la toate pozele și completează ce lipsește. În „⋯” la obiect: „AI-ul citește
  iar pozele”.
- „Lucruri pe rând”: „+ Poză” mai face o poză lucrului de dinainte; pozele unui
  lucru sunt citite împreună. La „Acte pe rând”, AI-ul citește acum toate
  paginile actului, nu doar prima.
- La medicamente, acte și roți nu se adaugă nimic la „Citit din poze”: au
  câmpurile lor.

## 1.5.9

- „Răsfoiește” pe pagina unui dosar: camera rămâne deschisă deasupra dosarului
  și face singură poza când foaia stă nemișcată, cu un bip; tu doar întorci
  foile. O poză neclară o face din nou singură; o pată de lumină o spune;
  „Refă ultima”, lanterna și „Poză singură” (de oprit) sunt pe ecran. Ecranul
  rămâne aprins. Pozele actelor au acum până la 2400 px, ca să se citească bine
  și scrisul mic.
- AI-ul citește paginile câte 6 și le împarte pe acte: pagina 2 a unei facturi
  sau versoul stau la actul lor; paginile goale și cele fotografiate de două ori
  merg la coș. Pe ecranul de verificare: „Desparte”, „Unește cu cel de sus” și,
  la un act care pare din alt dosar, „Mută-l” sau „Rămâne aici”.
- „Hârtii noi”: locul unde se adună hârtiile (un sertar) se alege o dată; le
  fotografiezi pe rând și aplicația scrie lângă fiecare în ce dosar merge, după
  actele care sunt deja acolo. „Le-am pus unde scrie” le mută pe toate; un dosar
  nou se face o singură dată, unde spui tu.
- Dosar plin: „Facturi 2” lângă el, legat de primul (fiecare pagină spune unde
  continuă); actele noi de felul lui merg în ultimul dosar din serie. Un dosar
  mutat (de exemplu în Keller) lasă la vechiul loc „Mutate de aici”.
- „PDF din mail”: alegi unul sau mai multe PDF-uri (sau poze) salvate din mail;
  PDF-ul se păstrează și se deschide din aplicație, paginile lui devin pozele
  actului, iar AI-ul îl pune singur în dosarul lui. Actul e „doar în aplicație”,
  și Jarvis spune asta. Un PDF cu parolă se păstrează, necitit.
- Paginile care încă se citesc nu apar una câte una în dosar și nici în lista
  lui Jarvis: dosarul arată lotul, cu „Verifică-le”.
- „Acte pe rând” (o poză de act, cu „+ Pagină”) e în „⋯ Mai mult”.

## 1.5.8

- Tipuri noi pentru un stoc ca la magazinul de bricolaj:
  - „Materiale: plăci, lemn, profile”: ce e (placă, scândură, riglă, profil L,
    U sau T, țeavă, bară, platbandă, tablă, rolă), materialul (OSB, PAL, MDF,
    placaj, lemn masiv, aluminiu, oțel, inox, cupru, PVC…), mărimea, lungimea și
    culoarea. Numele se face singur („Placă OSB 2500×1250×18”) până scrii tu
    altul.
  - „Șuruburi, feronerie”: ce e (șurub pentru lemn, metric, pentru tablă sau
    rigips, diblu, ancoră, piuliță, șaibă, balama, colțar…), mărimea (4×40,
    M6×30), capul (PZ, PH, Torx, imbus), materialul (zincat, inox) și cât a
    rămas. „Puțin, de luat” îl pune o dată pe lista de cumpărături; după ce
    cumperi, pui „plin”.
  - „Scule, accesorii”: sculă de mână sau electrică, acumulator, burghiu, bit,
    disc; acumulatorul (18 V și seria) și pentru ce e (lemn, metal, beton).
  - „Alimente, borcane”: de la cine e, când l-ai pus (azi, singur) și când
    expiră, cu „3 luni”, „6 luni”, „1 an”, „2 ani” la o apăsare. Ce e înăuntru
    e numele. AI-ul ia un borcan cu amestec drept un singur obiect.
- Mărimea se scrie mereu la fel (2500×1250×18, 20×20×2, M6×30, 4,5×50, Ø22),
  oricum ai scrie-o. Un nume ca „Placă OSB 18 mm 2500x1250”, „Cornier aluminiu
  20x20x2” sau „Șuruburi 4x40 Torx inox” primește singur tipul și mărimea.
- Căutarea după mărime: „osb 18” găsește placa de 18 mm, nu și pe cea de 1800;
  „m6x30” nu găsește M6×60; merg și „profil 20x20”, „4,5x50”, „ø22”, „teava 22”,
  „cornier”, „Spax”, „tx”.
- La plăci, șuruburi și borcane formularul e mai scurt: fără „Stare”, fără
  „Folosit ultima dată”, și nu mai apar în „Ce nu mai folosești”. La plăci,
  șuruburi și scule nu mai e „Expiră pe” (reapare dacă are deja o dată).
  Câmpurile tipului și cele comune stau într-o singură grilă, fără rânduri pe
  jumătate goale.
- Raft lung, ca în depozite: la „Loc nou” › Raft scrii câte deschideri și câte
  niveluri are (și sertare, dacă are). Se fac singure toate locurile, cu adrese
  ca A-2-3 (raftul A, deschiderea 2, nivelul 3 de jos). Raftul e desenat din
  față și căsuța lucrului se aprinde, pe pagina lui și la „Cum ajungi”.
  „Copiază raftul” face partea de vizavi, „Etichete pentru fiecare nivel”
  scoate etichetele cu adresa, „+ Deschidere” mai adaugă una. Căutarea și
  vocea înțeleg adresa („A-2-3”, „a doi trei”), iar Jarvis o spune când îl
  întrebi unde e ceva.
  Un raft cu o singură deschidere are adrese scurte: A-3, iar sertarele A-S1.
- Listele din formular nu se mai taie pe telefon: „de rezervă”, „incomplet”,
  „hexagonal”, „puțin, de luat”.

## 1.5.7

- Tip nou „Cabluri, adaptoare”: ce e (cablu, adaptor, prelungitor, hub),
  capătul 1 și capătul 2 dintr-o listă de mufe (USB-A, USB-C, micro-USB,
  Lightning, HDMI, DisplayPort, rețea, jack 3,5 mm, 230 V…), lungimea, puterea
  sau viteza și cu ce merge. AI-ul citește capetele din poză. Numele se face
  singur („Cablu USB-A – USB-C, 1 m”) cât timp nu scrii tu altul.
- Căutarea găsește cablurile după capete, în orice ordine și oricum sunt
  scrise: „usb c la lightning”, „Type-C”, „cablu de rețea”, „ethernet”.
  „usb-c usb-c” arată doar ce are USB-C la ambele capete. USB-A nu se mai
  confundă cu USB-C.
- Un lucru nou al cărui nume începe cu „Cablu”, „Adaptor”, „Prelungitor” sau
  „Hub” primește singur tipul și capetele din nume.
- După poză, AI-ul pune 2–3 întrebări doar despre acel obiect (la un mouse:
  baterii sau cablu, e complet, funcționează; la o șurubelniță: ce vârf are),
  cu răspunsuri de apăsat. „Defect” și „lipsește …” trec la stare. Celelalte
  răspunsuri rămân la obiect: se văd în listă, se caută și le știe Jarvis. Pe
  pagina obiectului se pot schimba sau șterge. La medicamente, acte și roți nu
  întreabă nimic.

## 1.5.6

- Două telefoane care fac în același timp o cutie (unul fără semnal), sau o
  cutie personală a altui profil, nu mai pot primi același cod. Serverul dă
  următorul număr liber și spune „tipărește din nou eticheta”, cu buton, în loc
  să rămână telefonul blocat cu „UNIQUE constraint failed”. Numerele nu se mai
  dau a doua oară, nici după golirea coșului, iar etichetele goale tipărite
  dinainte își păstrează numerele. O locație nouă cu o literă deja luată
  primește alte litere (de exemplu CA).
- Medicamente: „Ce e în cutie” (pastile, capsule, plicuri, fiole, supozitoare,
  unguent, sirop, spray). Un unguent sau un sirop nu mai apare cu „25 de
  pastile”: cutiile au doar data lor. AI-ul numără doar bucăți, nu grame sau
  mililitri. Cele de dinainte primesc felul după nume, o singură dată.
- „Unește cu alt medicament” (⋯ Mai mult): același medicament scris de două ori
  devine unul, cu toate cutiile, fiecare cu data ei de expirare. „Anulează” le
  desparte la loc.
- Scriptul lui Jarvis „Unde găsesc ceva” e în repository (jarvis/unde_gasesc.yaml),
  cu pașii de pus în DOCS.md.
- Nota din lista lui Jarvis se taie după un cuvânt întreg, cu „…”.

## 1.5.5

- Medicamente: data de expirare se scrie ca pe cutie, luna și anul
  („Verw. bis 05/2028”), într-un câmp scurt cu tastatura de cifre: scrii 052028
  și apare 05/2028. Se ține ca ultima zi a lunii. Calendarul cu zile pornea de la
  ziua de azi, așa că rămânea ușor ziua și luna de azi. O zi exactă citită din
  codul pătrat rămâne cât timp luna e aceeași. Ce nu se înțelege (de exemplu luna
  13) se colorează și nu strică data de dinainte.
- „Cutie, loc” din pagina unui sertar, a unui raft sau a unui dulap spune clar
  că face un loc nou înăuntru, cu buton spre „Editează”, pentru cine vrea doar
  să schimbe numele sau codul sertarului.
- Când AI-ul propune o cutie nouă într-un sertar sau pe un raft, apare și
  „Direct aici, fără cutie nouă”. Cutia nouă se face abia la salvare, după ce o
  alegi, cu eticheta ei. La „Grămadă”: „Fără cutie: direct în …”, iar numele
  grupului și drumul până la el stau pe rânduri separate, fără să se suprapună.
- Eticheta unui sertar, a unui raft, a unei uși sau a unei vitrine scrie sub
  nume și în ce dulap e („Dulapul din hol · Casă”), nu doar „Casă”. O cutie scrie
  tot doar locația, pentru că se mută.

## 1.5.4

- Jarvis află dacă un lucru mai e bun: în lista lui scrie după loc „expiră pe
  31.05.2027” sau „a expirat pe 30.11.2026”, iar la medicamentele ținute pe
  cutii, câte cutii și pastile sunt. Textul se schimbă singur după miezul nopții.
- Jarvis găsește medicamentele și după „pastile”, „tablete” sau „medicament”,
  pe lângă ce scrie la „pentru ce e”.
- Lista cutiilor nu mai ajunge ca text printre cuvintele de căutare.

## 1.5.3

- Medicamente pe cutii: fiecare cutie are câte pastile mai are, câte are una
  plină, când expiră și din ce zi e deschisă. Sus scrie „3 cutii · 47 de
  pastile”, cu butonul „Am luat una”: scade o pastilă din cutia deschisă (sau din
  cea care expiră prima) și o notează deschisă azi.
- La fiecare cutie: „−1” și ✎ (câte sunt de fapt, altă dată, deschisă pe). O
  cutie golită: „O scot?”. „Încă o cutie” și „Scanează cutia” (din codul pătrat:
  data, lotul și seria; aceeași cutie nu se pune de două ori; dacă numărul de pe
  cutie e altul, de exemplu altă mărime de cutie, te întreabă dacă e tot el).
  Toate cu „Anulează”, și fără semnal.
- Medicament nou: formular scurt, cu numele, pentru ce e și cutiile. „Încă o
  cutie” o copiază pe cea de dinainte. Substanța, lotul, descrierea și tipul stau
  sub „Mai mult”. Un medicament scanat și găsit („Da, îl adaug”) deschide și el
  formularul scurt.
- Un medicament de dinainte se împarte pe cutii cu „Pastilele din fiecare cutie”.
- „Mută” › „Doar câteva” la un medicament: pleacă cele nedeschise care expiră
  ultimele, cea deschisă rămâne. Fiecare loc își păstrează cutiile lui și ziua
  în care a deschis una.
- Formularul unui medicament pe cutii nu mai are „Deschis pe” și „Expiră pe”: le
  spune fiecare cutie.
- Un mesaj nou nu se mai așază peste cel de dinainte.

## 1.5.2

- „Forma dulapului”: un dulap desenat din față, pe coloane, cu uși (și sertarele
  sau rafturile din spatele lor), sertare și vitrine. Scrii cum arată și apeși
  „Desenează-l”: îl desenează telefonul, și fără semnal, fără AI. Mai poți face o
  poză din față („Din poză”) sau îl faci de mână, din câteva atingeri. La AI
  ajung doar poza sau, dacă apeși „Întreabă AI-ul”, textul. „Creează ușile și
  sertarele” le face pe toate deodată, cu nume ca „Ușa de sus din stânga”.
- Felurile noi de loc „Ușă” și „Vitrină”.
- Pe pagina dulapului atingi pe desen o ușă, un sertar sau vitrina și vezi ce e
  înăuntru. Pe pagina unui lucru și la „Cum ajungi”, ușa sau sertarul lui e
  colorat pe desen.
- „Etichete pentru uși și sertare”: câte o etichetă pentru fiecare, de lipit
  înăuntru, toate deodată, și pentru sertarele din spatele ușilor.
- „Schimbă forma” o modifică oricând; ce are lucruri în el nu se șterge.
- Medicament scanat: buton mare „Prospect și detalii pe internet ↗”, care caută
  după nume sau după numărul PZN, chiar dacă produsul nu e în nicio bază de date.
  Codul pătrat de pe cutiile din Germania (PZN) e recunoscut, cu data de
  expirare, lotul și seria.
- „Caută codul … pe internet ↗” apare și la produsele găsite, iar un cod
  negăsit e căutat din nou după o zi.
- Medicamente: câmpul „Pastile într-o cutie plină”.
- Mesajele cu buton (de exemplu „Anulează”) se citesc din nou bine în aspectul 3D.

## 1.5.1

- Pagina mașinii are lista „Seturi de roți”: unde e fiecare set (pe mașină sau
  depozitat) și butoanele „Modifică” și „Șterge” (în coș, cu „Anulează”).
- „Citește datele tehnice din talon”: AI-ul citește, doar când îl rogi, VIN-ul,
  prima înmatriculare, HSN/TSN, puterea, cilindreea și mărimile anvelopelor.
  Nu copiază numele și adresa proprietarului. Datele se pun pe pagina mașinii
  doar după „Da”.
- Un set de roți a cărui mărime nu e în talon e semnalat până spui „Sunt
  permise”.
- „În caz de accident sau pană”: 112, 110, telefonul de asistență al
  asigurării, polița, numărul, VIN-ul și ce ai de făcut. Merge și fără semnal.
- Cartea mașinii: „La bancă: mașina e finanțată” (cu banca și data ultimei
  rate, ca memento s-o ceri înapoi) sau „Nu știu încă”.
- Etichetă pentru dosar: scrie ce e în el (secțiunile sau felul actelor) și unde
  îi e locul (sertarul, dulapul). „Etichetă” e acum pe pagina oricărui loc; unul
  fără cod primește întâi următorul cod liber.
- Pe pagina unui sertar, raft sau dulap: ce a expirat și ce expiră în următoarele
  30 de zile (medicamente, spray-uri, vopsele), cu data. Atingi un rând și se
  deschide lucrul.
- O poză se deschide mare la atingere: „Mărește” sau dublu-clic pentru detalii,
  ‹ › sau glisare pentru poza următoare (de exemplu verso-ul talonului).

## 1.5.0

- Coș de gunoi: ce ștergi stă 30 de zile acolo și îl poți pune la loc;
  „Anulează” imediat după ștergere, și fără semnal.
- Același lucru în mai multe locuri, cu bucăți, mutat doar o parte sau adunat.
- Împrumuturi: cui ai dat ceva și până când, cu memento.
- Favorite (stea) pentru fiecare profil.
- Stoc minim: când scade sub el, lucrul intră pe lista de cumpărături.
- „Toate obiectele, într-un tabel”, cu sortare.
- Cod de bare găsit: „E acesta?” cu poza, descrierea și linkul produsului; se
  adaugă doar după „Da”, și la un lucru pe care îl ai deja.
- Etichete citite cu camera telefonului: aplicația Home Assistant se deschide
  direct la dulapul, raftul sau cutia de pe etichetă. Setare nouă: ce conține
  codul QR (link de etichetă, adresa HA sau doar codul).
- Etichetă înăuntru la sertar sau raft: „Cod nou și etichetă” dintr-o atingere.
- Medicamente: fel nou, data de expirare și pentru ce e citite de pe cutie,
  codul pătrat DataMatrix, „L-am deschis azi” și memento.
- Actele mașinii: talon față și verso, cartea mașinii și asigurarea, cu poze
  care nu trec prin AI și telefonul de asistență.

## 1.4.1

- Roțile la mașină: când adaugi al doilea set (de exemplu de iarnă și de vară),
  aplicația nu le mai pune pe amândouă pe mașină. Dacă pe mașină e deja un set,
  te întreabă care e montat acum și unde stau celelalte (garaj, Keller, hală).
  Un set nou e propus lângă celelalte roți depozitate.
- „Roți schimbate” merge și la seturile adăugate înainte, care apăreau toate pe
  mașină: alegi o dată care e montat și unde stau celelalte, apoi schimbul merge
  normal.

## 1.4.0

- Aplicația e mai compactă, cu mai puțin scris. Pe pagina unui loc stau sus doar
  Editează, Mută, Etichetă, 3D și „⋯ Mai mult”. Restul (lucruri pe rând, poze,
  verifică, filmează, marchează plin, lista de drum, eticheta A4, Șterge) e în
  „Mai mult”, câte unul pe rând. „Adaugă aici” are trei butoane: cu poză, vocal,
  cutie sau loc.
- „+ Raft” și „+ Sertar” stau lângă „Rafturi și sertare”, și la un dulap încă gol.
- Rândurile din liste sunt mai scurte și nu mai repetă locul în care ești. În
  căutare, locul cel mai precis e primul: „Raftul 3 · Casă › Dulap înalt”.
- „Locuri și cutii” e un arbore: săgeata arată ce e într-un loc, iar aplicația
  ține minte ce ai deschis. „Deschide tot” și „Închide tot”.
- Prima pagină: secțiunile sunt dale, sus. Locurile folosite recent stau pe un
  singur rând.
- Pagina unui lucru: unde e, într-un singur card, apoi Cum ajungi, Mută, Am
  scos-o și „Mai mult”. „Nu-l mai folosești? Vând / Dau / Arunc” merge dintr-o
  atingere. Cuvintele de căutare, setul și codul de bare stau pliate.
- Un lucru fără poză are o iconiță după ce e: sticlă la vin, baterie, cablu,
  sculă, haine, cort, undiță, roată și altele (după nume, fel sau cuvintele de
  căutare). Cu poză, se vede poza.
- Mașina arată doar secțiunile care au ceva. Celelalte sunt butoane mici în
  „Adaugă la mașină”.
- La „Editează”, felul locului e un singur rând, cu „Schimbă felul”. Textele de
  ajutor sunt mai scurte.
- Ce deschizi de mână (de exemplu „Tip, stare…”) nu se mai închide singur când
  aplicația se sincronizează.

## 1.3.3

- Un raft sau un sertar șters se poate pune la loc cu numărul lui. Dacă lipsește
  Raftul 3, „+ Raft” întreabă: „Raftul 3, la locul lui” sau „Raftul 7, unul nou
  sub Raftul 6”. Înainte punea mereu Raftul 7. La fel la sertare și la nivelurile
  unui raft deschis.
- Un raft nou făcut din formular ia tot primul număr liber.
- La „Editează” poți schimba al câtelea raft e. Numele dat de aplicație
  („Raftul 7”) se schimbă odată cu numărul. Dacă numărul e deja luat, aplicația
  întreabă: le renumerotează pe celelalte (3 → 4, 4 → 5…) sau le schimbă între
  ele. Numele puse de tine rămân. Ce e pe rafturi rămâne pe ele.
- Textul lung din ferestrele cu întrebări nu mai iese din buton: butoanele cresc
  după text, iar răspunsurile lungi stau unul sub altul, pe toată lățimea.
- Întrebările scriu corect: „Ștergi locația «Casă»?”, „Ce fac cu ce e în
  dulapul «…»?”, „Unde muți cutia…?”, „Șterge dulapul”.

## 1.3.2

- „Scanează” în aplicația Home Assistant de pe telefon deschide scanerul de
  coduri al aplicației: citește eticheta QR a cutiei și codul de bare al unui
  produs, și acasă, pe adresa http, unde pagina nu primește cameră. Înainte apărea
  doar fereastra în care scrii codul. „Scriu codul” e și în scaner.
- Pe telefon aplicația nu mai întreabă înainte dacă există cameră (unele
  telefoane răspundeau „nu” până la prima folosire): pornește direct camera.
- Când Google AI e aglomerat (eroarea 503, „high demand”) sau Home Assistant
  tocmai repornește, aplicația așteaptă puțin și reîncearcă singură de 3 ori,
  apoi încearcă și celelalte entități AI Task din Home Assistant, dacă ai una de
  rezervă (alt model Gemini sau Claude). Un AI care nu poate răspunde deloc (un
  model pe care Google nu-l mai dă, un cont Claude fără credit) predă imediat
  următorului, fără încercări degeaba.
- Dacă tot nu merge, vezi un mesaj clar în română, fără coduri, care spune dacă
  e vorba de Google sau de Claude și ce e de schimbat, și butonul
  „Încearcă din nou” (la obiect nou, la grămadă și la verificarea unei cutii sau
  a unui raft). Ce ai scris între timp rămâne.
- Integrarea Niimbot se instalează acum din Setări › Marketplace (fostul HACS):
  textele spun așa.
- Cu AI = gemini, modelul implicit e gemini-flash-latest, cu gemini-flash-lite-latest
  ca rezervă (gemini-2.5-flash nu mai e dat conturilor noi).

## 1.3.1

- După o actualizare, aplicația se încarcă singură în versiunea nouă. Înainte,
  browserul de pe PC sau telefon putea rula încă ore întregi versiunea veche
  păstrată în memoria lui. O pagină lăsată deschisă trece la versiunea nouă la
  următorul ecran, niciodată în mijlocul unui formular.
- Pe un PC fără cameră (sau când browserul nu dă voie la cameră), „+ Set de
  roți”, „Adaugă” și celelalte îți dau de ales: o poză din calculator sau „Fără
  poză: scriu eu datele”. Înainte se deschidea direct fereastra de fișiere sau
  nu se întâmpla nimic.
- Poza mașinii: pe pagina mașinii („Poza mașinii”, apoi „Altă poză”) și în
  lista „Mașini și roți”.

## 1.3.0

- „Ce nu mai folosești”: aplicația ține minte când folosești un lucru (când îl
  scoți și îl pui înapoi, când deschizi „Cum ajungi” la el sau apeși „L-am
  folosit”) și îți arată ce n-ai mai folosit de 6 luni, un an sau 2 ani. La
  lucrurile vechi spui tu cam când l-ai folosit („Când?”). Lucrurile de sezon
  apar abia după 18 luni.
- „Nu-l mai folosesc”: îl vând, îl dau, îl arunc sau îl păstrez (cel păstrat nu
  mai apare un an). Liste „De vândut”, „De dat” și „De aruncat”; „Nu-l mai am” îl
  scoate din inventar.
- Anunț pentru Kleinanzeigen: AI-ul se uită la poze și la ce știe aplicația
  despre lucru și scrie titlul (cel mult 65 de caractere) și textul în germană,
  cu starea (Zustand) și un preț de pornire. Le schimbi, le copiezi, trimiți
  pozele și deschizi Kleinanzeigen; „Prețuri la anunțuri asemănătoare” caută
  modele la fel. Fără nume, adresă sau telefon în anunț. „L-am pus pe
  Kleinanzeigen” și „Vândut”.
- „Ce merită mutat” între casă, Keller, hală și garaj: ce folosești des și stă
  departe vine acasă, ce stă degeaba acasă de peste un an pleacă, cutiile de
  sezon vin când începe sezonul și pleacă după. „Pe lista de drum” sau „Nu
  acum”. „Cere și AI-ului propuneri”: AI-ul se uită la tot inventarul și la cât e
  folosit fiecare lucru; propunerile fără sens nu apar.
- Pe pagina fiecărui lucru: când l-ai folosit ultima dată și de câte ori în
  ultimele 6 luni.

## 1.2.0

- Dulapuri cu rafturi și sertare, rafturi cu niveluri: le creezi dintr-o dată
  („are 4 rafturi și 2 sertare”), faci poză la dulap și apoi la fiecare raft, pe
  rând, și arăți pe poză unde e fiecare. Tipuri noi de loc: Sertar, Zonă (pentru
  ce nu încape în cutii, la hală sau în garaj), Plasă/sac, Husă/geantă și Dosar.
- „Cum ajungi”: drumul până la un lucru, pas cu pas, cu poza dulapului și semnul
  pe raftul unde e. Vocal sau scris: „bateriile sunt în dulapul din living, în
  raftul al 3-lea”.
- Cutii în cutii (și în dulapuri, sertare, huse). „Mută mai multe”: bifezi ce
  muți dintr-o cutie în alta.
- Un dulap, o cutie sau un dosar se mută cu tot ce e în el; la mutare îi dai alt
  nume și scrii unde exact stă acolo („în spate, lângă ușa mare”). Un dosar plin
  te întreabă dacă îl pui într-o cutie de arhivă.
- Ștergi un lucru, o cutie, un sertar sau un dulap: ce e în el urcă un nivel sau
  se șterge tot, cum alegi.
- Garajul blocului apare singur ca locație, cu litera G.
- Grămadă: întâi alegi ce faci (rămân pe loc, le împarte AI-ul, alegi tu locul);
  ce era deja în inventar se mută, nu se dublează.
- „Unde îi e locul?”: o poză sau un film la un lucru și aplicația spune dacă îl
  ai deja și unde stă, sau unde i-ar fi locul.
- Acte și dosare: dulap › sertar › dosar › act. „Acte pe rând”: fotografiezi
  fiecare act, iar AI-ul citește de la cine e, data, suma, numărul și cât trebuie
  păstrat (regulile din Germania). Căutare, filtre și lista „Se pot arunca”.
- Stări noi: de rezervă, incomplet, plus ce are sau ce lipsește („acumulatorul e
  defect”, „lipsește sursa”). „Stare la fiecare” într-o cutie și pagina „Stări”.
- Mașini: set de roți scris de mână, fără poză (dimensiune, jante, piulițe sau
  șuruburi, antifurt, cuplu, profil, fulgul 3PMSF), cu sfaturi la montaj.
  Întreținere pe km și luni (ulei la cutia de viteze, filtre, lichid de frână,
  distribuție…), probleme de rezolvat și idei pe viitor cu poze, istoric cu
  costuri. Anul fabricației, când ai cumpărat-o, de la cine, câți proprietari au
  fost; vechimea și de cât timp o ai. Factura de la fiecare lucrare se leagă de
  istoric și se vede în ce dosar stă; toate actele mașinii pe pagina ei.
- Vederea 3D arată și dulapurile cu sertare, dosarele, husele și lucrurile fără
  cutie, cu pozele lor.
- Codul QR pentru telefon e negru pe alb (pe tema întunecată nu se putea citi).

## 1.1.0

- Aspect nou „Modern 3D”, cu comutator spre „Clasic”, și culori luminoase,
  întunecate sau ca telefonul. Rafturile și locurile se văd în 3D: tragi cu
  degetul ca să rotești, căutarea aprinde cutia, o atingere o deschide.
- Pe PC: listele stau pe două coloane, raftul 3D e mai mare; merge cu mouse-ul
  și tastatura (Enter, Esc).
- Etichete direct la o imprimantă de etichete: NIIMBOT prin Bluetooth din Chrome
  (și fără semnal), NIIMBOT prin Home Assistant (integrarea „Niimbot” din HACS)
  sau orice imprimantă de etichete legată la PC. Etichete goale cu coduri noi,
  care continuă de unde ai rămas. Foile A4 rămân, cu codul pe un singur rând.
- Formular pentru locuri și cutii (tip, temă, unde stă, cod, mărime, nivel și
  poziția pe raft, sezon, condiții, al cui e). O etichetă nouă scanată prima
  dată deschide formularul.
- Profiluri pentru fiecare om din casă, plus „Comun”: locurile personale le vede
  doar cel căruia îi aparțin (și familia, dacă alege asta).
- Codul de bare al unui produs: ce produs e, dacă îl ai deja și unde; îl adaugi
  cu o atingere, cu poza produsului.
- Mai multe poze la un obiect, cu poza principală la alegere; „De ținut minte”
  și codul de bare la fiecare obiect; tabel pentru Excel.
- După ce adaugi ceva cu vocea sau cu codul de bare, aplicația întreabă: o poză,
  starea, piesele sau accesoriile (puse în aceeași cutie, în același set) și ce
  trebuie ținut minte.
- Întrebările apar în stilul aplicației, nu în ferestrele browserului; butonul
  Înapoi al telefonului închide foile deschise.
- Vocea în aplicație: „adaugă maus în cutia H-03”, „unde e bormașina?”, cu
  „Anulează”; pe pagina unei cutii spui doar ce pui în ea. În aplicația Home
  Assistant merge cu microfonul de pe tastatură.
- Reparat: poze făcute imediat după adăugare, scrisul care se pierdea când
  răsfoiai pozele, o atingere în 3D după o rotire.

## 1.0.0

- Prima versiune: inventar cu poze, propunere de cutie cu AI, mod grămadă,
  etichete QR pre-tipărite, verificare din poză sau filmare, căutare după poză,
  plan de cutii, offline pe telefon prin Tailscale, listă pentru Jarvis.
- Cutii de sezon în prim-plan (după dată și calendarele din Home Assistant),
  „Ai deja” pentru lista de cumpărături, bonuri și garanții citite de AI, listă
  pentru asigurare, listă de drum între casă, Keller și hală.
- Tipuri de obiecte cu câmpuri proprii (roți, filament 3D, electronice, spray-uri
  și vopsele, sport și pescuit), plus stare, al cui, mărime și data de expirare,
  completate de AI din etichete.
- Mașini: TÜV, schimb de ulei după dată sau km, alte termene, schimbul roților.
- „De făcut” pe prima pagină și mementouri pe telefon prin Home Assistant.
- Sezoane noi: pescuit și patinaj.
