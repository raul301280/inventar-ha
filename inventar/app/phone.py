"""Phone access that also works without signal.

Inside Home Assistant the app is reached through ingress, which needs a live
Home Assistant session, so a phone could not open it offline. For the phone
the app therefore runs its own small Tailscale node ("inventar", userspace
networking, no special rights) and publishes itself with `tailscale serve`.
The phone then has https://inventar.<tailnet>.ts.net: a real HTTPS address,
private to the tailnet, where the app installs on the home screen and keeps
working at the hall or in the cellar with no connection.

Everything the user has to do (log the node in, allow HTTPS once) shows up
as links in the app itself; this module only watches and reports the state.
"""
import asyncio
import json
import os
import re
import shutil

ENABLED = os.environ.get("INVENTAR_TAILSCALE", "0") == "1"
SOCK = os.environ.get("TS_SOCKET", "/var/run/tailscale/tailscaled.sock")
PORT = int(os.environ.get("INVENTAR_PORT", "8099"))
HOSTNAME = os.environ.get("TS_HOSTNAME", "inventar")
LOGIN_RE = re.compile(r"https://login\.tailscale\.com/\S+")

state = {
    "enabled": ENABLED,
    "state": "starting" if ENABLED else "off",  # off | starting | login | https | ready | error
    "login_url": "",   # open once to add this node to the tailnet
    "https_url": "",   # open once to allow HTTPS certificates / Serve on the tailnet
    "url": "",         # the address for the phone
    "error": "",
}


async def _run(args, timeout):
    """Run the tailscale CLI; on timeout, kill it and return what it printed so far."""
    exe = shutil.which("tailscale")
    if not exe:
        raise RuntimeError("tailscale lipsește din imagine")
    p = await asyncio.create_subprocess_exec(
        exe, f"--socket={SOCK}", *args,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    chunks = []

    async def read():
        while True:
            b = await p.stdout.read(1024)
            if not b:
                break
            chunks.append(b)

    try:
        await asyncio.wait_for(read(), timeout)
        await p.wait()
    except asyncio.TimeoutError:
        p.kill()
        await p.wait()
    return p.returncode, b"".join(chunks).decode(errors="replace")


async def _serving() -> bool:
    _, out = await _run(["serve", "status", "--json"], 8)
    return f"127.0.0.1:{PORT}" in out


async def _login(sink: list):
    """`tailscale up` waits until someone opens the login link; keep it running in the background."""
    exe = shutil.which("tailscale")
    p = await asyncio.create_subprocess_exec(
        exe, f"--socket={SOCK}", "up", f"--hostname={HOSTNAME}", "--accept-dns=false",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    sink.append(p)
    async for line in p.stdout:
        m = LOGIN_RE.search(line.decode(errors="replace"))
        if m:
            state["login_url"] = m.group(0)
    await p.wait()


async def loop():
    if not ENABLED:
        return
    login_proc: list = []
    await asyncio.sleep(2)
    while True:
        wait = 20
        try:
            _, out = await _run(["status", "--json"], 8)
            st = json.loads(out[out.find("{"):]) if "{" in out else {}
            backend = st.get("BackendState", "")
            dns = ((st.get("Self") or {}).get("DNSName") or "").rstrip(".")
            if st.get("AuthURL"):
                state["login_url"] = st["AuthURL"]
            state["error"] = ""
            if backend == "Running" and dns:
                state["login_url"] = ""
                state["url"] = f"https://{dns}/"
                if await _serving():
                    state.update(state="ready", https_url="")
                    wait = 300
                else:
                    _, out = await _run(["serve", "--bg", "--https=443", f"http://127.0.0.1:{PORT}"], 15)
                    if await _serving():
                        state.update(state="ready", https_url="")
                    else:
                        m = LOGIN_RE.search(out)
                        state.update(state="https", https_url=m.group(0) if m else "",
                                     error="" if m else out.strip()[-300:])
            elif backend in ("NeedsLogin", "NoState", "Stopped", ""):
                if not login_proc or login_proc[-1].returncode is not None:
                    login_proc.clear()
                    asyncio.create_task(_login(login_proc))
                state["state"] = "login" if state["login_url"] else "starting"
                wait = 5
            elif backend == "NeedsMachineAuth":
                state.update(state="login", error="Aprobă dispozitivul „inventar” în consola Tailscale.")
            else:
                state["state"] = "starting"
                wait = 5
        except Exception as e:  # tailscaled not up yet, CLI missing, ...
            state.update(state="error", error=str(e)[:300])
            wait = 15
        await asyncio.sleep(wait)
