#!/command/with-contenv bashio
# shellcheck shell=bash
# Starts Inventar. With the "acces_telefon" option it also starts a small
# Tailscale node, so the phone gets its own HTTPS address that works offline.

export DATA_DIR=/data
export MEDIA_DIR=/media
export INVENTAR_PORT=8099

if bashio::config.true 'acces_telefon'; then
    export INVENTAR_TAILSCALE=1
    mkdir -p /data/tailscale /var/run/tailscale
    bashio::log.info "Pornesc Tailscale pentru accesul de pe telefon"
    tailscaled --tun=userspace-networking --statedir=/data/tailscale \
        --socket=/var/run/tailscale/tailscaled.sock --port=0 \
        >/tmp/tailscaled.log 2>&1 &
fi

bashio::log.info "Pornesc Inventar"
cd /opt/inventar || bashio::exit.nok "Lipsește aplicația"
exec python3 -m uvicorn app.main:app --host 0.0.0.0 --port 8099 \
    --no-proxy-headers --log-level warning
