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

## Jarvis

Aplicația ține la zi lista `todo.unde_sunt_lucrurile`. Scriptul existent
„Unde găsesc ceva” caută în ea, deci „Jarvis, unde e bormașina?” merge fără
alte setări. Aplicația schimbă doar intrările scrise de ea (cele care au în
descriere „inventar:”), nu și pe cele puse de tine de mână.

## Siguranță

Aplicația răspunde doar prin Home Assistant (cu contul tău) și prin adresa
Tailscale (doar dispozitivele din rețeaua ta Tailscale). Nu deschide niciun
port în rețeaua de acasă.
