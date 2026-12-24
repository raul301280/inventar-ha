'use strict';
/* Labels for a label printer (NIIMBOT B1 and the like, labels 20-50 mm wide).
   The label is drawn here, so it works without signal too, and printed
   - 'bt': straight from Chrome over Bluetooth, on the phone or the PC (no Home Assistant needed);
   - 'ha': through Home Assistant (the "Niimbot" integration from the Marketplace, formerly HACS; the Pi's Bluetooth talks to the printer);
   - 'pc': on any label printer installed on the computer (print dialog, one page = one label);
   - 'a4': on a sheet of A4 labels for the ink printer (the /labels page). */
const InvPrint = (() => {
  const SIZES = {
    '50x30': { w: 50, h: 30, name: '50 × 30 mm' },
    '40x30': { w: 40, h: 30, name: '40 × 30 mm' },
    '50x80': { w: 50, h: 80, name: '50 × 80 mm (mare)' },
  };
  const METHODS = {
    bt: 'NIIMBOT prin Bluetooth, direct',
    ha: 'NIIMBOT prin Home Assistant',
    pc: 'Imprimanta de etichete a PC-ului',
    a4: 'Foaie A4 la imprimanta HP',
  };
  const HEAD_MM = 48;   // a 2-inch NIIMBOT (B1, B21, B3S) prints 48 mm across a 50 mm label
  const FONT = 'system-ui, "Segoe UI", Roboto, Arial, sans-serif';
  const cfg = () => ({ method: '', size: '50x30', density: 3, ...JSON.parse(localStorage.getItem('printer') || '{}') });
  const saveCfg = c => localStorage.setItem('printer', JSON.stringify(c));
  const hasBt = () => !!(navigator.bluetooth && window.isSecureContext);

  const loading = {};
  const script = src => loading[src] ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => { delete loading[src]; rej(new Error('Nu pot încărca ' + src)); };
    document.head.append(s);
  });
  const qrKit = () => self.qrcode ? Promise.resolve() : script('vendor/qrcode.js');
  const niimKit = () => self.niimbluelib ? Promise.resolve() : script('vendor/niimbot.js');

  // ---------- drawing (black and white: thermal printers have no grey) ----------
  function wrap(g, text, maxW) {
    const lines = []; let cur = '';
    for (let w of String(text || '').split(/\s+/).filter(Boolean)) {
      while (g.measureText(w).width > maxW && w.length > 1) {   // one word longer than the line: break it
        let k = w.length - 1; while (k > 1 && g.measureText(w.slice(0, k)).width > maxW) k--;
        if (cur) { lines.push(cur); cur = ''; }
        lines.push(w.slice(0, k)); w = w.slice(k);
      }
      const t = cur ? cur + ' ' + w : w;
      if (g.measureText(t).width <= maxW) cur = t; else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function fit(g, text, maxW, maxH, big, small, weight) {
    for (let fs = big; fs >= small; fs--) {
      g.font = `${weight} ${fs}px ${FONT}`;
      const lh = Math.round(fs * 1.12), lines = wrap(g, text, maxW);
      if (lines.length * lh <= maxH) return { fs, lh, lines };
    }
    g.font = `${weight} ${small}px ${FONT}`;
    const lh = Math.round(small * 1.12), all = wrap(g, text, maxW), n = Math.max(1, Math.floor(maxH / lh));
    const lines = all.slice(0, n);
    if (all.length > n) { let l = lines[n - 1]; while (l.length > 1 && g.measureText(l + '…').width > maxW) l = l.slice(0, -1); lines[n - 1] = l + '…'; }
    return { fs: small, lh, lines };
  }
  /* lab = {code, title, sub}; dpmm = dots per mm (8 at 203 dpi, 11.8 at 300 dpi); headMm = printable width */
  function draw(lab, size, dpmm = 8, headMm = 0) {
    const sz = SIZES[size] || SIZES['50x30'];
    const W = Math.round(Math.min(sz.w, headMm || sz.w) * dpmm), H = Math.round(sz.h * dpmm);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#000'; g.textBaseline = 'alphabetic';
    const m = Math.round(1.5 * dpmm), portrait = H > W * 1.2;
    const qr = self.qrcode(0, 'M'); qr.addData((self.invQrPre ?? 'INV:') + lab.code); qr.make();   // 1.5: a tag link the phone's camera opens
    const n = qr.getModuleCount();
    const area = portrait ? Math.min(W - 2 * m, Math.round(H * 0.52)) : H - 2 * m;
    const k = Math.max(1, Math.floor(area / (n + 2))), qw = k * (n + 2);   // a quiet zone of one module around it
    const qx = portrait ? Math.round((W - qw) / 2) : m - k, qy = portrait ? m : Math.round((H - qw) / 2);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect(qx + (c + 1) * k, qy + (r + 1) * k, k, k);
    let tx, ty, tw, th;
    if (portrait) { tx = m; ty = qy + qw + Math.round(dpmm); tw = W - 2 * m; th = H - ty - m; }
    else { tx = qx + qw + Math.round(dpmm); ty = m; tw = W - tx - m; th = H - 2 * m; }
    const centre = portrait;
    // the code, white on a black tag
    const ph = Math.round(portrait ? Math.min(th * 0.34, 15 * dpmm) : th * 0.4), pad = Math.round(ph * 0.22);
    let fs = Math.round(ph * 0.8); g.font = `800 ${fs}px ${FONT}`;
    while (fs > 8 && g.measureText(lab.code).width > tw - 2 * pad) { fs--; g.font = `800 ${fs}px ${FONT}`; }
    const pw = Math.min(tw, Math.ceil(g.measureText(lab.code).width) + 2 * pad), px = centre ? Math.round(tx + (tw - pw) / 2) : tx;
    g.beginPath(); (g.roundRect ? g.roundRect(px, ty, pw, ph, Math.round(ph * 0.18)) : g.rect(px, ty, pw, ph)); g.fill();
    g.fillStyle = '#fff'; g.textAlign = 'left'; g.fillText(lab.code, px + pad, ty + Math.round(ph / 2 + fs * 0.36)); g.fillStyle = '#000';
    // what is inside, then where the box lives
    const subFs = Math.round(Math.max(9, (portrait ? 3.4 : 3.2) * dpmm));
    // where it lives: one line; a long place (a folder: „Sertarul 1 · Dulap dosare · Casă”) gets a smaller font,
    // then a second line, never a word cut in two
    let subs = [], sf = subFs;
    if (lab.sub) {
      g.font = `600 ${sf}px ${FONT}`;
      while (sf > Math.round(2.6 * dpmm) && g.measureText(lab.sub).width > tw) { sf--; g.font = `600 ${sf}px ${FONT}`; }
      const parts = lab.sub.split(' · ');
      for (const part of parts) {
        const cur = subs.length ? subs[subs.length - 1] + ' · ' + part : part;
        if (subs.length && g.measureText(cur).width <= tw) subs[subs.length - 1] = cur;
        else if (subs.length < 2) subs.push(part); else break;
      }
      subs = subs.map(x => { while (x.length > 1 && g.measureText(x).width > tw) x = x.slice(0, -1); return x; });
    }
    const top = ty + ph + Math.round(0.9 * dpmm), bottom = ty + th - (subs.length ? Math.round(sf * 1.2 * subs.length) : 0);
    if (lab.title) {
      const f = fit(g, lab.title, tw, bottom - top, Math.round((portrait ? 8 : 4.4) * dpmm), Math.round(2.6 * dpmm), 700);
      g.textAlign = centre ? 'center' : 'left';
      f.lines.forEach((l, i) => g.fillText(l, centre ? tx + tw / 2 : tx, top + f.fs * 0.92 + i * f.lh));
    }
    if (subs.length) {
      g.font = `600 ${sf}px ${FONT}`; g.textAlign = centre ? 'center' : 'left';
      subs.forEach((x, k) => g.fillText(x, centre ? tx + tw / 2 : tx, ty + th - Math.round(sf * 0.2) - (subs.length - 1 - k) * Math.round(sf * 1.2)));
    }
    const d = g.getImageData(0, 0, W, H), p = d.data;
    for (let i = 0; i < p.length; i += 4) { const v = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114 < 150 ? 0 : 255; p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255; }
    g.putImageData(d, 0, 0);
    return cv;
  }

  // ---------- printing ----------
  let client = null;
  async function btClient() {
    await niimKit();
    const N = self.niimbluelib;
    if (client && client.isConnected()) return client;
    if (!hasBt() || !N.NiimbotBluetoothClient.isAvailable()) throw new Error('Bluetooth nu merge aici. Merge în Chrome pe Android sau pe PC, pe adresa cu https; altfel alege „prin Home Assistant”.');
    client = new N.NiimbotBluetoothClient();
    let dev = null;
    try { dev = (await navigator.bluetooth.getDevices?.())?.[0] || null; } catch { }   // the printer chosen last time, without asking again
    try { await client.connect(dev ? { authorizedDevice: dev } : undefined); }
    catch (e) {
      client = null;
      if (/gesture|user activation/i.test(e.message)) throw new Error('Apasă încă o dată „Tipărește”, ca să alegi imprimanta.');
      if (/cancel/i.test(e.name + e.message)) throw new Error('Nu ai ales nicio imprimantă.');
      throw new Error('Nu mă pot conecta la imprimantă: e pornită și aproape? (' + e.message + ')');
    }
    return client;
  }
  const MAX_COPIES = 5;
  async function btPrint(labs, c, copies = 1) {
    const cl = await btClient(); const N = self.niimbluelib;
    const meta = cl.getModelMetadata() || { dpi: 203, printDirection: 'top', densityMin: 1, densityMax: 5 };
    const cvs = labs.map(l => draw(l, c.size, meta.dpi / 25.4, HEAD_MM));
    const density = Math.min(meta.densityMax || 5, Math.max(meta.densityMin || 1, +c.density || 3));
    const task = cl.protocol.newPrintTask(cl.getPrintTaskType() || 'B1', { totalPages: cvs.length * copies, density, statusPollIntervalMs: 100, statusTimeoutMs: 8000 });
    try {
      await task.printInit();
      for (const cv of cvs) {
        await task.printPage(N.ImageEncoder.encodeCanvas(cv, N.PageColorType.SingleColor, meta.printDirection || 'top'), copies);
        await task.waitForPageFinished();
      }
      await task.waitForFinished();
    } finally { try { await task.printEnd(); } catch { } }
  }
  async function haPrint(labs, c, copies = 1) {
    for (const l of labs) {
      const png = draw(l, c.size, 8, HEAD_MM).toDataURL('image/png');
      await api('api/print/ha', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ png, density: +c.density || 3, ...(copies > 1 ? { copies } : {}) }) });
    }
  }
  function pcPrint(labs, c, copies = 1) {
    const sz = SIZES[c.size] || SIZES['50x30'];
    const imgs = labs.flatMap(l => Array(copies).fill(draw(l, c.size, 12).toDataURL('image/png')));
    const f = document.createElement('iframe'); f.title = 'Etichete'; f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.append(f);
    const d = f.contentDocument;
    d.open();
    d.write(`<!doctype html><title>Etichete</title><style>@page{size:${sz.w}mm ${sz.h}mm;margin:0}html,body{margin:0}img{display:block;width:${sz.w}mm;height:${sz.h}mm;break-after:page}img:last-child{break-after:auto}</style>${imgs.map(s => `<img src="${s}" alt="">`).join('')}`);
    d.close();
    return new Promise(res => setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60000); res(); }, 250));
  }

  // ---------- the sheet: preview, printer, size, print ----------
  let haState = null;
  async function haAvailable() {
    if (haState && Date.now() - haState.t < 60000) return haState.ok;
    try { haState = { t: Date.now(), ok: !!(await api('api/print')).ha }; } catch { haState = { t: Date.now(), ok: false }; }
    return haState.ok;
  }
  /* labs: [{code, title, sub}] or opts.blank = {sites: [...], make(siteId, n) → labs}; opts.sheet(labs) → URL of the A4 page */
  async function open(labs, opts = {}) {
    await qrKit();
    const c = cfg();
    if (!c.method) c.method = hasBt() ? 'bt' : 'pc';
    const ov = document.createElement('div'); ov.className = 'voice psheet'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Tipărește etichete');
    const blank = opts.blank;
    let site = blank ? (blank.site || blank.sites[0]?.id) : null, count = blank ? 6 : 0, i = 0, copies = 1;
    const list = () => blank ? blank.make(site, count) : labs;
    ov.innerHTML = `<div class="v-box">
      <div class="row"><h2 class="grow" data-p="title"></h2><button class="back" data-p="close" aria-label="Închide">✕</button></div>
      <div class="p-prev"><canvas data-p="cv" aria-label="Previzualizare etichetă"></canvas></div>
      <div class="row" data-p="nav" style="justify-content:center"></div>
      ${blank ? `<div class="kf"><label class="f">Pentru<select data-p="site">${blank.sites.map(s => `<option value="${esc(s.id)}" ${String(s.id) === String(site) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
        <label class="f">Câte etichete<input data-p="count" type="number" min="1" max="60" value="${count}" inputmode="numeric"></label></div>` : ''}
      <div class="f"><span id="p-copies-l" data-p="copies-l">Bucăți</span><div class="seg" role="radiogroup" aria-labelledby="p-copies-l" data-p="copies">${Array.from({ length: MAX_COPIES }, (_, k) => `<button type="button" role="radio" data-n="${k + 1}">${k + 1}</button>`).join('')}</div></div>
      <label class="f">Imprimanta<select data-p="method">${Object.entries(METHODS).map(([k, v]) => `<option value="${k}" ${c.method === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <div class="kf" data-p="roll"><label class="f">Eticheta<select data-p="size">${Object.entries(SIZES).map(([k, v]) => `<option value="${k}" ${c.size === k ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select></label>
        <label class="f" data-p="dens">Intensitate<select data-p="density">${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${+c.density === d ? 'selected' : ''}>${d}${d === 3 ? ' (normal)' : d === 5 ? ' (cea mai închisă)' : ''}</option>`).join('')}</select></label></div>
      <div class="muted small" data-p="hint"></div>
      <div class="grid2"><button class="btn" data-p="close">Închide</button><button class="btn pri" data-p="go">Tipărește</button></div></div>`;
    document.body.append(ov);
    const $p = k => ov.querySelector(`[data-p="${k}"]`);
    const paint = async () => {
      const ls = list(); i = Math.min(i, Math.max(0, ls.length - 1));
      $p('title').textContent = ls.length === 1 ? `Eticheta ${ls[0].code}` : `${ls.length} etichete`;
      const many = blank || ls.length > 1, total = ls.length * copies;
      $p('copies-l').textContent = many ? 'Bucăți din fiecare' : 'Bucăți';
      ov.querySelectorAll('[data-p="copies"] [data-n]').forEach(b => { const on = +b.dataset.n === copies; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
      const a4 = c.method === 'a4';
      $p('roll').style.display = a4 ? 'none' : ''; $p('dens').style.display = ['bt', 'ha'].includes(c.method) ? '' : 'none';
      const src = ls[i] ? draw(ls[i], c.size, c.method === 'pc' ? 12 : 8, c.method === 'pc' ? 0 : HEAD_MM) : null;
      const cv = $p('cv');
      if (src && !a4) { cv.width = src.width; cv.height = src.height; cv.getContext('2d').drawImage(src, 0, 0); cv.style.display = ''; }
      else cv.style.display = 'none';
      $p('nav').innerHTML = ls.length > 1 && !a4 ? `<button class="chip" data-p="prev" aria-label="Eticheta dinainte">‹</button><span class="small">${i + 1} din ${ls.length}: ${esc(ls[i].code)}</span><button class="chip" data-p="next" aria-label="Eticheta următoare">›</button>` : '';
      const go = $p('go'); go.disabled = !ls.length;
      go.textContent = a4 ? 'Deschide foaia A4' : total > 1 ? `Tipărește ${total}` : 'Tipărește';
      const hint = $p('hint');
      if (c.method === 'bt') hint.textContent = hasBt()
        ? 'Pornește imprimanta. Prima dată alegi imprimanta din listă; apoi se leagă singură. Merge și fără semnal.'
        : 'Aici nu se poate prin Bluetooth (de exemplu în aplicația Home Assistant). Deschide aplicația în Chrome, pe adresa cu https, sau alege „prin Home Assistant”.';
      else if (c.method === 'ha') { hint.textContent = 'Home Assistant trimite eticheta prin Bluetooth-ul lui. Trebuie semnal.'; if (!(await haAvailable())) hint.textContent = 'Integrarea Niimbot nu e instalată încă în Home Assistant (Setări › Marketplace › „Niimbot”). Până atunci alege Bluetooth direct.'; }
      else if (c.method === 'pc') hint.textContent = 'Se deschide fereastra de tipărire: alege imprimanta de etichete; mărimea paginii e cea a etichetei, la 100 %.';
      else hint.textContent = 'Foaia A4 se deschide într-o filă nouă: alegi formatul foii, poziția primei etichete libere și tipărești la 100 %.';
    };
    const close = () => { off(); ov.remove(); };
    const off = onLeave(close);   // the phone's Back button closes the sheet
    ov.addEventListener('click', async e => {
      const p = e.target.closest('[data-p]')?.dataset.p;
      if (p === 'close' || e.target === ov) return close();
      if (p === 'prev' || p === 'next') { const n = list().length; i = (i + (p === 'next' ? 1 : n - 1)) % n; return paint(); }
      if (p === 'copies') { const b = e.target.closest('[data-n]'); if (b) { copies = +b.dataset.n; paint(); } return; }
      if (p !== 'go') return;
      const ls = list(); if (!ls.length) return;
      saveCfg(c);
      if (c.method === 'a4') { const u = opts.sheet(ls); window.open(copies > 1 ? u + (u.includes('?') ? '&' : '?') + 'n=' + copies : u, '_blank'); opts.done?.(ls); return close(); }
      const go = $p('go'); go.disabled = true; go.textContent = 'Se tipărește…';
      try {
        if (c.method === 'bt') await btPrint(ls, c, copies);
        else if (c.method === 'ha') await haPrint(ls, c, copies);
        else await pcPrint(ls, c, copies);
        const total = ls.length * copies;
        close(); toast(c.method === 'pc' ? 'Alege imprimanta de etichete în fereastra de tipărire' : total > 1 ? `Am tipărit ${total} etichete${ls.length === 1 ? ' ' + ls[0].code : ''}` : `Am tipărit eticheta ${ls[0].code}`, 3500);
        opts.done?.(ls);
      } catch (err) { $p('hint').textContent = err.message || String(err); go.disabled = false; go.textContent = 'Încearcă din nou'; }
    });
    ov.addEventListener('change', e => {
      const p = e.target.dataset.p;
      if (p === 'method' || p === 'size' || p === 'density') { c[p] = p === 'density' ? +e.target.value : e.target.value; if (p === 'method' && c.method === 'bt') niimKit().catch(() => { }); }
      if (p === 'site') { site = e.target.value; i = 0; }
      paint();
    });
    ov.addEventListener('input', e => { if (e.target.dataset.p === 'count') { count = Math.max(0, Math.min(60, +e.target.value || 0)); i = 0; paint(); } });
    if (c.method === 'bt') niimKit().catch(() => { });   // ready before the click: Bluetooth asks for the printer only right after a tap
    paint();
  }
  return { open, draw, cfg, SIZES, METHODS, MAX_COPIES, qrKit, niimKit, hasBt };
})();
