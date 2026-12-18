FROM ghcr.io/home-assistant/base-python:3.13-alpine3.24

# Tailscale gives the phone its own private HTTPS address, so the app can be
# installed on the phone and keep working without signal (see app/phone.py).
RUN apk add --no-cache tailscale tzdata

WORKDIR /opt/inventar
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD [ "/run.sh" ]
