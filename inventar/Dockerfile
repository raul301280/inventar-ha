FROM ghcr.io/home-assistant/base-python:3.13-alpine3.24

# Tailscale gives the phone its own private HTTPS address, so the app can be
# installed on the phone and keep working without signal (see app/phone.py).
# poppler-utils: pdftoppm turns the pages of a PDF that came by mail into pictures, to see and to read (1.5.9)
# font-dejavu: the letters (with ă, ș, ț, ü, ß) of the PDF made from a mail without a file (1.7.0)
RUN apk add --no-cache tailscale tzdata poppler-utils font-dejavu

WORKDIR /opt/inventar
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD [ "/run.sh" ]
