'use strict';
/* Inventar – phone/PC web app. Offline-first: a copy of everything lives in IndexedDB,
   changes go into a queue and are sent when the server is reachable. */

// ---------------- tiny IndexedDB wrapper ----------------
const idb = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('inventar', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('queue', { keyPath: 'k', autoIncrement: true }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => { const t = db.transaction(store, mode); const s = t.objectStore(store); const out = fn(s); t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = () => rej(t.error); });
  };
  return {
    get: k => tx('kv', 'readonly', s => s.get(k)),
    set: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)),
    qAll: () => tx('queue', 'readonly', s => s.getAll()),
    qAdd: v => tx('queue', 'readwrite', s => s.add(v)),
    qPut: v => tx('queue', 'readwrite', s => s.put(v)),
    qDel: k => tx('queue', 'readwrite', s => s.delete(k)),
  };
})();

// ---------------- state ----------------
const S = {
  locations: [], items: [], ai: false, online: navigator.onLine, queue: 0,
  site: JSON.parse(localStorage.getItem('site') || 'null'),
  q: '', photoHits: null, pending: null, scan: null, picker: null, triage: null, plan: null,
  recent: JSON.parse(localStorage.getItem('recent') || '[]'),
  seasons: null, already: null, dismissed: JSON.parse(localStorage.getItem('dismissed') || '[]'),
  reminders: [], kinds: {}, conditions: [['', 'funcționează']], people: [], notify: null, carDraft: null,
  profile: localStorage.getItem('profile') || '', profiles: [], meProfile: '', ingress: false, placeDraft: null, product: null,
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
const toast = (msg, ms = 2600) => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), ms); };
const loc = id => S.locations.find(l => String(l.id) === String(id));
const sites = () => S.locations.filter(l => l.kind === 'site');
const KIND = { site: 'Locație', room: 'Cameră', cupboard: 'Dulap', shelf: 'Raft', box: 'Cutie', car: 'Mașină' };
const cars = () => S.locations.filter(l => l.kind === 'car');
const carName = c => c ? c.name + (c.extra?.plate ? ` (${c.extra.plate})` : '') : '';

function pathOf(id) {
  const parts = []; const seen = new Set(); let l = loc(id);
  while (l && !seen.has(l.id)) { seen.add(l.id); parts.unshift(l.kind === 'box' ? `${l.code || ''} ${l.name}`.trim() : l.name); l = loc(l.parent_id); }
  return parts.join(' › ');
}
function siteOf(id) { const seen = new Set(); let l = loc(id); while (l && !seen.has(l.id)) { seen.add(l.id); if (l.kind === 'site') return l; l = loc(l.parent_id); } return null; }
function codeBadge(l, big) { if (!l || !l.code || l.kind === 'site') return ''; const s = siteOf(l.id); return `<span class="code ${big ? 'big' : ''} k-${esc(s?.code || '')}">${esc(l.code)}</span>`; }
// whose place it is, when it is not Comun (shown with a lock: only that person, or the family if shared)
const profName = id => S.profiles.find(p => p.id === id)?.name || '';
function ownerBadge(l) { const o = l?.space || l?.profile; if (!o) return ''; return `<span class="own" title="Locul lui ${esc(profName(o))}">${I.lock}${esc(profName(o) || 'personal')}</span>`; }
// a box drawn as a small 3D box in the site's colour (the classic look keeps the line icon)
const boxThumb = l => `<div class="thumb box3d k-${esc(siteOf(l?.id)?.code || '')}">${I.box}<span class="cube" aria-hidden="true"><i class="f"></i><i class="t"></i><i class="s"></i></span></div>`;
const thumbSrc = it => it._thumb || (it.thumb ? 'photos/' + it.thumb : '');
const photoSrc = it => it._thumb || (it.photo ? 'photos/' + it.photo : '');
const nPhotos = it => (it.photo || it._thumb ? 1 : 0) + (it.photos || []).length + (it._photos || []).length;
function touchRecent(id) { S.recent = [id, ...S.recent.filter(x => String(x) !== String(id))].slice(0, 8); localStorage.setItem('recent', JSON.stringify(S.recent)); }

// ---------------- server & sync ----------------
async function api(path, opts = {}) {
  // whose inventory: Home Assistant says it itself; on the phone address the profile chosen on this phone
  const headers = new Headers(opts.headers || {});
  if (S.profile && !S.ingress) headers.set('X-Inv-Profile', S.profile);
  const r = await fetch(path, { ...opts, headers });
  if (!r.ok) { let d = r.statusText; try { d = (await r.json()).detail || d; } catch { } const e = new Error(d); e.status = r.status; throw e; }
  return r.json();
}
async function loadSnapshot() {
  try {
    const s = await api('api/snapshot');
    useSnapshot(s); setOnline(true);
    await idb.set('snapshot', s);
    await reapplyQueue();
  } catch (e) {
    if (!e.status) setOnline(false);
    const s = await idb.get('snapshot');
    if (s) { useSnapshot(s); await reapplyQueue(); }
  }
}
function useSnapshot(s) {
  Object.assign(S, { locations: s.locations, items: s.items, ai: s.ai, seasons: s.seasons, reminders: s.reminders || [],
    kinds: s.kinds || {}, conditions: s.conditions || S.conditions, people: s.people || [], profiles: s.profiles || [], meProfile: s.me || '' });
}
// pages that open in a new tab (labels, insurance list, table) can't send the header: they get ?p=
function pageUrl(path, q = {}) {
  const u = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]));
  if (S.profile && !S.ingress) u.set('p', S.profile);
  const t = u.toString(); return path + (t ? '?' + t : '');
}
function setOnline(v) { if (S.online !== v) { S.online = v; bgRender(); } }

// Queue ops are applied to the local copy immediately and replayed on the server later.
async function enqueue(op, draw = render) { await idb.qAdd(op); applyLocal(op); S.queue = (await idb.qAll()).length; draw(); flush(); }
// an item by id; a temporary id still finds it after the server has given it a real one
const itemOf = id => S.items.find(i => String(i.id) === String(id) || (String(id).startsWith('tmp-') && i.client_id && 'tmp-' + i.client_id === String(id)));
async function reapplyQueue() { const q = await idb.qAll(); S.queue = q.length; q.forEach(applyLocal); }

function applyLocal(op) {
  const d = op.data;
  if (op.t === 'item') {
    const id = 'tmp-' + d.client_id;
    if (!S.items.find(i => i.id === id || i.client_id === d.client_id)) S.items.unshift({ ...d, id, _thumb: op.thumbUrl, created: Date.now() / 1000, updated: Date.now() / 1000 });
  } else if (op.t === 'patch') {
    const it = itemOf(op.id); if (it) Object.assign(it, d);
  } else if (op.t === 'del') {
    const it = itemOf(op.id); S.items = S.items.filter(i => i !== it);
  } else if (op.t === 'loc') {
    const ex = loc(d.id || d.tmp_id);
    if (ex) Object.assign(ex, d); else S.locations.push({ ...d, id: d.tmp_id, full: d.full || 0 });
  } else if (op.t === 'rcpt') {
    const it = itemOf(op.id); if (it) it._receipt = true;
  } else if (op.t === 'iphoto') {
    const it = itemOf(op.id);
    if (it) { if (!it.photo && !it._thumb) it._thumb = op.thumbUrl; else (it._photos ||= []).push(op.thumbUrl); }
  } else if (op.t === 'bulk') {
    d.items.forEach(x => { if (!S.items.find(i => i.client_id === x.client_id)) S.items.unshift({ ...x, id: 'tmp-' + x.client_id, location_id: x.location_id || d.location_id, created: Date.now() / 1000 }); });
  }
}

let flushing = false, flushMore = false;
async function flush() {
  if (flushing) { flushMore = true; return; }   // added while sending: send it right after
  flushing = true; flushMore = false;
  try {
    const idmap = (await idb.get('idmap')) || {};
    const fix = v => (typeof v === 'string' && v.startsWith('tmp-') && idmap[v]) ? idmap[v] : v;
    for (const op of await idb.qAll()) {
      const d = { ...op.data };
      if ('location_id' in d) d.location_id = fix(d.location_id);
      if ('parent_id' in d) d.parent_id = fix(d.parent_id);
      if ('trip_to' in d) d.trip_to = fix(d.trip_to);
      if ('suggested_location_id' in d) { d.suggested_location_id = fix(d.suggested_location_id); if (String(d.suggested_location_id).startsWith('tmp-')) delete d.suggested_location_id; }
      if (d.extra && d.extra.car != null) d.extra = { ...d.extra, car: fix(d.extra.car) };
      if (op.t === 'item') {
        const fd = new FormData(); fd.append('data', JSON.stringify(d)); if (op.blob) fd.append('photo', op.blob, 'p.jpg');
        const r = await api('api/items', { method: 'POST', body: fd }); idmap['tmp-' + d.client_id] = r.id;
      } else if (op.t === 'patch') {
        const id = fix(op.id); if (String(id).startsWith('tmp-')) continue;
        await api('api/items/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      } else if (op.t === 'del') {
        const id = fix(op.id); if (!String(id).startsWith('tmp-')) await api('api/items/' + id, { method: 'DELETE' });
      } else if (op.t === 'loc') {
        const tmp = d.tmp_id; delete d.tmp_id; if (d.id) d.id = fix(d.id);
        if (String(d.id).startsWith('tmp-')) d.id = undefined;
        const r = await api('api/locations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
        if (tmp) idmap[tmp] = r.id;
        if (op.blob) { const fd = new FormData(); fd.append('photo', op.blob, 'p.jpg'); await api(`api/locations/${r.id}/photo`, { method: 'POST', body: fd }); }
      } else if (op.t === 'rcpt') {
        const id = fix(op.id); if (String(id).startsWith('tmp-')) continue;
        const fd = new FormData(); fd.append('photo', op.blob, 'bon.jpg');
        const r = await api(`api/items/${id}/receipt`, { method: 'POST', body: fd });
        const rd = r.read || {};
        toast(rd.error ? 'Bonul e salvat, dar AI-ul nu l-a putut citi' : 'Bon citit: ' + [rd.shop, rd.price != null ? rd.price + ' €' : '', rd.date].filter(Boolean).join(' · '), 5000);
      } else if (op.t === 'iphoto') {
        const id = fix(op.id); if (String(id).startsWith('tmp-')) continue;
        const fd = new FormData(); fd.append('photo', op.blob, 'p.jpg');
        try { await api(`api/items/${id}/photo`, { method: 'POST', body: fd }); }
        catch (e) { if (e.status !== 404) throw e; }   // the item was deleted meanwhile: drop the photo
      } else if (op.t === 'bulk') {
        d.items = d.items.map(x => ({ ...x, location_id: fix(x.location_id || d.location_id), suggested_location_id: fix(x.suggested_location_id), ...(x.extra?.car != null ? { extra: { ...x.extra, car: fix(x.extra.car) } } : {}) }));
        await api('api/items/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      }
      await idb.set('idmap', idmap); await idb.qDel(op.k);
    }
    const route = location.hash;
    await loadSnapshot();
    // a screen showing a temporary id now has a real one
    const m = route.match(/^#(loc|item)\/(tmp-.+)$/);
    if (m && idmap[m[2]] && m[1] === 'loc') location.hash = '#loc/' + idmap[m[2]];
    else if (m && m[1] === 'item') { const it = S.items.find(i => 'tmp-' + i.client_id === m[2]); if (it) location.hash = '#item/' + it.id; }
    bgRender();
  } catch (e) { console.error('flush', e); if (!e.status) setOnline(false); else toast('Sincronizare: ' + e.message); }
  finally {
    flushing = false; S.queue = (await idb.qAll()).length;
    if (flushMore && S.online && S.queue) { flushMore = false; setTimeout(flush, 0); }
  }
}
window.addEventListener('online', () => { S.online = true; flush(); });
window.addEventListener('offline', () => setOnline(false));
setInterval(() => { if (S.queue || !S.online) flush(); }, 30000);

// ---------------- images ----------------
function loadImg(blob) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(blob); }); }
async function shrink(src, max, q = 0.82) {
  const img = src instanceof Blob ? await loadImg(src) : src;
  const w = img.videoWidth || img.naturalWidth, h = img.videoHeight || img.naturalHeight;
  const k = Math.min(1, max / Math.max(w, h)); const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', q));
}
const blobToDataUrl = b => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });

// ---------------- camera (in-app: nothing is saved to the phone's gallery) ----------------
const canStream = () => window.isSecureContext && navigator.mediaDevices?.getUserMedia;
function pickFiles({ accept = 'image/*', multiple = false, capture = true }) {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = multiple; if (capture) i.capture = 'environment';
    i.onchange = () => res([...i.files]); i.click();
  });
}
/* mode: 'photo' → Blob, 'frames' → Blob[] (one frame/second while recording),
   'qr' → string (a box label), 'code' → string (a box label or a product's barcode) */
// a sheet or the camera closes when the screen changes under it (the phone's Back button), as in other apps
function onLeave(fn) {
  const at = location.hash, h = () => { if (location.hash !== at) fn(); };
  addEventListener('hashchange', h); return () => removeEventListener('hashchange', h);
}
const CODE_ASK = { qr: 'Codul cutiei (ex. K-03):', code: 'Codul cutiei (ex. K-03) sau cifrele codului de bare:' };
const CODE_FORMATS = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];
async function camera(mode, msg) {
  const reading = mode === 'qr' || mode === 'code';
  if (!canStream()) {
    if (reading) { const c = (await ask(CODE_ASK[mode]))?.trim(); return c || null; }
    const f = await pickFiles({ multiple: mode === 'frames' }); if (!f.length) return null;
    return mode === 'frames' ? f : f[0];
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }); }
  catch { toast('Nu am acces la cameră'); return null; }
  const ov = document.createElement('div'); ov.className = 'cam';
  ov.innerHTML = `<video autoplay playsinline muted></video><div class="msg">${esc(msg || '')}</div>
    <div class="ctl"><button class="btn" data-x="close">Închide</button>${reading ? '<button class="btn" data-x="type">Scriu codul</button>' : '<button class="shutter" data-x="shot" aria-label="Fotografiază"></button>'}${reading ? '<span style="width:88px"></span>' : `<button class="btn" data-x="file" style="width:88px;padding:0 6px">Din fișier</button>`}</div><span class="small cam-count" data-x="count"></span>`;
  document.body.append(ov);
  const v = ov.querySelector('video'); v.srcObject = stream;
  const stop = () => { stream.getTracks().forEach(t => t.stop()); ov.remove(); };
  return new Promise(resolve => {
    let frames = [], timer = null, done = false;
    const finish = val => { if (done) return; done = true; clearInterval(timer); off(); stop(); resolve(val); };
    const off = onLeave(() => finish(null));
    ov.addEventListener('click', async e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'close') finish(mode === 'frames' && frames.length ? frames : null);
      if (x === 'type') { const c = (await ask(CODE_ASK[mode]))?.trim(); if (c) finish(c); }
      if (x === 'file') {   // a PC without a camera, or a photo taken earlier
        const f = await pickFiles({ multiple: mode === 'frames', capture: false }); if (!f.length) return;
        finish(mode === 'frames' ? [...frames, ...f] : f[0]);
      }
      if (x === 'shot' && mode === 'photo') finish(await shrink(v, 1600));
      if (x === 'shot' && mode === 'frames') {
        const btn = e.target;
        if (!timer) {
          btn.classList.add('rec'); ov.querySelector('.msg').textContent = 'Mergi încet de-a lungul raftului. Apasă iar ca să oprești.';
          const grab = async () => { frames.push(await shrink(v, 1024, 0.75)); ov.querySelector('[data-x=count]').textContent = frames.length + ' cadre'; if (frames.length >= 12) finish(frames); };
          grab(); timer = setInterval(grab, 1000);
        } else finish(frames);
      }
    });
    if (reading) (async () => {
      let det = null;
      if ('BarcodeDetector' in window) try {
        const ok = await BarcodeDetector.getSupportedFormats();
        const want = mode === 'qr' ? ['qr_code'] : CODE_FORMATS.filter(f => ok.includes(f));
        if (want.length) det = new BarcodeDetector({ formats: want });
      } catch { }
      if (!det) { ov.querySelector('.msg').textContent = 'Aici nu pot citi coduri cu camera: apasă „Scriu codul”.'; return; }
      timer = setInterval(async () => { try { const r = await det.detect(v); if (r[0]) finish(r[0].rawValue); } catch { } }, 250);
    })();
  });
}

// ---------------- AI calls ----------------
function form(blobs, extra = {}) {
  const fd = new FormData();
  blobs.forEach((b, i) => fd.append(blobs.length > 1 || extra._multi ? 'photos' : 'photo', b, `f${i}.jpg`));
  Object.entries(extra).forEach(([k, v]) => { if (k !== '_multi' && v != null && v !== '' && !String(v).startsWith('tmp-')) fd.append(k, v); });
  return fd;
}
const aiIdentify = blob => api('api/ai/identify', { method: 'POST', body: form([blob], { site_id: S.site }) });
const aiTriage = blobs => api('api/ai/triage', { method: 'POST', body: form(blobs, { _multi: 1, site_id: S.site }) });
const aiScan = (blobs, locationId) => api('api/ai/scan', { method: 'POST', body: form(blobs, { _multi: 1, location_id: locationId, site_id: S.site }) });
const aiPlan = blobs => api('api/ai/plan', { method: 'POST', body: form(blobs, { _multi: 1 }) });

// ---------------- search ----------------
// "becurile" finds "Becuri", "bormașina mea" finds "Bormașină": endings and filler words don't count
const FILL = new Set(['mea', 'meu', 'mele', 'mei', 'lui', 'de', 'la', 'cu', 'din', 'in', 'un', 'o', 'niste', 'e', 'este', 'sunt', 'am', 'pus', 'the', 'der', 'die', 'das']);
function stem(w) {
  for (const e of ['urilor', 'urile', 'ilor', 'elor', 'ului', 'ele', 'ile', 'uri', 'ul', 'le', 'lui', 'ii', 'a', 'e', 'i']) {
    if (w.length - e.length >= (e.length >= 4 ? 3 : 4) && w.endsWith(e)) return w.slice(0, -e.length);
  }
  return w;
}
// a longer start also counts, for words whose vowels change: "telefoane" finds "Telefon", but not "Televizor"
const hit = (h, w) => h.includes(stem(w)) || (w.length >= 6 && h.includes(w.slice(0, Math.max(5, w.length - 3))));
function search(q, terms) {
  let words = terms ? null : norm(q).replace(/[?!.,]/g, ' ').split(/\s+/).filter(Boolean);
  if (words && words.length > 1) words = words.filter(w => !FILL.has(w));
  const hay = it => norm([it.name, it.description, it.tags, it.set_name, pathOf(it.location_id), loc(it.location_id)?.theme,
    it.cond, it.owner, it.size, S.kinds[it.kind]?.label, kindLine(it), Object.values(it.extra || {}).join(' ')].join(' '));
  const ok = h => terms ? terms.some(t => norm(t).split(/\s+/).every(w => h.includes(w))) : words.every(w => hit(h, w));
  const inSite = id => !S.site || String(siteOf(id)?.id) === String(S.site);
  const items = S.items.filter(it => inSite(it.location_id) && ok(hay(it)));
  const locs = terms ? [] : S.locations.filter(l => l.kind !== 'site' && inSite(l.id) && ok(norm([l.code, l.name, l.theme, pathOf(l.id)].join(' '))));
  return { items, locs };
}

// ---------------- views ----------------
const I = {
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  search: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" class="i-muted"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  cam: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" class="i-acc"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  mic: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" class="i-acc"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  gear: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  lock: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  print: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z"/></svg>',
  cube: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10"/></svg>',
  note: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 3h10l4 4v14H5zM14 3v5h5M8 13h8M8 17h6"/></svg>',
  box: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10"/></svg>',
  shelf: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 3v18M20 3v18M4 8h16M4 14h16M4 20h16"/></svg>',
  phone: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg>',
  car: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 16v-4l2-5h14l2 5v4zM3 12h18M5 16v2.5M19 16v2.5"/><circle cx="7.5" cy="14" r="1"/><circle cx="16.5" cy="14" r="1"/></svg>',
};
const backBtn = (to = '#') => `<a class="back" href="${to}" aria-label="Înapoi">${I.back}</a>`;
const spinner = msg => `<div class="row muted"><div class="spin" style="margin:0;flex-shrink:0"></div> ${esc(msg)}</div>`;
const statusPill = () => S.online ? (S.queue ? `<span class="pill">Se trimit ${S.queue}…</span>` : `<span class="pill">Online${S.ai ? ' · AI' : ''}</span>`) : `<span class="pill off">Offline${S.queue ? ' · ' + S.queue + ' în așteptare' : ''}</span>`;
const siteChips = (act = 'site') => `<div class="chips"><button class="chip ${!S.site ? 'on' : ''}" data-act="${act}" data-id="">Toate</button>${sites().map(s => `<button class="chip ${String(S.site) === String(s.id) ? 'on' : ''}" data-act="${act}" data-id="${s.id}">${esc(s.name)}</button>`).join('')}</div>`;
const placeTitle = l => l ? (l.kind === 'box' ? (l.theme || l.name) : l.name) : '';
const itemName = id => S.items.find(i => String(i.id) === String(id))?.name || '?';

const cap = t => t ? t[0].toUpperCase() + t.slice(1) : '';
const fmtDate = d => d ? d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) : '';
const todayIso = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtKm = n => n == null || n === '' ? '' : Number(n).toLocaleString('de-DE') + ' km';
const MONTHS = ['', 'ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'];
const fmtMonth = ym => ym ? MONTHS[+ym.slice(5, 7)] + ' ' + ym.slice(0, 4) : '';
function addMonths(iso, n) { const d = new Date(iso + 'T12:00:00'); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d.toISOString().slice(0, 10); }
function whereSite(id) { const s = siteOf(id); return !s ? 'fără loc' : s.code === 'C' ? 'e acasă' : s.code === 'K' ? 'e în Keller' : s.code === 'H' ? 'e la hală' : 'e în ' + s.name; }
function noteCard(l, note) {
  return `<a class="card" href="#loc/${esc(l.id)}" style="text-decoration:none">${boxThumb(l)}
    <div class="col grow" style="gap:3px"><div class="row" style="gap:8px">${codeBadge(l)}<span class="name">${esc(placeTitle(l))}</span></div>
    <div class="muted small">${esc(pathOf(l.parent_id))}</div><div class="small" style="color:var(--acc2)">${esc(note)}</div></div></a>`;
}
// Seasonal boxes come first on the home screen while their season is on (dates + the Home Assistant calendars).
function seasonBlock() {
  const se = S.seasons || {}; const boxes = S.locations.filter(l => l.kind === 'box' && l.season);
  let html = '';
  for (const [k, v] of Object.entries(se.now || {})) {
    const bs = boxes.filter(b => b.season === k);
    // things on their own (skates, a fishing rod), unless their box is already shown
    const its = S.items.filter(i => i.season === k && loc(i.location_id)?.season !== k && loc(i.location_id)?.kind !== 'car');
    if (!bs.length && !its.length) continue;
    html += `<div class="label" style="color:var(--acc2)">${esc(cap(v.label))} · ${esc(v.reason)}</div>${bs.map(b => noteCard(b, whereSite(b.id) + (b.trip_to ? ' · pe lista de drum' : ''))).join('')}`
      + its.slice(0, 6).map(it => itemCard(it)).join('') + (its.length > 6 ? `<div class="muted small">și încă ${its.length - 6}: caută „${esc(v.label)}”</div>` : '');
  }
  for (const [k, v] of Object.entries(se.ended || {})) {
    const bs = boxes.filter(b => b.season === k && siteOf(b.id)?.code === 'C'); if (!bs.length) continue;
    html += `<div class="label">${esc(cap(v.reason))}</div>${bs.map(b => noteCard(b, 'încă acasă: o duci înapoi? (în cutie: „Pe lista de drum”)')).join('')}`;
  }
  return html ? `<h2>De sezon, acum</h2>${html}` : '';
}
function alreadyBlock() {
  const hits = (S.already?.hits || []).filter(h => !S.dismissed.includes(h.text));
  if (!hits.length) return '';
  return `<h2>Ai deja</h2><div class="muted small">Sunt pe lista de cumpărături, dar le ai în inventar:</div>${hits.map(h => `<div class="card" style="cursor:default;align-items:flex-start">
    <div class="col grow" style="gap:4px"><b>„${esc(h.text)}”</b>${h.items.map(i => `<a href="#item/${esc(i.id)}" class="small" style="color:var(--acc)">${esc(i.name)}${i.qty > 1 ? ' ×' + i.qty : ''} · ${esc(i.path || 'fără loc')}${i.out_note ? ' · scos: ' + esc(i.out_note) : ''}</a>`).join('')}</div>
    <button class="chip" data-act="dismiss-already" data-id="${esc(h.text)}">Ascunde</button></div>`).join('')}`;
}
// "De făcut": TÜV, oil, deadlines, things that expire, tires, frost. Computed on the server.
const remCard = r => `<a class="card rem ${r.level}" href="${esc(r.link)}" style="text-decoration:none"><div class="col grow" style="gap:2px">
  <b>${esc(r.title)}</b><span class="small">${esc(r.text)}</span></div></a>`;
function remBlock() {
  const rs = S.reminders || []; if (!rs.length) return '';
  const now = rs.filter(r => r.level !== 'later'), later = rs.filter(r => r.level === 'later');
  const n = S.notify;
  const phoneLine = !n?.available ? '' : n.targets.length
    ? `<a href="#notify" class="muted small" style="text-decoration:none">Cele urgente vin și pe telefon (${esc(n.phones.filter(p => n.targets.includes(p.service)).map(p => p.label).join(', ') || n.targets.join(', '))}) · schimbă</a>`
    : `<a href="#notify" class="small" style="color:var(--acc);font-weight:600">Vrei mementourile și pe telefon? Alege telefonul</a>`;
  return `<h2>De făcut</h2>${now.map(remCard).join('')}
    ${later.length ? `<details class="later"><summary class="muted small">${now.length ? 'Mai încolo' : 'Nimic urgent. Mai încolo'}: ${later.length}</summary><div class="col" style="margin-top:8px">${later.map(remCard).join('')}</div></details>` : ''}${phoneLine}`;
}
async function loadNotify() {
  if (!S.online) return;
  try { S.notify = await api('api/notify'); } catch (e) { S.notify = { available: false, phones: [], targets: [], error: e.message }; }
  if (!location.hash || location.hash === '#notify') bgRender();
}
function tripEntries() {
  const its = S.items.filter(i => i.trip_to != null && i.trip_to !== '').map(i => ({ k: 'item', id: i.id, name: i.name, from: i.location_id, to: i.trip_to, thumb: thumbSrc(i) }));
  const bxs = S.locations.filter(l => l.trip_to != null && l.trip_to !== '').map(l => ({ k: 'loc', id: l.id, name: placeTitle(l), from: l.parent_id, to: l.trip_to, l }));
  return [...bxs, ...its];
}
async function loadAlready() {
  if (!S.online) return;
  try { S.already = await api('api/already'); if (!location.hash) render(); } catch { }
}

function kindLine(it) {
  const x = it.extra || {}; const p = [];
  if (it.kind === 'roti') {
    p.push({ vara: 'vară', iarna: 'iarnă', all: 'toate anotimpurile' }[x.season], it.size, x.dot && 'DOT ' + x.dot, x.tread && String(x.tread).replace('.', ',') + ' mm');
    const c = loc(x.car); if (c) p.push(String(it.location_id) === String(c.id) ? 'pe mașină' : 'de la ' + c.name);
  } else if (it.kind === 'filament') p.push([x.material, x.color].filter(Boolean).join(' '), x.left != null && x.left + '%', x.dry && 'la uscat');
  else if (it.kind === 'electronic') p.push(x.specs, x.power, x.for_device && 'merge cu ' + x.for_device);
  else if (it.kind === 'chimice') p.push(x.frost && 'ferit de îngheț');
  else if (it.kind === 'sport' && x.activity && x.activity !== 'altul') p.push(x.activity);
  if (it.kind !== 'roti') p.push(it.size);
  p.push(it.owner);
  if (it.expires) p.push((it.expires < todayIso() ? 'expirat ' : 'expiră ') + fmtDate(it.expires));
  return p.filter(Boolean).join(' · ');
}
function itemCard(it, note) {
  const t = thumbSrc(it); const l = loc(it.location_id); const kl = kindLine(it);
  return `<a class="card" href="#item/${esc(it.id)}" style="text-decoration:none">
    ${t ? `<img class="thumb" src="${esc(t)}" alt="" loading="lazy">` : `<div class="thumb">${I.box}</div>`}
    <div class="col grow" style="gap:3px"><div class="name">${esc(it.name)}${it.qty > 1 ? ` <span class="muted">×${it.qty}</span>` : ''}${it.cond ? ` <span class="cond">${esc(it.cond)}</span>` : ''}${nPhotos(it) > 1 ? ` <span class="muted small">· ${nPhotos(it)} poze</span>` : ''}</div>
    ${kl ? `<div class="small" style="color:var(--acc2)">${esc(kl)}</div>` : ''}
    ${it.note ? `<div class="small note">${I.note} ${esc(it.note.length > 90 ? it.note.slice(0, 88) + '…' : it.note)}</div>` : ''}
    <div class="muted small">${esc(l ? pathOf(l.parent_id) || '' : 'fără loc')}</div>
    <div>${l ? (l.kind === 'box' ? codeBadge(l) + ' ' : '') + `<span class="small">${esc(placeTitle(l))}</span>` : ''}${it.out_note ? ` <span class="out">scos · ${esc(it.out_note)}</span>` : ''}</div>${note ? `<div class="small" style="color:var(--warn)">${esc(note)}</div>` : ''}</div></a>`;
}
function locCard(l, act) {
  const n = S.items.filter(i => String(i.location_id) === String(l.id)).length;
  return `<${act ? 'button' : 'a'} class="card ${l.full ? 'dim' : ''} ${S.picker && String(S.picker.sel) === String(l.id) ? 'sel' : ''}" ${act ? `data-act="${act}" data-id="${esc(l.id)}"` : `href="#loc/${esc(l.id)}" style="text-decoration:none"`}>
    ${l.kind === 'box' ? boxThumb(l) : `<div class="thumb">${l.kind === 'car' ? I.car : I.shelf}</div>`}
    <div class="col grow" style="gap:3px"><div class="row" style="gap:8px;flex-wrap:wrap">${codeBadge(l)}<span class="name">${esc(placeTitle(l))}</span>${ownerBadge(l)}</div>
    <div class="muted small">${esc(pathOf(l.parent_id))} · ${KIND[l.kind]}${l.size ? ' ' + esc(l.size) : ''} · ${n} obiecte${l.full ? ' · plină' : ''}</div></div></${act ? 'button' : 'a'}>`;
}

// On the phone address nobody is logged in: ask once whose phone it is (their own places stay theirs).
function whoCard() {
  if (S.ingress || S.profile || !S.profiles.length || localStorage.getItem('who-asked')) return '';
  return `<div class="sugg"><b>Al cui e telefonul acesta?</b><span class="small">Așa vezi și locurile tale, nu doar pe cele comune. Se schimbă oricând din Setări.</span>
    <div class="chips">${S.profiles.map(p => `<button class="chip" data-act="who" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')}<button class="chip" data-act="who" data-id="">Doar ce e comun</button></div></div>`;
}
function vHome() {
  const q = S.q.trim();
  let body = '';
  if (S.photoHits) {
    const h = S.photoHits; const r = search('', h.terms);
    const ids = new Set(h.ids.map(String));
    const list = [...S.items.filter(i => ids.has(String(i.id))), ...r.items.filter(i => !ids.has(String(i.id)))];
    body = `<div class="row"><div class="muted grow">Pare a fi: <b>${esc(h.name)}</b>${h.belongs_to ? ` · ține de: <b>${esc(h.belongs_to)}</b>` : ''} · ${list.length} rezultate</div><button class="chip" data-act="clearphoto">Șterge</button></div>${list.length ? `<div class="cards">${list.map(it => itemCard(it)).join('')}</div>` : '<div class="muted">Nimic asemănător în inventar.</div>'}`;
  } else if (q) {
    const r = search(q);
    body = `<div class="muted">${r.items.length + r.locs.length} rezultate</div><div class="cards">${r.locs.map(l => locCard(l)).join('')}${r.items.map(it => itemCard(it)).join('')}</div>`;
  } else {
    const noBoxes = !S.locations.some(l => l.kind === 'box');
    const recent = S.recent.map(loc).filter(l => l && (!S.site || String(siteOf(l.id)?.id) === String(S.site)));
    const latest = S.items.filter(it => !S.site || String(siteOf(it.location_id)?.id) === String(S.site)).slice(0, 8);
    const nTrip = tripEntries().length;
    body = `${remBlock()}${seasonBlock()}
      ${nTrip ? `<a class="card" href="#trip" style="text-decoration:none"><div class="thumb">${I.box}</div><div class="col grow" style="gap:2px"><b>Listă de drum: ${nTrip}</b><span class="muted small">De dus sau de adus între casă, Keller și hală. Merge și fără semnal.</span></div></a>` : ''}
      ${alreadyBlock()}
      ${noBoxes ? `<div class="sugg"><div class="label" style="color:var(--acc)">Cum începi</div>
        <button class="card" data-act="plan"><b>1.</b><span class="grow">Plan de cutii: filmezi grămezile și rafturile, afli câte cutii și ce mărimi îți trebuie.</span></button>
        <button class="card" data-act="print-blank"><b>2.</b><span class="grow">Tipărești etichete goale (K-01, K-02…), pe foaie A4 sau la imprimanta de etichete, și le lipești pe cutii.</span></button>
        <button class="card" data-go="triage"><b>3.</b><span class="grow">Grămadă: o poză la mai multe lucruri, iar AI-ul le împarte pe cutii.</span></button></div>` : ''}
      ${recent.length ? `<h2>Folosite recent</h2><div class="cards">${recent.map(l => locCard(l)).join('')}</div>` : ''}
      <h2>Adăugate ultima dată</h2>${latest.length ? `<div class="cards">${latest.map(it => itemCard(it)).join('')}</div>` : '<div class="muted">Încă nimic.</div>'}
      <div class="grid2"><a class="btn" href="#places">Locuri și cutii</a><a class="btn" href="#cars">Mașini și roți</a>
        <button class="btn" data-act="plan">Plan de cutii</button><a class="btn" href="#notify">Mementouri pe telefon</a></div>
      ${sites().length ? `<div class="label">Vedere 3D</div><div class="chips">${sites().map(st => `<a class="chip" href="#view3d/${esc(st.id)}" style="text-decoration:none">${I.cube} ${esc(st.name)}</a>`).join('')}</div>` : ''}
      ${standalone() || onTailnet() ? '' : `<a class="card" href="#phone" style="text-decoration:none"><div class="thumb">${I.phone}</div><div class="col grow" style="gap:2px"><b>Pe telefon, și fără semnal</b><span class="muted small">Instalezi aplicația pe telefon, ca să meargă și în Keller sau la hală.</span></div></a>`}`;
  }
  return `<div class="top"><h1>Unde e?</h1><div class="row" style="gap:8px">${statusPill()}<a class="back" href="#settings" aria-label="Setări">${I.gear}</a></div></div>
    ${whoCard()}
    <div class="search">${I.search}<input id="q" type="search" placeholder="Caută: bormașină, Bohrmaschine…" value="${esc(S.q)}" aria-label="Caută" autocomplete="off"><button class="back" style="border:0;width:40px;height:40px" data-act="voice" aria-label="Spune ce cauți sau ce adaugi">${I.mic}</button><button class="back" style="border:0;width:40px;height:40px" data-act="findphoto" aria-label="Caută după poză">${I.cam}</button></div>
    ${siteChips()}${body}`;
}

// ---------------- kinds of things: their own fields ----------------
const kindSelect = (kind, scope) => `<label class="f">Tip<select data-kind="${scope}"><option value="">obiect obișnuit</option>${Object.entries(S.kinds).map(([k, v]) => `<option value="${k}" ${kind === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>`;
function kindFields(kind, x, scope) {
  const k = S.kinds[kind]; if (!k) return '';
  return `<div class="kf">${k.fields.map(f => {
    const v = (x || {})[f.k]; const a = `data-xk="${f.k}" data-scope="${scope}"`;
    if (f.type === 'car') {
      const cs = cars();
      return cs.length ? `<label class="f">${esc(f.label)}<select ${a}><option value="">—</option>${cs.map(c => `<option value="${esc(c.id)}" ${String(v) === String(c.id) ? 'selected' : ''}>${esc(carName(c))}</option>`).join('')}</select></label>`
        : `<div class="muted small" style="align-self:center">Adaugă mașina la „Mașini și roți”, ca să legi roțile de ea.</div>`;
    }
    if (f.type === 'select') return `<label class="f">${esc(f.label)}<select ${a}><option value=""></option>${f.options.map(([o, l]) => `<option value="${esc(o)}" ${v === o ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    if (f.type === 'check') return `<label class="chk"><input type="checkbox" ${a} ${v ? 'checked' : ''}><span>${esc(f.label)}</span></label>`;
    const type = f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text';
    return `<label class="f">${esc(f.label)}<input ${a} type="${type}" ${f.step ? `step="${f.step}" inputmode="decimal"` : ''} value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || '')}"></label>`;
  }).join('')}</div>`;
}
function commonFields(o, scope) {
  return `<div class="kf">
    <label class="f">Stare<select data-cf="cond" data-scope="${scope}">${S.conditions.map(([v, l]) => `<option value="${esc(v)}" ${(o.cond || '') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    <label class="f">Al cui<input data-cf="owner" data-scope="${scope}" list="people" value="${esc(o.owner || '')}" placeholder="al casei"></label>
    <label class="f">Mărime<input data-cf="size" data-scope="${scope}" value="${esc(o.size || '')}" placeholder="${esc(S.kinds[o.kind]?.size_hint || '38, 4 persoane, 27 inch')}"></label>
    <label class="f">Expiră pe<input data-cf="expires" data-scope="${scope}" type="date" value="${esc(o.expires || '')}"></label>
  </div><datalist id="people">${S.people.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
}
function readKind(scope) {
  const x = {};
  document.querySelectorAll(`[data-scope="${scope}"][data-xk]`).forEach(el => {
    if (el.type === 'checkbox') { if (el.checked) x[el.dataset.xk] = true; }
    else if (el.value !== '') x[el.dataset.xk] = el.type === 'number' ? +el.value : el.value;
  });
  return x;
}
function readCommon(scope) { const o = {}; document.querySelectorAll(`[data-scope="${scope}"][data-cf]`).forEach(el => { o[el.dataset.cf] = el.value.trim(); }); return o; }
const detailsOpen = o => !!(o.kind || o.cond || o.owner || o.size || o.expires);
const detailsBox = (o, scope) => `<details class="f" ${detailsOpen(o) ? 'open' : ''}><summary class="label" style="cursor:pointer">Tip, stare, mărime, expiră${o.kind && S.kinds[o.kind] ? ': ' + esc(S.kinds[o.kind].label) : ''}</summary>
  <div class="col" style="margin-top:8px">${kindSelect(o.kind, scope)}${kindFields(o.kind, o.extra, scope)}${commonFields(o, scope)}</div></details>`;

function vNew() {
  const p = S.pending; if (!p) { location.hash = ''; return ''; }
  const top = p.suggestions?.[0]; const tl = top && loc(top.location_id);
  const others = (p.suggestions || []).slice(1).map(s => loc(s.location_id)).filter(Boolean);
  const chosen = p.target && loc(p.target);
  const target = chosen || tl;
  return `<div class="row">${backBtn('#')}<h2 class="grow">Obiect nou</h2>${statusPill()}</div>
    <img class="big-photo" src="${esc(p.thumbUrl)}" alt="">
    ${p.loading ? spinner('AI-ul se uită la poză…') : ''}
    ${p.error ? `<div class="muted">${esc(p.error)}</div>` : ''}
    <label class="f">Nume<input id="p-name" value="${esc(p.name)}" placeholder="ex. Bormașină Bosch"></label>
    <div class="row"><label class="f grow">Descriere<input id="p-desc" value="${esc(p.description || '')}"></label><label class="f" style="width:80px">Buc.<input id="p-qty" type="number" min="1" value="${p.qty || 1}"></label></div>
    <label class="f">Set (lucruri care merg împreună, opțional)<input id="p-set" value="${esc(p.set || '')}" placeholder="ex. Bormașină Bosch 18V"></label>
    <label class="f">De ținut minte (opțional)<input id="p-note" value="${esc(p.note || '')}" placeholder="ex. lipsește un burghiu" autocomplete="off"></label>
    ${p.loading ? '' : detailsBox(p, 'p')}
    ${chosen ? `<div class="sugg"><div class="label">Ai ales</div><div class="row">${codeBadge(chosen, true)}<div class="col" style="gap:2px"><b>${esc(placeTitle(chosen))}</b><span class="muted small">${esc(pathOf(chosen.parent_id))}</span></div></div></div>`
      : tl ? `<div class="sugg"><div class="label" style="color:var(--acc)">Îți propun</div><div class="row">${codeBadge(tl, true)}<div class="col" style="gap:2px"><b>${esc(placeTitle(tl))}</b><span class="muted small">${esc(pathOf(tl.parent_id))}</span></div></div><div class="small">${esc(top.reason || '')}</div></div>` : ''}
    ${!chosen && others.length ? `<div class="label">Sau</div>${others.map(l => locCard(l, 'p-target')).join('')}` : ''}
    ${!chosen && p.new_box ? `<button class="card" data-act="p-newbox"><div class="thumb">+</div><div class="col grow" style="gap:2px"><b>Cutie nouă: ${esc(p.new_box.theme)}</b><span class="muted small">${esc(p.new_box.reason || '')}</span></div></button>` : ''}
    <div class="grid2"><button class="btn" data-act="pick">Altă cutie / locație</button><button class="btn pri" data-act="p-save" ${target ? '' : 'disabled'}>${target ? 'Pune în ' + esc(target.code || target.name) : 'Alege unde'}</button></div>`;
}

function vTriage() {
  const t = S.triage; if (!t) { location.hash = ''; return ''; }
  const groups = {};
  t.items.forEach((x, i) => { const k = x.location_id ? 'L:' + x.location_id : 'N:' + x.new_box; (groups[k] = groups[k] || []).push(i); });
  const nb = key => t.new_boxes.find(b => String(b.key) === String(key)) || { key, theme: 'Diverse', size: 'M', parent_id: S.site };
  const n = t.items.filter(x => x.on && x.name.trim()).length;
  const homeless = t.items.some(x => x.on && !x.location_id && !loc(nb(x.new_box).parent_id));
  return `<div class="row">${backBtn('#')}<h2 class="grow">Grămadă</h2>${statusPill()}</div>
    <img class="big-photo" src="${esc(t.thumbUrl)}" alt="">
    ${t.loading ? spinner('AI-ul recunoaște lucrurile și le împarte pe cutii…') : ''}
    ${t.error ? `<div class="muted">${esc(t.error)}</div>` : ''}
    ${Object.entries(groups).map(([k, idxs]) => {
      const isNew = k.startsWith('N:'); const l = !isNew && loc(k.slice(2)); const b = isNew && nb(k.slice(2));
      const head = isNew
        ? `<div class="row"><span class="code" style="background:#6B7178">NOUĂ</span><b class="grow">${esc(b.theme)}</b><span class="muted small">${esc(b.size || '')} · ${esc(pathOf(b.parent_id) || 'fără loc')}</span></div>`
        : `<div class="row">${codeBadge(l)}<b class="grow">${esc(placeTitle(l))}</b><span class="muted small">${esc(pathOf(l?.parent_id))}</span></div>`;
      return `<div class="sugg" style="border-color:${isNew ? '#6B7178' : 'var(--acc)'}">${head}
        <div class="list">${idxs.map(i => { const x = t.items[i]; return `<div><input type="checkbox" data-act="t-chk" data-i="${i}" ${x.on ? 'checked' : ''} aria-label="Păstrează"><input class="grow" style="font:inherit;border:0;padding:6px;min-width:0" data-act="t-name" data-i="${i}" value="${esc(x.name)}" aria-label="Nume"><span class="muted small">×${x.qty || 1}</span><button class="chip" data-act="t-move" data-i="${i}">Altundeva</button></div>`; }).join('')}</div>
        ${isNew ? `<div><button class="chip ${loc(b.parent_id) ? '' : 'on'}" data-act="t-nbedit" data-key="${esc(b.key)}">${loc(b.parent_id) ? 'Schimbă tema sau locul cutiei' : 'Alege unde stă cutia nouă'}</button></div>` : ''}</div>`;
    }).join('')}
    ${!t.loading && t.items.length ? `${homeless ? '<div class="muted small">Mai trebuie ales unde stă cutia nouă.</div>' : ''}<button class="btn pri" data-act="t-save" ${n && !homeless ? '' : 'disabled'}>Salvează ${n} lucruri</button>` : ''}`;
}

function vScanRes() {
  const sc = S.scan; if (!sc) { location.hash = ''; return ''; }
  const single = sc.mode === 'box';
  const l0 = single && loc(sc.boxes[0]?.location_id);
  const rows = (arr, b) => arr.map((x, i) => `<div><input type="checkbox" data-act="s-chk" data-b="${b}" data-i="${i}" ${x.on ? 'checked' : ''} aria-label="Adaugă"><input class="grow" style="font:inherit;border:0;padding:6px;min-width:0" data-act="s-name" data-b="${b}" data-i="${i}" value="${esc(x.name)}" aria-label="Nume"><input type="number" min="1" style="width:56px;font:inherit;padding:6px" data-act="s-qty" data-b="${b}" data-i="${i}" value="${x.qty || 1}" aria-label="Bucăți"></div>`).join('');
  return `<div class="row">${backBtn(l0 ? '#loc/' + l0.id : '#')}<h2 class="grow">${single ? 'Verificare cutie' : 'Ce am văzut pe raft'}</h2>${statusPill()}</div>
    ${sc.loading ? spinner('AI-ul compară ce vede cu inventarul…') : ''}
    ${sc.error ? `<div class="muted">${esc(sc.error)}</div>` : ''}
    ${sc.boxes.map((b, bi) => { const l = b.location_id && loc(b.location_id); return `<div class="sugg">
      <div class="row">${l ? codeBadge(l) : `<span class="code" style="background:#6B7178">${esc(b.code || 'NOUĂ')}</span>`}<b class="grow">${l ? esc(placeTitle(l)) : 'Cutie încă neînregistrată (o creez)'}</b></div>
      ${b.seen.length ? `<div class="small">Văzute, totul în regulă: ${b.seen.map(itemName).map(esc).join(', ')}</div>` : ''}
      ${b.new.length ? `<div class="label">Noi în cutie</div><div class="list">${rows(b.new, bi)}</div>` : ''}
      <button class="chip" data-act="s-addrow" data-b="${bi}" style="align-self:flex-start">+ Adaug eu ceva</button>
      ${b.unseen.length ? `<div class="label">Nu le-am văzut${single ? '' : ' (în film se văd doar din afară)'}</div><div class="muted small">Bifează doar ce chiar nu mai e în cutie.</div><div class="list">${b.unseen.map(id => `<div><input type="checkbox" data-act="s-gone" data-b="${bi}" data-id="${esc(id)}" ${b.gone[id] ? 'checked' : ''} aria-label="Nu mai e aici"><span class="grow">${esc(itemName(id))}</span></div>`).join('')}</div>` : ''}
    </div>`; }).join('')}
    ${sc.unassigned.length ? `<div class="sugg" style="border-color:#6B7178"><b>Lucruri care nu sunt într-o cutie cu cod vizibil</b><div class="list">${rows(sc.unassigned, 'u')}</div>
      <div class="row"><span class="grow small">${sc.unassignedLoc ? 'Merg în ' + esc(pathOf(sc.unassignedLoc)) : 'Alege unde sunt'}</span><button class="chip" data-act="s-unloc">Alege locul</button></div></div>` : ''}
    ${!sc.loading ? `<button class="btn pri" data-act="s-save">Actualizează inventarul</button>` : ''}`;
}

function vPlan() {
  const p = S.plan; if (!p) { location.hash = ''; return ''; }
  const r = p.res; const siteName = id => loc(id)?.name || 'oriunde';
  return `<div class="row">${backBtn('#')}<h2 class="grow">Plan de cutii</h2>${statusPill()}</div>
    ${p.loading ? spinner('AI-ul se uită la ce ai și face planul…') : ''}
    ${p.error ? `<div class="muted">${esc(p.error)}</div>` : ''}
    ${r ? `${(r.categories || []).map(c => `<div class="card" style="cursor:default;align-items:flex-start"><div class="col grow" style="gap:4px">
        <div class="row"><b class="grow">${esc(c.name)}</b><span class="pill">${esc(siteName(c.site_id))}</span></div>
        <div class="small">${(c.boxes || []).map(b => `${b.count}× ${esc(b.size)}`).join(', ')}${c.shelf_hint ? ' · ' + esc(c.shelf_hint) : ''}</div>
        <div class="muted small">${esc((c.examples || []).join(', '))}</div>
        ${c.reason ? `<div class="muted small">${esc(c.reason)}</div>` : ''}</div></div>`).join('')}
      <div class="sugg"><div class="label">De cumpărat</div><b>${(r.shopping || []).map(b => `${b.count}× cutii ${esc(b.size)}`).join(', ')}</b>
        <div class="muted small">S ≈ 5 L, M ≈ 15-20 L, L ≈ 30-45 L, XL ≈ 60 L+. Ia același model, transparent și stivuibil.</div></div>
      ${(r.tips || []).length ? `<div class="list">${r.tips.map(t => `<div class="small">${esc(t)}</div>`).join('')}</div>` : ''}
      <button class="btn pri" data-act="plan-create">Creează cutiile din plan (cu coduri)</button>
      <div class="muted small">Apoi tipărești etichetele din „Locuri și cutii”. Le poți schimba oricând.</div>` : ''}`;
}

function vPick() {
  const pk = S.picker; if (!pk) { location.hash = ''; return ''; }
  const inSite = l => !S.site || String(siteOf(l.id)?.id) === String(S.site);
  const list = S.locations.filter(l => l.kind !== 'site' && inSite(l) && (!pk.containersOnly || l.kind !== 'box'))
    .sort((a, b) => ((pk.prefer || []).includes(String(b.id)) - (pk.prefer || []).includes(String(a.id))) || (a.full - b.full) || pathOf(a.id).localeCompare(pathOf(b.id)));
  const sel = pk.sel && loc(pk.sel);
  return `<div class="row">${backBtn(pk.back || '#')}<h2 class="grow">${esc(pk.title || 'Unde pui?')}</h2></div>
    ${siteChips('site')}
    <div class="grid2"><button class="btn" data-act="pk-qr">Scanez QR-ul</button><button class="btn" data-act="pk-new">+ Loc nou${S.site ? ' aici' : ''}</button></div>
    ${pk.allowSite ? (S.site ? [loc(S.site)] : sites()).map(st => `<button class="card ${String(pk.sel) === String(st.id) ? 'sel' : ''}" data-act="pk-sel" data-id="${st.id}"><div class="thumb">${I.shelf}</div><b>Direct în ${esc(st.name)}</b></button>`).join('') : ''}
    ${list.length ? `<div class="cards">${list.map(l => locCard(l, 'pk-sel')).join('')}</div>` : '<div class="muted">Niciun loc aici încă. Fă unul nou.</div>'}
    <button class="btn pri" data-act="pk-ok" ${sel ? '' : 'disabled'} style="position:sticky;bottom:16px">${sel ? 'Alege ' + esc(sel.code || sel.name) : 'Alege un loc'}</button>`;
}

function vLoc(id) {
  const l = loc(id); if (!l) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`;
  if (l.kind === 'car') return vCar(l);
  touchRecent(l.id);
  const items = S.items.filter(i => String(i.location_id) === String(l.id));
  const kids = S.locations.filter(x => String(x.parent_id) === String(l.id));
  const cond = l.conditions ? ' · ' + esc(l.conditions) : '';
  return `<div class="row">${backBtn()}<div class="muted small grow">${esc(pathOf(l.parent_id))}</div>${statusPill()}</div>
    <div class="row">${codeBadge(l, true)}<div class="col" style="gap:2px"><h1 style="font-size:22px">${esc(placeTitle(l))}</h1>
      <span class="muted small">${KIND[l.kind]}${l.size ? ' · mărime ' + esc(l.size) : ''} · ${items.length} obiecte${l.full ? ' · <b>plină</b>' : ''}${cond}${l.season ? ' · de sezon: ' + esc(l.season) : ''}${l.level ? ' · nivelul ' + esc(l.level) : ''}</span>${ownerBadge(l) ? `<span>${ownerBadge(l)}</span>` : ''}</div></div>
    ${l.code || kids.some(k => k.kind === 'box') ? `<div class="grid2">${l.code ? `<button class="btn" data-act="l-print" data-id="${esc(l.id)}">${I.print} Tipărește eticheta</button>` : ''}${kids.length ? `<a class="btn" href="#view3d/${esc(l.id)}">${I.cube} Vedere 3D</a>` : ''}</div>` : ''}
    ${l.trip_to ? `<div class="small">Pe lista de drum: du în <b>${esc(pathOf(l.trip_to))}</b></div>` : ''}
    ${l.photo ? `<img class="big-photo" src="photos/${esc(l.photo)}" alt="">` : ''}
    ${kids.length ? `<h2>Conține</h2>${kids.map(k => locCard(k)).join('')}` : ''}
    ${items.length ? `<h2>Obiecte</h2><div class="cards">${items.map(it => itemCard(it)).join('')}</div>` : '<div class="muted">Niciun obiect încă.</div>'}
    <div class="grid2">
      <button class="btn pri" data-act="l-add" data-id="${esc(l.id)}">+ Adaugă cu poză</button>
      <button class="btn pri" data-act="l-voice" data-id="${esc(l.id)}">+ Adaugă vocal</button>
      <button class="btn" data-act="l-scanbox" data-id="${esc(l.id)}">Verifică cu o poză</button>
      <button class="btn" data-act="l-film" data-id="${esc(l.id)}">Filmează</button>
      <button class="btn" data-act="l-full" data-id="${esc(l.id)}">${l.full ? 'Mai are loc' : 'Marchează plină'}</button>
      <button class="btn" data-act="l-move" data-id="${esc(l.id)}">Mută</button>
      ${l.kind === 'site' ? '' : l.trip_to ? `<button class="btn" data-act="trip-rm" data-k="loc" data-id="${esc(l.id)}">Scoate de pe lista de drum</button>` : `<button class="btn" data-act="l-trip" data-id="${esc(l.id)}">Pe lista de drum</button>`}
      <a class="btn" href="#place/${esc(l.id)}">Editează</a>
      <button class="btn" data-act="l-child" data-id="${esc(l.id)}">+ Loc în interior</button>
      <button class="btn" data-act="l-photo" data-id="${esc(l.id)}">Poză la loc</button>
      ${l.code ? `<a class="btn" href="${esc(pageUrl('labels', { ids: l.id }))}" target="_blank">Etichetă pe foaie A4</a>` : ''}
      ${'NDEFReader' in window ? `<button class="btn" data-act="l-nfc" data-id="${esc(l.id)}">${l.nfc ? 'NFC legat ✓' : 'Leagă un tag NFC'}</button>` : ''}
    </div>`;
}

// main photo + the extra ones; tap one to see it large, the buttons under it act on the one shown
function gallery(it) {
  const list = [...(it.photo ? [{ id: 0, file: it.photo, thumb: it.thumb }] : it._thumb ? [{ id: -1, url: it._thumb }] : []),
    ...(it.photos || []), ...(it._photos || []).map(u => ({ id: -1, url: u }))];
  const cur = Math.min(S.galIdx?.[it.id] || 0, Math.max(0, list.length - 1)), sel = list[cur];
  const src = p => p.url || 'photos/' + p.file, small = p => p.url || 'photos/' + (p.thumb || p.file);
  const real = !String(it.id).startsWith('tmp-');
  return `<div class="gal">${sel ? `<img class="big-photo" src="${esc(src(sel))}" alt="Poza ${cur + 1} din ${list.length}">` : ''}
    ${list.length > 1 ? `<div class="gal-row">${list.map((p, i) => `<button class="gal-t ${i === cur ? 'on' : ''}" data-act="gal" data-id="${esc(it.id)}" data-i="${i}" aria-label="Poza ${i + 1}"><img src="${esc(small(p))}" alt=""></button>`).join('')}</div>` : ''}
    <div class="row" style="flex-wrap:wrap;gap:8px"><button class="chip" data-act="i-photo" data-id="${esc(it.id)}">${list.length ? '+ Încă o poză' : '+ Poză'}</button>
    ${sel && sel.id > 0 && real ? `<button class="chip" data-act="i-photo-main" data-id="${esc(it.id)}" data-pid="${sel.id}">Fă-o principală</button>` : ''}
    ${sel && sel.id >= 0 && real ? `<button class="chip" data-act="i-photo-del" data-id="${esc(it.id)}" data-pid="${sel.id}">Șterge poza</button>` : ''}
    ${list.length > 1 ? `<span class="muted small">${list.length} poze</span>` : ''}</div></div>`;
}
// the photos of an item page change without redrawing its form, so nothing typed there is lost
function paintGallery(id) {
  const g = document.querySelector('#view .gal'), it = S.items.find(x => String(x.id) === String(id));
  if (g && it && location.hash.startsWith('#item/')) g.outerHTML = gallery(it); else render();
}
function vItem(id) {
  const it = S.items.find(i => String(i.id) === String(id)); if (!it) return `<div class="row">${backBtn()}<h2>Obiectul nu există</h2></div>`;
  const l = loc(it.location_id);
  const sibs = it.set_name ? S.items.filter(x => x.set_name === it.set_name && String(x.id) !== String(it.id)) : [];
  return `<div class="row">${backBtn(l ? '#loc/' + l.id : '#')}<div class="grow"></div>${statusPill()}</div>
    ${gallery(it)}
    <label class="f">Nume<input id="i-name" value="${esc(it.name)}"></label>
    <div class="row"><label class="f grow">Descriere<input id="i-desc" value="${esc(it.description || '')}"></label><label class="f" style="width:80px">Buc.<input id="i-qty" type="number" min="1" value="${it.qty || 1}"></label></div>
    <label class="f">Cuvinte de căutare (română, germană…)<input id="i-tags" value="${esc(it.tags || '')}"></label>
    <label class="f">Set (lucruri care merg împreună)<input id="i-set" value="${esc(it.set_name || '')}" placeholder="ex. Bormașină Bosch 18V"></label>
    <label class="f">De ținut minte<span class="row" style="gap:6px"><textarea id="i-note" rows="2" class="grow" placeholder="ex. acumulatorul ține puțin, de cumpărat burghie de 6">${esc(it.note || '')}</textarea>${SR ? `<button class="back" data-act="dictate" data-for="i-note" aria-label="Spune nota">${I.mic}</button>` : ''}</span></label>
    ${detailsBox(it, 'i')}
    <label class="f">Cod de bare (EAN)<span class="row" style="gap:6px"><input id="i-ean" class="grow" inputmode="numeric" value="${esc(it.ean || '')}" placeholder="de pe cutia produsului"><button class="back" data-act="i-ean-scan" aria-label="Scanează codul de bare">${I.cam}</button></span></label>
    <details class="f" ${it.price || it.bought || it.receipt || it._receipt ? 'open' : ''}><summary class="label" style="cursor:pointer">Bon, preț și garanție</summary>
      ${it.receipt ? `<a href="photos/${esc(it.receipt)}" target="_blank" class="small" style="color:var(--acc)">Vezi poza bonului</a>` : it._receipt ? '<div class="muted small">Bonul se trimite…</div>' : ''}
      <div class="row"><label class="f grow">Cumpărat pe<input id="i-bought" type="date" value="${esc(it.bought || '')}"></label><label class="f" style="width:110px">Preț (€)<input id="i-price" type="number" step="0.01" min="0" value="${it.price ?? ''}"></label></div>
      <div class="row"><label class="f grow">Magazin<input id="i-shop" value="${esc(it.shop || '')}"></label><label class="f grow">Garanție până pe<input id="i-warranty" type="date" value="${esc(it.warranty_until || '')}"></label></div>
      <button class="btn" data-act="i-receipt" data-id="${esc(it.id)}">${it.receipt ? 'Altă poză la bon' : 'Fotografiază bonul (AI-ul citește data și prețul)'}</button>
    </details>
    <button class="btn" data-act="i-savetext" data-id="${esc(it.id)}">Salvează</button>
    <div class="label">Unde e</div>
    ${l ? locCard(l) : '<div class="muted">Fără loc</div>'}
    ${it.out_note ? `<div class="out">Scos · ${esc(it.out_note)}</div>` : ''}
    ${it.trip_to ? `<div class="row"><div class="grow small">Pe lista de drum: du în <b>${esc(pathOf(it.trip_to))}</b></div><button class="chip" data-act="trip-rm" data-k="item" data-id="${esc(it.id)}">Scoate</button></div>` : ''}
    <div class="grid2">
      <button class="btn" data-act="i-move" data-id="${esc(it.id)}">Mută</button>
      ${it.trip_to ? '' : `<button class="btn" data-act="i-trip" data-id="${esc(it.id)}">Pe lista de drum</button>`}
      <button class="btn ${it.out_note ? 'pri' : ''}" data-act="i-out" data-id="${esc(it.id)}">${it.out_note ? 'L-am pus înapoi' : 'Am scos-o'}</button>
      <button class="btn danger" data-act="i-del" data-id="${esc(it.id)}">Șterge</button>
    </div>
    ${sibs.length ? `<div class="label">Din același set: ${esc(it.set_name)}</div>${sibs.map(it => itemCard(it)).join('')}` : ''}`;
}

// ---------------- cars: TÜV, oil, km, tires ----------------
function oilNext(x) {
  if (!x.oil_date && x.oil_km == null) return '';
  const km = x.oil_km != null ? fmtKm(+x.oil_km + (+x.oil_every_km || 15000)) : '';
  const d = x.oil_date ? fmtDate(addMonths(x.oil_date, +x.oil_every_months || 12)) : '';
  return [km && 'la ' + km, d && (km ? 'sau ' : '') + 'până pe ' + d].filter(Boolean).join(' ');
}
const tireSets = c => S.items.filter(i => i.kind === 'roti' && String(i.extra?.car) === String(c.id));
function carLines(c, links) {
  const x = c.extra || {}; const sets = tireSets(c);
  const on = sets.filter(s => String(s.location_id) === String(c.id)), off = sets.filter(s => String(s.location_id) !== String(c.id));
  const tire = s => links ? `<a href="#item/${esc(s.id)}" style="color:inherit">${esc(s.name)}</a>` : esc(s.name);  // no links inside a card link
  return [
    ['TÜV', x.tuv ? 'până la sfârșitul lui ' + fmtMonth(x.tuv) : '<span class="muted">necompletat</span>'],
    ['Ulei', oilNext(x) ? 'următorul ' + oilNext(x) : '<span class="muted">necompletat</span>'],
    ['Km', x.km ? fmtKm(x.km) + (x.km_date ? ` <span class="muted">(${fmtDate(x.km_date)})</span>` : '') : '<span class="muted">necompletat</span>'],
    ...(x.deadlines || []).map(d => [esc(d.name), 'până pe ' + fmtDate(d.due)]),
    ['Roți', sets.length ? [on.length ? 'pe mașină: ' + on.map(tire).join(', ') : '', ...off.map(s => tire(s) + ` <span class="muted">în ${esc(pathOf(s.location_id) || 'fără loc')}</span>`)].filter(Boolean).join('<br>') : '<span class="muted">niciun set adăugat</span>'],
  ].map(([k, v]) => `<span class="muted small">${k}</span><span class="small">${v}</span>`).join('');
}
function vCars() {
  const cs = cars();
  return `<div class="row">${backBtn()}<h2 class="grow">Mașini și roți</h2>${statusPill()}</div>
    ${cs.map(c => `<a class="card" href="#loc/${esc(c.id)}" style="text-decoration:none;align-items:flex-start"><div class="thumb">${I.car}</div>
      <div class="col grow" style="gap:4px"><b>${esc(carName(c))}</b><div class="kv">${carLines(c)}</div></div></a>`).join('') || '<div class="muted">Nicio mașină încă. Adaugi mașina, apoi termenele (TÜV, ulei) și seturile de roți.</div>'}
    <a class="btn pri" href="#car-edit/new">+ Mașină</a>`;
}
function vCar(c) {
  const items = S.items.filter(i => String(i.location_id) === String(c.id) && i.kind !== 'roti');
  const rs = (S.reminders || []).filter(r => r.link === '#loc/' + c.id);
  return `<div class="row">${backBtn('#cars')}<div class="grow"></div>${statusPill()}</div>
    <div class="row"><div class="thumb">${I.car}</div><div class="col" style="gap:2px"><h1 style="font-size:22px">${esc(c.name)}</h1>
      <span class="muted small">${esc(c.extra?.plate || 'Mașină')}</span></div></div>
    ${rs.map(r => remCard({ ...r, title: r.title.replace(' · ' + carName(c), '') })).join('')}
    <div class="card kv" style="cursor:default">${carLines(c, true)}</div>
    <div class="grid2">
      <button class="btn pri" data-act="car-km" data-id="${esc(c.id)}">Km acum</button>
      <button class="btn" data-act="car-oil" data-id="${esc(c.id)}">Schimb de ulei făcut</button>
      <button class="btn" data-act="car-tuv" data-id="${esc(c.id)}">TÜV făcut</button>
      <button class="btn" data-act="car-swap" data-id="${esc(c.id)}">Am schimbat roțile</button>
      <button class="btn" data-act="car-tires" data-id="${esc(c.id)}">+ Set de roți</button>
      <a class="btn" href="#car-edit/${esc(c.id)}">Editează, alte termene</a>
    </div>
    <h2>În mașină</h2>
    ${items.map(it => itemCard(it)).join('') || '<div class="muted small">Nimic încă. Trusa, triunghiul, vesta, lanțurile: cu poză, și știi și când expiră trusa.</div>'}
    <div class="grid2"><button class="btn" data-act="l-add" data-id="${esc(c.id)}">+ Cu poză</button><button class="btn" data-act="l-voice" data-id="${esc(c.id)}">+ Vocal</button></div>`;
}
function vCarEdit(id) {
  const c = id === 'new' ? null : loc(id);
  if (!S.carDraft || S.carDraft.id !== id) S.carDraft = { id, name: c?.name || '', extra: JSON.parse(JSON.stringify(c?.extra || {})) };
  const d = S.carDraft, x = d.extra;
  const inp = (k, label, type = 'text', ph = '', extra = '') => `<label class="f">${label}<input data-car="${k}" type="${type}" value="${esc(x[k] ?? '')}" placeholder="${esc(ph)}" ${extra}></label>`;
  return `<div class="row">${backBtn(c ? '#loc/' + c.id : '#cars')}<h2 class="grow">${c ? 'Editează mașina' : 'Mașină nouă'}</h2></div>
    <label class="f">Nume<input id="car-name" value="${esc(d.name)}" placeholder="ex. Dacia Duster"></label>
    <div class="kf">${inp('plate', 'Număr de înmatriculare', 'text', 'ERH-AB 123')}${inp('tuv', 'TÜV valabil până în', 'month')}</div>
    <div class="label">Ultimul schimb de ulei</div>
    <div class="kf">${inp('oil_date', 'Data', 'date')}${inp('oil_km', 'La km', 'number', '', 'inputmode="numeric"')}</div>
    <div class="kf">${inp('oil_every_km', 'Din câți în câți km', 'number', '15000', 'inputmode="numeric"')}${inp('oil_every_months', 'Sau din câte în câte luni', 'number', '12', 'inputmode="numeric"')}</div>
    <div class="kf">${inp('km', 'Km acum', 'number', '', 'inputmode="numeric"')}<div class="muted small" style="align-self:end;padding-bottom:12px">Cu km notați din când în când, aplicația estimează când vine schimbul de ulei.</div></div>
    <div class="label">Alte termene (asigurare, rovinietă, ITP, revizie)</div>
    ${(x.deadlines || []).map((dl, i) => `<div class="row"><input class="grow dl" data-dl="${i}" data-f="name" value="${esc(dl.name)}" placeholder="ex. Rovinietă" aria-label="Termen"><input class="dl" type="date" data-dl="${i}" data-f="due" value="${esc(dl.due)}" aria-label="Până pe"><button class="chip" data-act="car-dl-rm" data-i="${i}">Șterge</button></div>`).join('')}
    <button class="chip" data-act="car-dl-add" style="align-self:flex-start">+ Termen</button>
    <button class="btn pri" data-act="car-save">Salvează</button>
    ${c ? `<button class="btn danger" data-act="car-del" data-id="${esc(c.id)}">Șterge mașina</button>` : ''}`;
}
function readCarForm() {
  const d = S.carDraft; if (!d) return;
  d.name = $('#car-name')?.value.trim() ?? d.name;
  document.querySelectorAll('[data-car]').forEach(el => { const k = el.dataset.car; if (el.value === '') delete d.extra[k]; else d.extra[k] = el.type === 'number' ? +el.value : el.value.trim(); });
  document.querySelectorAll('[data-dl]').forEach(el => { (d.extra.deadlines[+el.dataset.dl] ||= {})[el.dataset.f] = el.value; });
}
function parseMonth(v) {
  v = (v || '').trim(); let m = v.match(/^(\d{4})-(\d{1,2})$/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = v.match(/^(\d{1,2})\s*[./ -]\s*(\d{4})$/); return m && +m[1] >= 1 && +m[1] <= 12 ? `${m[2]}-${m[1].padStart(2, '0')}` : null;
}
async function carKm(c, km) {
  const x = { ...(c.extra || {}) }; const t = todayIso();
  x.km = km; x.km_date = t; x.km_log = [...(x.km_log || []).filter(p => p[0] !== t), [t, km]].slice(-24);
  return x;
}
async function swapTires(c) {
  const sets = tireSets(c);
  const on = sets.filter(s => String(s.location_id) === String(c.id)), off = sets.filter(s => String(s.location_id) !== String(c.id));
  if (!off.length) return toast(sets.length ? 'Nu e niciun set depozitat pentru mașina asta' : 'Adaugă întâi seturile de roți („+ Set de roți”)', 4000);
  const m = new Date().getMonth() + 1; const want = m >= 8 || m <= 2 ? 'iarna' : 'vara';
  const put = off.find(s => s.extra?.season === want) || off.find(s => s.extra?.season === 'all') || off[0];
  const store = put.location_id;
  for (const s of on) {
    const t = await ask(`Ce profil au „${s.name}”, pe care le dai jos? (mm; gol dacă nu știi)`, s.extra?.tread ?? '', { num: true }); if (t === null) return;
    const extra = { ...(s.extra || {}) }; if (t.trim()) extra.tread = +t.replace(',', '.');
    await enqueue({ t: 'patch', id: s.id, data: { location_id: store, extra } });
  }
  await enqueue({ t: 'patch', id: put.id, data: { location_id: c.id } });
  toast(`Pe mașină: ${put.name}.${on.length ? ' ' + on.map(s => s.name).join(', ') + ' → ' + (pathOf(store) || 'fără loc') : ''}`, 5000);
}

// ---------------- reminders on the phone ----------------
function vNotify() {
  const n = S.notify; const head = `<div class="row">${backBtn()}<h2 class="grow">Mementouri pe telefon</h2>${statusPill()}</div>`;
  if (!S.online) return head + '<div class="muted">Fără semnal acum. Setarea se face cu net.</div>';
  if (!n) { loadNotify(); return head + spinner('Caut telefoanele din Home Assistant…'); }
  if (!n.available) return head + `<div class="muted">${n.error ? 'Home Assistant nu răspunde: ' + esc(n.error) : 'Merge când aplicația rulează în Home Assistant.'}</div>`;
  if (!n.phones.length) return head + '<div class="muted">Niciun telefon cu aplicația Home Assistant. Instalează aplicația Home Assistant pe telefon și conectează-te; apoi revino aici.</div>';
  return head + `<div class="muted small">Prin aplicația Home Assistant de pe telefon, în fiecare zi la ${n.hour}:00 și doar când e ceva nou:
      cu o lună înainte și în ziua termenului (TÜV, ulei, alte termene ale mașinii, lucruri care expiră), la începutul sezonului de roți și când ceva sensibil la îngheț stă în frig. Nimic pe boxe.</div>
    <div class="list">${n.phones.map(p => `<label style="cursor:pointer"><input type="checkbox" data-act="nt-chk" value="${esc(p.service)}" ${n.targets.includes(p.service) ? 'checked' : ''}><span class="grow">${esc(p.label)}${p.person ? ` <span class="muted small">· ${esc(p.person)}</span>` : ''}</span></label>`).join('')}</div>
    <div class="grid2"><button class="btn" data-act="nt-test">Trimite un test</button><button class="btn pri" data-act="nt-save">Salvează</button></div>
    <div class="label">Acum în listă</div>${(S.reminders || []).map(remCard).join('') || '<div class="muted small">Nimic de făcut.</div>'}`;
}

function vPlaces() {
  const tree = (pid, depth) => S.locations.filter(l => String(l.parent_id) === String(pid) && l.kind !== 'site')
    .map(l => `<div style="margin-left:${depth * 14}px">${locCard(l)}</div>${tree(l.id, depth + 1)}`).join('');
  return `<div class="row">${backBtn()}<h2 class="grow">Locuri și cutii</h2><button class="btn" data-act="print-blank" style="height:44px">${I.print} Etichete</button></div>
    ${sites().map(s => `<div class="row" style="margin-top:8px;flex-wrap:wrap"><div class="col grow" style="gap:0"><h2>${esc(s.name)}</h2><span class="muted small">${esc(s.conditions || 'condiții normale')}</span></div><a class="chip" href="#view3d/${esc(s.id)}" style="text-decoration:none">${I.cube} 3D</a><a class="chip" href="#place/${esc(s.id)}" style="text-decoration:none">Condiții</a><button class="chip" data-act="l-child" data-id="${s.id}">+ Adaugă</button></div>${tree(s.id, 0) || '<div class="muted small">Gol.</div>'}`).join('')}
    <div class="row" style="margin-top:8px"><h2 class="grow">Mașini</h2><a class="chip" href="#car-edit/new" style="text-decoration:none">+ Mașină</a></div>
    ${cars().length ? `<div class="cards">${cars().map(c => locCard(c)).join('')}</div>` : '<div class="muted small">Nicio mașină.</div>'}
    <button class="btn" data-act="newsite">+ Locație nouă (ex. garaj)</button>
    <div class="grid2"><a class="btn" href="${esc(pageUrl('labels'))}" target="_blank">Etichete pe foi A4</a><a class="btn" href="${esc(pageUrl('insurance'))}" target="_blank">Listă pentru asigurare</a></div>`;
}

function vTrip() {
  const es = tripEntries();
  const head = `<div class="row">${backBtn()}<h2 class="grow">Listă de drum</h2>${statusPill()}</div>`;
  if (!es.length) return head + '<div class="muted">Nimic pe listă. În pagina unei cutii sau a unui obiect alegi „Pe lista de drum”.</div>';
  const groups = {};
  es.forEach(e => { const fs = siteOf(e.from), ts = siteOf(e.to); const k = (fs?.id ?? '-') + '>' + (ts?.id ?? '-'); (groups[k] ||= { fs, ts, list: [] }).list.push(e); });
  const here = g => String(g.fs?.id) === String(S.site);
  const ordered = Object.values(groups).sort((a, b) => here(b) - here(a));
  return head + `<div class="muted small">Bifezi ce ai luat: se mută singur la destinație, și fără semnal.</div>` + ordered.map(g =>
    `<h2>${esc(g.fs?.name || 'Fără loc')} → ${esc(g.ts?.name || '?')}</h2>` + g.list.map(e => `<div class="card" style="cursor:default">
      <input type="checkbox" data-act="trip-done" data-k="${e.k}" data-id="${esc(e.id)}" aria-label="Luat" style="width:26px;height:26px;accent-color:var(--acc);flex-shrink:0">
      ${e.k === 'loc' ? `<div class="thumb">${I.box}</div>` : e.thumb ? `<img class="thumb" src="${esc(e.thumb)}" alt="">` : `<div class="thumb">${I.box}</div>`}
      <div class="col grow" style="gap:2px"><a href="#${e.k === 'loc' ? 'loc' : 'item'}/${esc(e.id)}" style="color:inherit;text-decoration:none">${e.k === 'loc' ? codeBadge(e.l) + ' ' : ''}<b>${esc(e.name)}</b></a>
      <span class="muted small">acum: ${esc(pathOf(e.from) || 'fără loc')}</span><span class="small">du în: ${esc(pathOf(e.to))}</span></div>
      <button class="chip" data-act="trip-rm" data-k="${e.k}" data-id="${esc(e.id)}">Scoate</button></div>`).join('')).join('');
}

// ---------------- phone address (Tailscale) ----------------
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const onTailnet = () => location.hostname.endsWith('.ts.net');
let phoneTimer = null;
async function loadPhone() {
  try { S.phone = await api('api/phone'); } catch (e) { S.phone = { enabled: true, state: 'error', error: e.message || 'Nu pot citi starea.' }; }
  if (location.hash === '#phone') render();
}
function vPhone() {
  const p = S.phone;
  const head = `<div class="row">${backBtn()}<h2 class="grow">Pe telefon, și fără semnal</h2></div>`;
  if (!p) { loadPhone(); return head + spinner('Verific…'); }
  const step = (n, done, title, body = '') => `<div class="card" style="align-items:flex-start;cursor:default"><b style="min-width:24px;color:${done ? 'var(--acc)' : 'inherit'}">${done ? '✓' : n + '.'}</b><div class="col grow" style="gap:8px"><b>${title}</b>${body}</div></div>`;
  let html = head;
  if (onTailnet()) html += `<div class="sugg"><b>Ești pe adresa pentru telefon.</b><div class="small">${standalone() ? 'Aplicația e instalată și merge și fără semnal.' : 'În Chrome: meniul ⋮, apoi „Instalează aplicația” (sau „Adaugă pe ecranul de pornire”).'}</div></div>`;
  if (!p.enabled) return html + `<div class="muted">Accesul de pe telefon e oprit. În Home Assistant: Setări › Aplicații › Inventar › Configurație, pornește „Acces de pe telefon”, apoi repornește aplicația.</div>`;
  const logged = ['https', 'ready'].includes(p.state);
  html += `<div class="muted small">Prin Home Assistant aplicația merge doar cu internet. Pentru Keller și hală, telefonul primește o adresă proprie, privată, prin Tailscale (îl ai deja). Se face o singură dată:</div>`;
  html += step(1, logged, 'Conectează aplicația la Tailscale', logged ? '' : p.login_url
    ? `<a class="btn pri" href="${esc(p.login_url)}" target="_blank" rel="noopener">Deschide linkul de conectare</a><span class="muted small">Te loghezi în contul tău Tailscale și apeși „Connect”. Apare un dispozitiv nou, „inventar”.</span>`
    : spinner('Pregătesc linkul…'));
  html += step(2, p.state === 'ready', 'Permite HTTPS în Tailscale', p.state !== 'https' ? '' : p.https_url
    ? `<a class="btn pri" href="${esc(p.https_url)}" target="_blank" rel="noopener">Permite HTTPS (un clic)</a><span class="muted small">Așa telefonul are voie să folosească aparatul foto și să păstreze aplicația offline.</span>`
    : `<span class="muted small">În consola Tailscale, pagina DNS: pornește MagicDNS și „HTTPS Certificates”. ${esc(p.error || '')}</span>`);
  html += step(3, false, 'Deschide pe telefon', p.state !== 'ready' ? '' :
    `<span class="small">Pornește Tailscale pe telefon, apoi scanează codul sau deschide adresa:</span>
     <a href="${esc(p.url)}" target="_blank" rel="noopener" style="word-break:break-all;color:var(--acc);font-weight:600">${esc(p.url)}</a>
     <img src="api/qr.svg?d=${encodeURIComponent(p.url)}" alt="Cod QR cu adresa" style="width:200px;height:200px;align-self:center">
     <span class="muted small">În Chrome: meniul ⋮ › „Instalează aplicația”. De atunci merge și fără semnal, iar ce adaugi offline se trimite singur când revine netul.</span>`);
  if (p.state === 'error' && p.error) html += `<div class="muted small">Eroare: ${esc(p.error)}</div>`;
  return html;
}

// ---------------- a place: box, shelf, cupboard, room, location (one form for new and edit) ----------------
const SEASONS = [['', 'după nume'], ['craciun', 'Crăciun'], ['paste', 'Paște'], ['iarna', 'iarnă'], ['vara', 'vară'], ['gradina', 'grădină'], ['camping', 'camping'], ['scoala', 'școală'], ['halloween', 'Halloween'], ['petrecere', 'petrecere']];
const PLACE_KINDS = [['box', 'Cutie'], ['shelf', 'Raft'], ['cupboard', 'Dulap'], ['room', 'Cameră']];
const containers = () => S.locations.filter(l => ['site', 'room', 'cupboard', 'shelf'].includes(l.kind));
const draftOf = l => ({ id: l.id, kind: l.kind, name: l.kind === 'box' ? (l.theme || l.name) : l.name, code: l.code || '', size: l.size || 'M', parent_id: l.parent_id,
  profile: l.profile || '', seasonal: l.seasonal || '', conditions: l.conditions || '', level: l.level || '', pos: l.pos || '' });
function newPlace(parentId, presetTheme, after, back) {
  const p = loc(parentId) ? parentId : (S.site || sites()[0]?.id || null);
  S.placeDraft = { id: null, kind: 'box', name: presetTheme || '', code: nextCode(p), autoCode: true, size: 'M', parent_id: p, profile: '', seasonal: '', conditions: '', level: '', pos: '', after, back: back || location.hash || '#places' };
  if (location.hash === '#place/new') render(); else location.hash = '#place/new';
}
function vPlace(id) {
  if (id !== 'new' && (!S.placeDraft || String(S.placeDraft.id) !== String(id))) { const l = loc(id); if (!l) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`; S.placeDraft = draftOf(l); }
  const d = S.placeDraft; if (!d) { location.hash = '#places'; return ''; }
  const k = d.kind, isNew = !d.id;
  const opts = containers().filter(c => String(c.id) !== String(d.id) && !pathIds(c.id).includes(String(d.id)))
    .sort((a, b) => pathOf(a.id).localeCompare(pathOf(b.id)))
    .map(c => `<option value="${esc(c.id)}" ${String(c.id) === String(d.parent_id) ? 'selected' : ''}>${esc(pathOf(c.id))}</option>`).join('');
  const ph = { box: 'ex. Unelte electrice', shelf: 'ex. Raftul metalic', cupboard: 'ex. Dulapul din hol', room: 'ex. Dormitor', site: 'ex. Garaj' }[k];
  return `<div class="row">${backBtn(d.back || (isNew ? '#places' : '#loc/' + d.id))}<h2 class="grow">${isNew ? (k === 'site' ? 'Locație nouă' : 'Loc nou') : 'Editează: ' + esc(KIND[k] || 'loc').toLowerCase()}</h2></div>
    ${k === 'site' || k === 'car' ? '' : `<div class="seg" role="radiogroup" aria-label="Ce fel de loc">${PLACE_KINDS.map(([v, t]) => `<button class="${k === v ? 'on' : ''}" data-act="pf-kind" data-id="${v}" role="radio" aria-checked="${k === v}">${t}</button>`).join('')}</div>`}
    <label class="f">${k === 'box' ? 'Ce pui în ea (tema cutiei)' : k === 'site' ? 'Numele locației' : 'Nume'}<input id="pf-name" value="${esc(d.name)}" placeholder="${ph}" autocomplete="off"></label>
    ${k === 'site' ? `<label class="f">Litera pentru coduri${isNew ? '' : ' (nu se mai schimbă: e pe etichete)'}<input id="pf-code" maxlength="3" value="${esc(d.code)}" placeholder="ex. G" ${isNew ? '' : 'disabled'} style="text-transform:uppercase"></label>
      <label class="f">Condiții (ex. neîncălzit iarna, umed; gol dacă sunt normale)<input id="pf-cond" value="${esc(d.conditions)}"></label>`
    : `<label class="f">Unde ${k === 'box' ? 'stă' : 'este'}<select id="pf-parent">${opts}</select></label>
      ${k === 'box' ? `<div class="row" style="align-items:flex-end;flex-wrap:wrap"><label class="f grow">Codul de pe etichetă<input id="pf-code" value="${esc(d.code)}" style="text-transform:uppercase" autocomplete="off"></label>
        <div class="f"><span class="label">Mărime</span><div class="seg">${['S', 'M', 'L', 'XL'].map(z => `<button class="${d.size === z ? 'on' : ''}" data-act="pf-size" data-id="${z}">${z}</button>`).join('')}</div></div></div>`
      : `<label class="f">Cod (opțional, de ex. o etichetă pe interiorul ușii)<input id="pf-code" value="${esc(d.code)}" style="text-transform:uppercase" autocomplete="off"></label>`}
      ${k === 'box' || k === 'shelf' ? `<div class="kf"><label class="f">Pe ce nivel (de jos)<input id="pf-level" type="number" min="1" max="20" inputmode="numeric" value="${esc(d.level)}" placeholder="1 = jos"></label><label class="f">Al câtelea de la stânga<input id="pf-pos" type="number" min="1" max="30" inputmode="numeric" value="${esc(d.pos)}" placeholder="1 = primul"></label></div><div class="muted small">Pentru vederea 3D a raftului. Se poate lăsa gol.</div>` : ''}
      ${k === 'box' ? `<label class="f">De sezon<select id="pf-season">${SEASONS.map(([v, t]) => `<option value="${v}" ${d.seasonal === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`
      : `<label class="f">Condiții (ex. rece, umed; gol dacă sunt normale)<input id="pf-cond" value="${esc(d.conditions)}"></label>`}
      ${S.profiles.length ? `<div class="f"><span class="label">Al cui</span><div class="chips">${[['', 'Comun'], ...S.profiles.map(p => [p.id, p.name])].map(([v, t]) => `<button class="chip ${d.profile === v ? 'on' : ''}" data-act="pf-owner" data-id="${esc(v)}">${v ? I.lock + ' ' : ''}${esc(t)}</button>`).join('')}</div>
        <span class="muted small">Ce e comun vede toată familia. Un loc personal îl vede doar cel căruia îi aparține (și familia, dacă alege asta în Setări); tot ce e în el ține tot de el.</span></div>` : ''}`}
    <button class="btn pri" data-act="pf-save">${isNew ? (k === 'box' ? 'Creează cutia' : 'Creează') : 'Salvează'}</button>`;
}
function pathIds(id) { const out = []; const seen = new Set(); let l = loc(id); while (l && !seen.has(l.id)) { seen.add(l.id); out.push(String(l.id)); l = loc(l.parent_id); } return out; }
function readPlaceForm() {
  const d = S.placeDraft; if (!d) return;
  const v = id => document.getElementById(id);
  if (v('pf-name')) d.name = v('pf-name').value;
  if (v('pf-code') && !v('pf-code').disabled) d.code = v('pf-code').value.trim().toUpperCase();
  if (v('pf-parent')) { const np = v('pf-parent').value; if (String(np) !== String(d.parent_id) && d.autoCode && d.kind === 'box') d.code = nextCode(np); d.parent_id = np; }
  if (v('pf-level')) d.level = v('pf-level').value; if (v('pf-pos')) d.pos = v('pf-pos').value;
  if (v('pf-season')) d.seasonal = v('pf-season').value; if (v('pf-cond')) d.conditions = v('pf-cond').value;
}
async function savePlace() {
  readPlaceForm(); const d = S.placeDraft, k = d.kind, name = d.name.trim();
  if (!name) return toast(k === 'box' ? 'Scrie ce pui în cutie' : 'Scrie un nume');
  const data = { kind: k, name };
  if (k === 'site') { data.conditions = d.conditions.trim(); if (!d.id) data.code = (d.code || name[0]).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'X'; }
  else {
    data.code = d.code.trim().toUpperCase(); data.parent_id = d.parent_id || null; data.profile = d.profile || '';
    if (k === 'box') { data.theme = name; data.size = d.size || 'M'; data.seasonal = d.seasonal || ''; } else data.conditions = d.conditions.trim();
    if (k === 'box' || k === 'shelf') { data.level = d.level ? +d.level : null; data.pos = d.pos ? +d.pos : null; }
  }
  const clash = data.code && k !== 'site' && S.locations.find(x => (x.code || '').toUpperCase() === data.code && String(x.id) !== String(d.id));
  if (clash) return toast(`Codul ${data.code} e deja la ${placeTitle(clash)}`);
  let id = d.id; if (id) data.id = id; else { id = 'tmp-' + uid(); data.tmp_id = id; }
  const after = d.after; S.placeDraft = null;
  await enqueue({ t: 'loc', data });
  if (after) after(id); else location.hash = '#loc/' + id;
  if (!d.id && data.code && k === 'box') toastAction(`Cutia ${data.code} e gata`, 'Tipărește eticheta', () => printPlaces([id]));
}

// ---------------- labels on the label printer (print.js) ----------------
const labelOf = l => ({ code: l.code, title: placeTitle(l), sub: siteOf(l.id)?.name || '' });
function printPlaces(ids) {
  const ls = ids.map(loc).filter(l => l && l.code); if (!ls.length) return toast('Locul nu are cod');
  InvPrint.open(ls.map(labelOf), { sheet: () => pageUrl('labels', { ids: ls.map(l => l.id).filter(x => !String(x).startsWith('tmp-')).join(',') }) });
}
// fresh codes for boxes still to come: never used, and not printed before (they may be waiting in a drawer)
function blankLabels(siteId, n) {
  const st = loc(siteId); if (!st?.code) return [];
  const used = new Set(S.locations.map(l => (l.code || '').toUpperCase()));
  const from = +(localStorage.getItem('printed-' + st.code) || 0);
  const out = [];
  for (let i = from + 1; out.length < n && i < 10000; i++) { const c = `${st.code}-${String(i).padStart(2, '0')}`; if (!used.has(c)) out.push({ code: c, title: '', sub: st.name }); }
  return out;
}
function printBlank() {
  const ss = sites().filter(x => x.code); if (!ss.length) return toast('Adaugă întâi o locație');
  const done = ls => ls.forEach(l => { const [p, n] = l.code.split('-'); if (+n > +(localStorage.getItem('printed-' + p) || 0)) localStorage.setItem('printed-' + p, String(+n)); });
  InvPrint.open(null, { blank: { sites: ss, site: siteOf(S.site)?.id || ss[0].id, make: blankLabels }, done, sheet: ls => pageUrl('labels', { codes: ls.map(l => l.code).join(',') }) });
}

// ---------------- after adding by voice or barcode: a photo, the condition, parts, something to remember ----------------
function followUp(cids) {
  const ov = document.createElement('div'); ov.className = 'voice fu'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Detalii despre ce ai adăugat');
  let k = 0, cond = null, off = () => {};
  const cur = () => S.items.find(i => i.client_id === cids[k]);
  const close = () => { off(); ov.remove(); };
  const paint = () => {
    const it = cur(); if (!it) return close(); cond = null;
    const last = k + 1 >= cids.length;
    ov.innerHTML = `<div class="v-box">
      <div class="row"><b class="grow">Mai spui ceva despre „${esc(it.name)}”?</b>${cids.length > 1 ? `<span class="muted small">${k + 1} din ${cids.length}</span>` : ''}</div>
      <button class="btn" data-f="photo">${I.cam} ${nPhotos(it) ? `${nPhotos(it)} ${nPhotos(it) === 1 ? 'poză' : 'poze'} · încă una` : 'Fă o poză'}</button>
      <div class="f"><span class="label">În ce stare e</span><div class="chips">${S.conditions.map(([v, t]) => `<button class="chip ${(it.cond || '') === v ? 'on' : ''}" data-f="cond" data-v="${esc(v)}">${esc(t)}</button>`).join('')}</div></div>
      <label class="f">Piese sau accesorii, ca să le găsești împreună<span class="row" style="gap:6px"><input id="fu-parts" class="grow" placeholder="ex. încărcător, două acumulatori" autocomplete="off">${SR ? `<button class="back" data-f="dict" data-for="fu-parts" aria-label="Spune piesele">${I.mic}</button>` : ''}</span></label>
      <label class="f">De ținut minte data viitoare<span class="row" style="gap:6px"><input id="fu-note" class="grow" value="${esc(it.note || '')}" placeholder="ex. merge doar cu cablul scurt" autocomplete="off">${SR ? `<button class="back" data-f="dict" data-for="fu-note" aria-label="Spune nota">${I.mic}</button>` : ''}</span></label>
      <div class="grid2"><button class="btn" data-f="skip">${last ? 'Nu acum' : 'Sari peste'}</button><button class="btn pri" data-f="next">${last ? 'Gata' : 'Următorul'}</button></div></div>`;
  };
  const save = async () => {
    const it = cur(); if (!it) return;
    const parts = ov.querySelector('#fu-parts').value.trim(), note = ov.querySelector('#fu-note').value.trim(), patch = {};
    if (cond !== null && cond !== (it.cond || '')) patch.cond = cond;
    if (note !== (it.note || '')) patch.note = note;
    const th = parts ? parseThings(parts) : [];
    if (th.length) {
      patch.set_name = it.set_name || it.name;
      await enqueue({ t: 'bulk', data: { location_id: it.location_id, items: th.map(x => ({ client_id: uid(), name: x.name, qty: x.qty, tags: '', set_name: patch.set_name })) } });
    }
    if (Object.keys(patch).length) await enqueue({ t: 'patch', id: it.id, data: patch });
  };
  ov.addEventListener('click', async e => {
    const b = e.target.closest('[data-f]'), f = b?.dataset.f; if (!f) return;
    if (f === 'cond') { cond = b.dataset.v; ov.querySelectorAll('[data-f=cond]').forEach(x => x.classList.toggle('on', x === b)); }
    if (f === 'dict') dictate(ov.querySelector('#' + b.dataset.for), b);
    if (f === 'photo') {
      const it = cur(); const ph = await camera('photo', 'Fotografiază ' + it.name); if (!ph) return;
      const big = await shrink(ph, 1600), thumbUrl = await blobToDataUrl(await shrink(ph, 480, 0.7));
      const keep = [ov.querySelector('#fu-parts').value, ov.querySelector('#fu-note').value, cond];
      await enqueue({ t: 'iphoto', id: it.id, blob: big, thumbUrl }); paint();
      ov.querySelector('#fu-parts').value = keep[0]; ov.querySelector('#fu-note').value = keep[1]; cond = keep[2];
      if (cond !== null) ov.querySelectorAll('[data-f=cond]').forEach(x => x.classList.toggle('on', x.dataset.v === cond));
    }
    if (f === 'next' || f === 'skip') {
      if (f === 'next') await save();
      k++; if (k >= cids.length) { close(); if (f === 'next') toast('Notat'); } else paint();
    }
  });
  document.body.append(ov); paint(); off = onLeave(close);
}
// fills a field from the microphone (Chrome); elsewhere the keyboard's own microphone does it
function dictate(input, btn) {
  if (!input) return;
  if (!SR) return input.focus();
  const rec = new SR(); rec.lang = 'ro-RO'; rec.interimResults = true;
  const base = input.value.trim() ? input.value.trim() + ' ' : '';
  btn?.classList.add('rec');
  rec.onresult = e => { let t = ''; for (const r of e.results) t += r[0].transcript; input.value = base + t; input.dispatchEvent(new Event('input', { bubbles: true })); };
  rec.onend = () => btn?.classList.remove('rec');
  rec.onerror = () => { btn?.classList.remove('rec'); input.focus(); };
  try { rec.start(); } catch { btn?.classList.remove('rec'); input.focus(); }
}

// ---------------- a product's barcode: what it is, and whether it is already in the inventory ----------------
async function scanAny() {
  const raw = await camera('code', 'Îndreaptă camera spre eticheta cutiei sau spre codul de bare al produsului'); if (!raw) return;
  const digits = raw.replace(/\s+/g, '');
  if (/^\d{8,14}$/.test(digits)) { location.hash = '#product/' + digits; return; }
  const l = await scanCode(null, raw); if (l) location.hash = '#loc/' + l.id;
}
async function loadProduct(code) {
  S.product = { code, loading: S.online, data: null, name: null };
  if (S.online) {
    try { S.product.data = await api('api/barcode/' + code); }
    catch (e) { S.product.error = e.status ? e.message : 'Fără semnal: nu pot afla acum ce produs e. Îl poți adăuga cu numele tău.'; if (!e.status) setOnline(false); }
  } else S.product.error = 'Fără semnal: nu pot afla acum ce produs e. Îl poți adăuga cu numele tău.';
  S.product.loading = false;
  if (location.hash === '#product/' + code) render();
}
function vProduct(code) {
  const head = `<div class="row">${backBtn('#')}<h2 class="grow">Cod de bare</h2>${statusPill()}</div>`;
  if (!S.product || S.product.code !== code) { S.product = { code, loading: true }; setTimeout(() => loadProduct(code)); }
  const p = S.product, pr = p.data?.product;
  const mine = S.items.filter(i => i.ean === code);
  const extra = (p.data?.have || []).filter(h => !mine.some(i => String(i.id) === String(h.id)));
  return head + `<div class="card" style="cursor:default">${pr?.image ? `<img class="thumb" src="${esc(pr.image)}" alt="" referrerpolicy="no-referrer">` : `<div class="thumb">${I.box}</div>`}
      <div class="col grow" style="gap:2px"><b>${esc(pr?.name || (p.loading ? 'Caut produsul…' : 'Produs necunoscut'))}</b><span class="muted small">${esc([pr?.brand, code].filter(Boolean).join(' · '))}</span>${pr?.source ? `<span class="muted small">după ${esc(pr.source)}</span>` : ''}</div></div>
    ${p.loading ? spinner('Caut în bazele de produse…') : ''}${p.error ? `<div class="muted small">${esc(p.error)}</div>` : ''}
    ${mine.length || extra.length ? `<h2>Ai deja</h2>${mine.map(it => itemCard(it)).join('')}${extra.map(h => `<a class="card" href="#item/${esc(h.id)}" style="text-decoration:none"><b>${esc(h.name)}</b><span class="muted small">${esc(h.path || '')}</span></a>`).join('')}`
      : p.loading ? '' : '<div class="muted">Nu e încă în inventar.</div>'}
    <label class="f">Nume în inventar<input id="pr-name" value="${esc(p.name ?? pr?.name ?? '')}" placeholder="ex. Șurubelniță cu acumulator" autocomplete="off"></label>
    <div class="grid2"><button class="btn" data-act="pr-search">Caută în inventar</button><button class="btn pri" data-act="pr-add">${mine.length ? 'Mai adaug unul' : 'Adaugă în inventar'}</button></div>`;
}
function addProduct() {
  const p = S.product; if (!p) return;
  const name = ($('#pr-name')?.value || '').trim() || p.data?.product?.name; if (!name) return toast('Scrie numele produsului');
  p.name = name; const brand = p.data?.product?.brand || '';
  openPicker({ back: '#product/' + p.code, title: `Unde pui ${name}?`, allowSite: true, onOk: async lid => {
    const cid = uid();
    await enqueue({ t: 'item', data: { client_id: cid, name, qty: 1, tags: '', description: brand, ean: p.code, location_id: lid } });
    touchRecent(lid); S.product = null; location.hash = '#loc/' + lid;
    toast(`Am pus ${name} în ${loc(lid)?.code || loc(lid)?.name || ''}`); followUp([cid]);
  } });
}

// ---------------- 3D: a place with its shelves and boxes; turn it with a finger ----------------
const DIM = { S: [64, 42, 48], M: [84, 54, 62], L: [104, 68, 76], XL: [124, 82, 90] };   // width, height, depth in px
function descBoxes(id) { const out = []; S.locations.filter(x => String(x.parent_id) === String(id)).forEach(x => { if (x.kind === 'box') out.push(x); else if (x.kind !== 'car') out.push(...descBoxes(x.id)); }); return out; }
function shelfRows(boxes) {
  const byCode = (a, b) => (a.pos || 99) - (b.pos || 99) || String(a.code || a.name).localeCompare(String(b.code || b.name), 'ro', { numeric: true });
  const placed = boxes.filter(b => b.level), free = boxes.filter(b => !b.level).sort(byCode);
  const rows = {}; placed.forEach(b => (rows[b.level] ||= []).push(b));
  let lv = placed.length ? Math.max(...placed.map(b => +b.level)) + 1 : 1;
  for (let i = 0; i < free.length; i += 4) rows[lv++] = free.slice(i, i + 4);
  return Object.entries(rows).sort((a, b) => b[0] - a[0]).map(([level, bs]) => ({ level: +level, boxes: bs.sort(byCode) }));
}
function v3d(id) {
  const root = loc(id); if (!root) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`;
  const kids = S.locations.filter(x => String(x.parent_id) === String(root.id) && x.kind !== 'car');
  const units = [...kids.filter(x => x.kind !== 'box').map(u => ({ u, boxes: descBoxes(u.id) })).filter(g => g.boxes.length),
    ...(kids.some(x => x.kind === 'box') ? [{ u: root.kind === 'site' ? null : root, boxes: kids.filter(x => x.kind === 'box') }] : [])];
  const q = norm(S.q3d || '').trim();
  const hitIds = q ? new Set(S.items.filter(it => norm([it.name, it.tags, it.description].join(' ')).includes(q)).map(it => String(it.location_id))) : null;
  const cube = b => {
    const [w, h, d] = DIM[b.size] || DIM.M; const its = S.items.filter(i => String(i.location_id) === String(b.id));
    const hit = hitIds && (hitIds.has(String(b.id)) || norm([b.code, b.theme, b.name].join(' ')).includes(q));
    return `<a class="b3 k-${esc(siteOf(b.id)?.code || '')} ${hit ? 'hit' : hitIds ? 'dim' : ''} ${b.full ? 'full' : ''}" href="#loc/${esc(b.id)}" style="--w:${w}px;--h:${h}px;--d:${d}px" aria-label="${esc((b.code || '') + ' ' + placeTitle(b) + ', ' + its.length + ' obiecte')}">
      <span class="fc bk"></span><span class="fc lf"></span><span class="fc rt"></span>
      <span class="in">${its.filter(thumbSrc).slice(0, 3).map(i => `<img src="${esc(thumbSrc(i))}" alt="" loading="lazy">`).join('')}</span>
      <span class="fc fr"><b>${esc(b.code || '')}</b><small>${esc(placeTitle(b))}</small><i>${its.length}</i></span><span class="fc tp"></span></a>`;
  };
  const kindWord = u => u.kind === 'box' || norm(u.name).includes(norm(KIND[u.kind] || '-')) ? '' : ` <span>${esc((KIND[u.kind] || '').toLowerCase())}</span>`;
  const unit = g => `<div class="unit"><div class="u-name">${g.u ? esc(g.u.name) + kindWord(g.u) : 'Direct în ' + esc(root.name)}</div>
    ${shelfRows(g.boxes).map(r => `<div class="lvl"><div class="row3d">${r.boxes.map(cube).join('')}</div><div class="plank"><span>${r.level}</span></div></div>`).join('')}<div class="u-foot"></div></div>`;
  const rot = S.rot3d ?? -18;
  return `<div class="row">${backBtn('#loc/' + root.id)}<div class="col grow" style="gap:0"><h2>${esc(root.name)} în 3D</h2><span class="muted small">${matchMedia('(pointer: fine)').matches ? 'Trage cu mouse-ul ca să rotești. Un clic pe o cutie o deschide' : 'Trage cu degetul ca să rotești. Atinge o cutie ca s-o deschizi'}.</span></div></div>
    <div class="search">${I.search}<input id="q3d" type="search" placeholder="Ce cauți? Cutia se aprinde" value="${esc(S.q3d || '')}" autocomplete="off" aria-label="Caută în 3D"></div>
    ${units.length ? `<div class="scene" data-scene><div class="rig" style="--ry:${rot}deg">${units.map(unit).join('')}</div></div>
    <div class="row" style="justify-content:center"><button class="chip" data-act="r3d" data-id="-20" aria-label="Rotește la stânga">‹ Rotește</button><button class="chip" data-act="r3d" data-id="0" aria-label="Din față">Din față</button><button class="chip" data-act="r3d" data-id="20" aria-label="Rotește la dreapta">Rotește ›</button></div>
    ${hitIds ? `<div class="muted small" style="text-align:center">${hitIds.size ? 'S-au aprins cutiile în care e.' : 'Nu e în cutiile de aici.'}</div>` : ''}`
    : '<div class="muted">Încă nu sunt cutii aici. La fiecare cutie poți alege, la „Editează”, nivelul raftului și poziția.</div>'}`;
}
// turning the 3D view with a finger or the mouse; the click that ends a drag does not open the box under it
let spinEnd = 0;
function spin3d(e) {
  const sc = e.target.closest('[data-scene]'); if (!sc) return;
  const rig = sc.querySelector('.rig'); let x0 = e.clientX, r0 = S.rot3d ?? -18, moved = false;
  const mv = ev => { const dx = ev.clientX - x0; if (Math.abs(dx) > 6) moved = true; S.rot3d = Math.max(-60, Math.min(60, r0 + dx * 0.35)); rig.style.setProperty('--ry', S.rot3d + 'deg'); };
  const up = () => { ['pointermove', 'pointerup', 'pointercancel'].forEach((t, i) => removeEventListener(t, i ? up : mv)); if (moved) spinEnd = performance.now() + 120; };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
document.addEventListener('pointerdown', spin3d);
document.addEventListener('click', e => { if (spinEnd && performance.now() < spinEnd) { e.preventDefault(); e.stopPropagation(); } spinEnd = 0; }, true);

// ---------------- settings ----------------
function applyLook() {
  const h = document.documentElement, look = localStorage.getItem('look') || '3d', theme = localStorage.getItem('theme') || 'auto';
  h.classList.toggle('look-3d', look === '3d'); h.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0E1215' : '#0F6E61');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyLook);
function vSettings() {
  const look = localStorage.getItem('look') || '3d', theme = localStorage.getItem('theme') || 'auto', pc = InvPrint.cfg();
  const mine = S.ingress ? S.meProfile : S.profile, me = S.profiles.find(p => p.id === mine);
  const seg = (act, cur, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, t]) => `<button class="${cur === v ? 'on' : ''}" data-act="${act}" data-id="${v}" role="radio" aria-checked="${cur === v}">${t}</button>`).join('')}</div>`;
  return `<div class="row">${backBtn()}<h2 class="grow">Setări</h2>${statusPill()}</div>
    <div class="label">Aspect</div>${seg('look', look, [['3d', 'Modern 3D'], ['flat', 'Clasic']])}
    <div class="label">Culori</div>${seg('theme', theme, [['auto', 'Ca telefonul'], ['light', 'Luminos'], ['dark', 'Întunecat']])}
    <div class="label">Cine ești</div>
    ${S.ingress ? `<div class="small">Ești ${me ? '<b>' + esc(me.name) + '</b>' : 'conectat'} în Home Assistant: vezi ce e comun și locurile tale.</div>`
      : `<div class="chips">${S.profiles.map(p => `<button class="chip ${S.profile === p.id ? 'on' : ''}" data-act="who" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')}<button class="chip ${!S.profile ? 'on' : ''}" data-act="who" data-id="">Doar ce e comun</button></div>
        ${S.profiles.length ? '' : '<div class="muted small">Profilurile apar după ce fiecare deschide aplicația o dată din Home Assistant, cu contul lui.</div>'}`}
    ${me ? `<label class="chk"><input type="checkbox" data-act="share" ${me.share ? 'checked' : ''}><span>Familia vede și locurile mele</span></label>` : ''}
    <div class="label">Imprimanta de etichete</div>
    <div class="small">${pc.method ? esc(InvPrint.METHODS[pc.method]) + (pc.method !== 'a4' ? ' · ' + esc(InvPrint.SIZES[pc.size]?.name || '') : '') : 'Nealeasă încă: o alegi la prima etichetă.'}</div>
    <div class="grid2"><button class="btn" data-act="print-test">${I.print} Etichetă de probă</button><button class="btn" data-act="print-blank">Etichete noi, goale</button></div>
    <div class="label">Liste</div>
    <div class="grid2"><a class="btn" href="${esc(pageUrl('labels'))}" target="_blank">Etichete pe foi A4</a><a class="btn" href="${esc(pageUrl('insurance'))}" target="_blank">Listă pentru asigurare</a>
      <a class="btn" href="${esc(pageUrl('export.csv'))}" download>Tabel pentru Excel</a><a class="btn" href="#notify">Mementouri pe telefon</a></div>
    ${standalone() || onTailnet() ? '' : '<a class="btn" href="#phone">Pe telefon, și fără semnal</a>'}
    <div class="muted small" style="text-align:center">Inventar 1.1.0</div>`;
}

// A form with unsaved changes is not redrawn by updates from the background (sync, signal coming and going):
// they would put back the saved values over what was just typed or chosen. The next own action redraws it.
let dirty = null;
const FORM_VIEW = /^#(item\/|new$|car-edit\/|notify$|place\/|product\/)/;
['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
  if (e.target.matches?.('input,select,textarea') && e.target.closest('#view') && FORM_VIEW.test(location.hash)) dirty = location.hash;
}, true));
function bgRender() { if (dirty !== location.hash) render(); }
function render() {
  dirty = null;
  const h = location.hash; let html;
  if (h === '#phone' && !phoneTimer) phoneTimer = setInterval(() => { if (location.hash === '#phone') loadPhone(); else { clearInterval(phoneTimer); phoneTimer = null; } }, 4000);
  if (h.startsWith('#loc/')) html = vLoc(decodeURIComponent(h.slice(5)));
  else if (h.startsWith('#item/')) html = vItem(decodeURIComponent(h.slice(6)));
  else if (h === '#new') html = vNew();
  else if (h === '#pick') html = vPick();
  else if (h === '#scanres') html = vScanRes();
  else if (h === '#triage') html = vTriage();
  else if (h === '#plan') html = vPlan();
  else if (h === '#places') html = vPlaces();
  else if (h === '#phone') html = vPhone();
  else if (h === '#trip') html = vTrip();
  else if (h === '#cars') html = vCars();
  else if (h.startsWith('#car-edit/')) html = vCarEdit(decodeURIComponent(h.slice(10)));
  else if (h === '#notify') html = vNotify();
  else if (h === '#settings') html = vSettings();
  else if (h.startsWith('#place/')) html = vPlace(decodeURIComponent(h.slice(7)));
  else if (h.startsWith('#product/')) html = vProduct(decodeURIComponent(h.slice(9)));
  else if (h.startsWith('#view3d/')) html = v3d(decodeURIComponent(h.slice(8)));
  else html = vHome();
  const focus = document.activeElement; const fid = focus?.id || null; const fact = focus?.dataset?.act; const fi = focus?.dataset?.i; const fb = focus?.dataset?.b;
  const pos = focus?.selectionStart;
  $('#view').innerHTML = html;
  document.body.classList.toggle('wide', /^(#?$|#places$|#cars$|#trip$|#pick$|#loc\/|#view3d\/)/.test(h));   // lists: two columns on a PC
  $('#bar').style.display = ['#new', '#pick', '#scanres', '#triage', '#plan'].includes(h) || h.startsWith('#car-edit/') || h.startsWith('#place/') ? 'none' : '';
  // keep the cursor where it was while typing
  let el = null;
  if (fid) el = document.getElementById(fid);
  else if (fact) el = document.querySelector(`[data-act="${fact}"][data-i="${fi}"]${fb != null ? `[data-b="${fb}"]` : ''}`);
  if (el && el.tagName === 'INPUT' && el.type !== 'checkbox') { el.focus(); try { el.setSelectionRange(pos, pos); } catch { } }
}
// a new screen slides in (only when the screen changes, not on every redraw)
let enterT = null;
window.addEventListener('hashchange', () => {
  document.body.classList.add('enter'); clearTimeout(enterT); enterT = setTimeout(() => document.body.classList.remove('enter'), 600);
  render(); scrollTo(0, 0);
});

// ---------------- flows ----------------
const online = () => S.online && S.ai;
async function startAdd(target, preset) {
  const blob = await camera('photo', preset?.kind === 'roti' ? 'Fotografiază o roată, cu flancul (dimensiunea și DOT) la vedere' : 'Fotografiază obiectul'); if (!blob) return;
  const thumbUrl = await blobToDataUrl(await shrink(blob, 480, 0.7));
  S.pending = { blob, thumbUrl, name: '', qty: 1, target: target || null, loading: online(), suggestions: [], kind: '', extra: {}, ...(preset || {}) };
  if (!online()) offlineSuggest();
  location.hash = '#new'; render();
  if (online()) {
    try {
      const r = await aiIdentify(blob);
      if (preset?.extra && (!r.kind || r.kind === preset.kind)) r.extra = { ...(r.extra || {}), ...preset.extra };
      if (preset?.kind && !r.kind) r.kind = preset.kind;
      Object.assign(S.pending, r); S.pending.ai_top = r.suggestions?.[0]?.location_id || null;
    }
    catch (e) { S.pending.error = e.status ? 'AI: ' + e.message : 'Fără semnal: alege tu locul, AI-ul nu e disponibil acum.'; if (!e.status) setOnline(false); offlineSuggest(); }
    S.pending.loading = false; if (location.hash === '#new') render();
  }
}
function offlineSuggest() {
  // without AI: places in the current location, most recently used first
  const pool = S.locations.filter(l => l.kind !== 'site' && !l.full && (!S.site || String(siteOf(l.id)?.id) === String(S.site)));
  const rank = l => { const i = S.recent.findIndex(x => String(x) === String(l.id)); return i < 0 ? 99 : i; };
  S.pending.suggestions = pool.sort((a, b) => rank(a) - rank(b)).slice(0, 3).map(l => ({ location_id: l.id, reason: 'Folosită recent aici' }));
}
async function savePending() {
  const p = S.pending; const target = p.target || p.suggestions?.[0]?.location_id; if (!target) return;
  const name = $('#p-name').value.trim() || 'Obiect fără nume';
  const data = { client_id: uid(), name, description: $('#p-desc').value.trim(), qty: +$('#p-qty').value || 1, tags: p.tags || '', set_name: $('#p-set').value.trim(), location_id: target,
    kind: p.kind || '', extra: p.extra || {}, cond: p.cond || '', owner: p.owner || '', size: p.size || '', expires: p.expires || '',
    note: ($('#p-note')?.value || '').trim(), ean: String(p.ean || '').replace(/\D/g, '') };
  if (p.ai_top) data.suggested_location_id = p.ai_top;
  await enqueue({ t: 'item', data, blob: p.blob, thumbUrl: p.thumbUrl });
  touchRecent(target); S.pending = null; toast(`Salvat în ${loc(target)?.code || loc(target)?.name}`);
  location.hash = '#loc/' + target;
}
function openPicker(opts) { S.picker = { sel: null, ...opts }; location.hash = '#pick'; render(); }
async function createBox({ theme, size = 'M', parent_id = null, code = null }) {
  const tmp = 'tmp-' + uid();
  await enqueue({ t: 'loc', data: { tmp_id: tmp, kind: 'box', name: theme, theme, size, parent_id, code: code || nextCode(parent_id) } });
  return tmp;
}
const askSite = () => choose('În ce locație stă cutia nouă?', sites().map(s => [s.id, s.name]));
function nextCode(parentId) {
  const p = (siteOf(parentId) || {}).code || 'X'; let n = 0;
  S.locations.forEach(l => { const m = (l.code || '').match(new RegExp('^' + p + '-(\\d+)$')); if (m) n = Math.max(n, +m[1]); });
  return `${p}-${String(n + 1).padStart(2, '0')}`;
}
/* QR or typed code → a place. A pre-printed label that is not used yet becomes a new box: the form opens
   with the code filled in, and `after` gets the new box once it is saved. */
async function scanCode(after, raw) {
  const code = raw ?? await camera('qr', 'Îndreaptă camera spre eticheta QR'); if (!code) return null;
  const c = code.replace(/^INV:/i, '').trim().toUpperCase();
  const l = S.locations.find(x => (x.code || '').toUpperCase() === c || x.nfc === code);
  if (l) return l;
  const m = c.match(/^([A-Z]{1,3})-(\d{1,4})$/);
  const site = m && sites().find(s => (s.code || '').toUpperCase() === m[1]);
  if (!site) { toast('Cod necunoscut: ' + c); return null; }
  const fixed = `${m[1]}-${m[2].padStart(2, '0')}`;
  const back = location.hash || '#';
  newPlace(site.id, '', after || (id => { location.hash = '#loc/' + id; toast(`Cutia ${fixed} e creată. Poți face acum o poză la conținut.`); }), back);
  Object.assign(S.placeDraft, { code: fixed, autoCode: false });
  toast(`Etichetă nouă: ${fixed}. Spune ce pui în cutie.`); render();
  return null;
}
async function startFrames(locationId, mode) {
  const shots = mode === 'film' ? await camera('frames', 'Apasă butonul și mergi încet de-a lungul raftului, cu etichetele la vedere') : [await camera('photo', 'Fotografiază cutia deschisă sau prin capac')];
  if (!shots || !shots.length || !shots[0]) return;
  const blobs = await Promise.all(shots.map(f => shrink(f, 1024, 0.75)));
  const single = !!locationId;
  S.scan = { mode: single ? 'box' : 'shelf', boxes: single ? [{ location_id: locationId, seen: [], unseen: [], new: [], gone: {} }] : [], unassigned: [], unassignedLoc: null, loading: online() };
  location.hash = '#scanres'; render();
  if (!online()) {
    S.scan.error = 'Fără semnal: AI-ul nu poate citi acum. Scrie tu ce e nou, sau încearcă din nou când ai net.';
    if (!single) S.scan.unassigned = [{ name: '', qty: 1, on: true }];
    render(); return;
  }
  try {
    const r = await aiScan(blobs, locationId);
    S.scan.boxes = r.boxes.map(b => ({ ...b, new: b.new.map(x => ({ ...x, on: true })), gone: {} }));
    S.scan.unassigned = r.unassigned.map(x => ({ ...x, on: true }));
    if (!S.scan.boxes.length && !S.scan.unassigned.length) S.scan.error = 'N-am putut citi nimic. Încearcă mai aproape, cu etichetele la vedere.';
  } catch (e) { S.scan.error = e.message; if (!e.status) setOnline(false); }
  S.scan.loading = false; render();
}
async function saveScan() {
  const sc = S.scan; let added = 0, gone = 0;
  for (const b of sc.boxes) {
    let lid = b.location_id;
    const fresh = b.new.filter(x => x.on && x.name.trim());
    if (!lid && b.code && fresh.length) {
      const m = b.code.match(/^([A-Z]{1,3})-/); const site = m && sites().find(s => s.code === m[1]);
      lid = await createBox({ theme: 'Cutie ' + b.code, parent_id: site?.id || S.site, code: b.code });
    }
    if (lid && fresh.length) { await enqueue({ t: 'bulk', data: { location_id: lid, items: fresh.map(x => ({ client_id: uid(), name: x.name.trim(), qty: x.qty || 1, tags: x.tags || '' })) } }); added += fresh.length; }
    for (const id of Object.keys(b.gone).filter(k => b.gone[k])) { await enqueue({ t: 'patch', id, data: { out_note: 'lipsă la verificare ' + new Date().toLocaleDateString('ro-RO') } }); gone++; }
  }
  const un = sc.unassigned.filter(x => x.on && x.name.trim());
  if (un.length) {
    if (!sc.unassignedLoc) return toast('Alege unde sunt lucrurile fără cutie');
    await enqueue({ t: 'bulk', data: { location_id: sc.unassignedLoc, items: un.map(x => ({ client_id: uid(), name: x.name.trim(), qty: x.qty || 1, tags: x.tags || '' })) } }); added += un.length;
  }
  const single = sc.mode === 'box' && sc.boxes[0]?.location_id;
  S.scan = null; toast(`Am adăugat ${added}${gone ? ', am marcat ' + gone + ' ca scoase' : ''}`);
  location.hash = single ? '#loc/' + single : '#';
}
async function startTriage() {
  const blob = await camera('photo', 'Fotografiază toată grămada, să se vadă fiecare lucru'); if (!blob) return;
  const thumbUrl = await blobToDataUrl(await shrink(blob, 720, 0.7));
  S.triage = { thumbUrl, items: [], new_boxes: [], loading: online() };
  location.hash = '#triage'; render();
  if (!online()) { S.triage.error = 'Grămada are nevoie de semnal pentru AI. Fără semnal, adaugă lucrurile pe rând cu „Adaugă”.'; render(); return; }
  try {
    const r = await aiTriage([await shrink(blob, 1600, 0.85)]);
    S.triage.items = r.items.map(x => ({ ...x, on: true, ai_location_id: x.location_id }));
    S.triage.new_boxes = r.new_boxes;
    if (!S.triage.items.length) S.triage.error = 'N-am recunoscut nimic. Încearcă o poză mai de aproape, cu lucrurile întinse pe masă.';
  } catch (e) { S.triage.error = e.message; if (!e.status) setOnline(false); }
  S.triage.loading = false; render();
}
async function saveTriage() {
  const t = S.triage; const chosen = t.items.filter(x => x.on && x.name.trim());
  const made = {};
  for (const x of chosen) {
    if (!x.location_id) {
      const nb = t.new_boxes.find(b => String(b.key) === String(x.new_box)) || { theme: 'Diverse', size: 'M', parent_id: S.site };
      if (!made[x.new_box]) made[x.new_box] = await createBox({ theme: nb.theme, size: nb.size || 'M', parent_id: nb.parent_id || S.site });
      x.location_id = made[x.new_box];
    }
  }
  await enqueue({ t: 'bulk', data: { items: chosen.map(x => ({ client_id: uid(), name: x.name.trim(), qty: x.qty || 1, tags: x.tags || '', set_name: x.set || '', location_id: x.location_id, suggested_location_id: x.ai_location_id || undefined,
    kind: x.kind || '', extra: x.extra || {}, size: x.size || '', expires: x.expires || '' })) } });
  const boxes = new Set(chosen.map(x => String(x.location_id)));
  S.triage = null; toast(`Am pus ${chosen.length} lucruri în ${boxes.size} ${boxes.size === 1 ? 'loc' : 'locuri'}`);
  location.hash = boxes.size === 1 ? '#loc/' + [...boxes][0] : '#places';
}
async function startPlan() {
  if (!online()) return toast('Planul are nevoie de semnal pentru AI');
  const shots = await camera('frames', 'Filmează grămezile, rafturile și dulapurile pe care vrei să le organizezi');
  if (!shots || !shots.length) return;
  S.plan = { loading: true }; location.hash = '#plan'; render();
  try { S.plan.res = await aiPlan(await Promise.all(shots.map(f => shrink(f, 1024, 0.75)))); }
  catch (e) { S.plan.error = e.message; }
  S.plan.loading = false; render();
}
async function createFromPlan() {
  const r = S.plan?.res; if (!r) return; let n = 0;
  for (const c of r.categories || []) {
    const site = loc(c.site_id)?.kind === 'site' ? c.site_id : S.site;
    const total = (c.boxes || []).reduce((a, b) => a + (+b.count || 0), 0); let k = 0;
    for (const b of c.boxes || []) for (let i = 0; i < (+b.count || 0); i++) { k++; await createBox({ theme: total > 1 ? `${c.name} ${k}` : c.name, size: b.size || 'M', parent_id: site }); n++; }
  }
  S.plan = null; toast(`Am creat ${n} cutii. Tipărește etichetele din „Etichete”.`); location.hash = '#places';
}
async function findByPhoto() {
  if (!online()) return toast('Căutarea după poză merge doar cu semnal');
  const b = await camera('photo', 'Fotografiază ce cauți sau piesa găsită'); if (!b) return;
  toast('Mă uit…');
  try {
    const fd = new FormData(); fd.append('photo', await shrink(b, 1024), 'p.jpg');
    const r = await api('api/ai/search-photo', { method: 'POST', body: fd });
    S.photoHits = { name: r.name, belongs_to: r.belongs_to || '', terms: [r.name, r.belongs_to, ...(r.terms || [])].filter(Boolean), ids: r.related_ids || [] };
    S.q = ''; if (location.hash) location.hash = ''; render();
  } catch (e) { toast(e.message); }
}
// ---------------- voice: "adaugă maus în cutia H-03", "unde e bormașina?" ----------------
// Understood on the phone, without AI, so it also works offline. Speech comes from the browser (Chrome),
// or from the keyboard's microphone when the browser can't (Home Assistant app, no signal).
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const NUMW = { un: 1, unu: 1, una: 1, o: 1, doi: 2, doua: 2, trei: 3, patru: 4, cinci: 5, sase: 6, sapte: 7, opt: 8, noua: 9, zece: 10,
  unsprezece: 11, doisprezece: 12, douasprezece: 12, treisprezece: 13, paisprezece: 14, cincisprezece: 15, saisprezece: 16,
  saptesprezece: 17, optsprezece: 18, nouasprezece: 19, douazeci: 20 };
const LETTER = { h: 'H', ha: 'H', has: 'H', hasi: 'H', k: 'K', ka: 'K', ca: 'K', c: 'C', ce: 'C', ci: 'C', che: 'C' };
const SITE_WORDS = { acasa: 'C', casa: 'C', beci: 'K', pivnita: 'K', subsol: 'K', keller: 'K', hala: 'H', halle: 'H' };
const PLACE_FILL = new Set(['cutia', 'cutie', 'raftul', 'raft', 'dulapul', 'dulap', 'sertarul', 'sertar', 'camera', 'in', 'din', 'de', 'la', 'pe', 'cu', 'si', 'al', 'a', 'ale', 'lui', 'mea', 'meu', 'acolo', 'aici', 'nr', 'numarul']);
const vnorm = s => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
const PLACE_IN = /\s(?:in|la|pe|din)\s(?:cutia|cutie|raftul|raft|dulapul|dulap|sertarul|sertar)(?=\s|$)/;
const num = w => /^\d{1,3}$/.test(w) ? +w : NUMW[w];

function resolvePlace(raw) {
  const t = vnorm(raw); if (!t) return null;
  const ws = t.split(' ');
  const siteHits = sites().filter(s => ws.includes(vnorm(s.name)) || ws.some(w => SITE_WORDS[w] && SITE_WORDS[w] === s.code));
  const site = siteHits.length === 1 ? siteHits[0] : null;
  const byCode = code => S.locations.find(x => (x.code || '').toUpperCase() === code);
  // a code: "h 3", "h3", "ha trei", "k-03"
  const letters = [...new Set([...Object.keys(LETTER), ...sites().map(s => (s.code || '').toLowerCase()).filter(Boolean)])].join('|');
  const m = t.match(new RegExp(`(?:^|\\s)(${letters})\\s?(\\d{1,3}|${Object.keys(NUMW).join('|')})(?=\\s|$)`));
  if (m && num(m[2])) { const l = byCode(`${LETTER[m[1]] || m[1].toUpperCase()}-${String(num(m[2])).padStart(2, '0')}`); if (l) return { loc: l }; }
  // "cutia 3 de la hală": a number and the place
  const m2 = t.match(new RegExp(`(?:^|\\s)(?:cutia|cutie|nr|numarul)\\s(\\d{1,3}|${Object.keys(NUMW).join('|')})(?=\\s|$)`));
  const st = site || loc(S.site);
  if (m2 && st?.code) { const l = byCode(`${st.code}-${String(num(m2[1])).padStart(2, '0')}`); if (l) return { loc: l }; }
  // words of names and themes: "cutia cu electronice de la hală"
  const words = ws.filter(w => w.length >= 3 && !PLACE_FILL.has(w) && !SITE_WORDS[w] && !siteHits.some(s => vnorm(s.name) === w));
  if (words.length) {
    const pool = S.locations.filter(l => l.kind !== 'site' && (!site || String(siteOf(l.id)?.id) === String(site.id)));
    const scored = pool.map(l => [words.filter(w => vnorm([l.code, l.name, l.theme].join(' ')).includes(stem(w))).length, l]).filter(x => x[0]).sort((a, b) => b[0] - a[0]);
    if (scored.length === 1 || (scored.length && scored[0][0] > scored[1][0])) return { loc: scored[0][1] };
    if (scored.length) return { candidates: scored.map(x => x[1]), site };
    return site ? { site } : null;   // a location was named but no box in it matched: choose, starting there
  }
  return site ? { loc: site } : null;
}
function parseThings(raw) {
  return raw.split(/\s*[,;]\s*|\s+(?:și|si|plus|und)\s+/i).map(p => p.trim().replace(/[.?!]+$/, '')).filter(Boolean).map(p => {
    const ws = p.split(/\s+/); let qty = 1;
    const n = num(vnorm(ws[0]));
    if (n && ws.length > 1) { qty = n; ws.shift(); if (vnorm(ws[0]) === 'de' && ws.length > 1) ws.shift(); }
    else if (['niste', 'cateva', 'multe'].includes(vnorm(ws[0])) && ws.length > 1) ws.shift();
    return { name: cap(ws.join(' ')), qty };
  }).filter(x => x.name);
}
const ADD_RE = /^(?:te rog\s+)?(?:adaug[aă]?|adauga|pune|pun|bag[aă]?|am pus|introdu|add)\s+/i;
const FIND_RE = /^(?:unde (?:e|este|sunt|am pus|se afla|se află|gasesc|găsesc)|caut[aă]?|gase[sș]te|găse[sș]te|wo (?:ist|sind))\s+/i;
async function doVoice(text, here) {
  const t = text.trim(); if (!t) return;
  if (here) { const th = parseThings(t.replace(ADD_RE, '')); return th.length ? saveThings(th, here) : toast('N-am înțeles ce pui'); }
  const nt = norm(t);
  const f = nt.match(FIND_RE);
  if (f || !ADD_RE.test(nt)) { S.q = t.slice(f ? f[0].length : 0).replace(/[?!.]+$/, ''); S.photoHits = null; if (location.hash) location.hash = ''; render(); return; }
  const rest = t.slice(nt.match(ADD_RE)[0].length);
  // Which "în / la / pe / din" splits what from where: the last one after which a known place follows,
  // unless what is left before it ends like a place ("maus în cutia de | la hală"). So "cablu de la imprimantă
  // în cutia H-03" keeps its name, and "două cabluri în cutia cu electronice de la hală" finds the box.
  const nr = norm(rest);
  for (const m of [...nr.matchAll(/\s(?:in|la|pe|din)\s/g)].reverse()) {
    const before = vnorm(nr.slice(0, m.index));
    if (PLACE_FILL.has(before.split(' ').pop()) || PLACE_IN.test(' ' + before)) continue;
    const r = resolvePlace(rest.slice(m.index + m[0].length)); const th = parseThings(rest.slice(0, m.index));
    if (!r || !th.length) continue;
    if (r.loc) return saveThings(th, r.loc.id);
    return pickFor(th, r.site, r.candidates);
  }
  // no known place: still cut at "în cutia / în dulapul …", so the name stays clean, and ask where
  const cut = (' ' + nr).search(PLACE_IN);
  const th = parseThings(cut >= 0 ? rest.slice(0, cut) : rest); if (!th.length) return toast('N-am înțeles ce adaugi');
  pickFor(th, null);
}
const thingsText = th => th.map(x => (x.qty > 1 ? x.qty + '× ' : '') + x.name).join(', ');
function pickFor(th, site, prefer) {
  if (site) { S.site = site.id; localStorage.setItem('site', JSON.stringify(S.site)); }
  openPicker({ back: '#', title: `Unde pui ${thingsText(th)}?`, allowSite: true, prefer: (prefer || []).map(l => String(l.id)), onOk: lid => saveThings(th, lid) });
}
async function saveThings(th, lid) {
  const ids = [];
  for (const x of th) { const cid = uid(); ids.push(cid); await enqueue({ t: 'item', data: { client_id: cid, name: x.name, qty: x.qty, tags: '', location_id: lid } }); }
  touchRecent(lid);
  const l = loc(lid), st = siteOf(lid);
  toastAction(`Am pus ${thingsText(th)} în ${l?.code ? l.code + ' ' : ''}${placeTitle(l)}${st && String(st.id) !== String(lid) ? ' (' + st.name + ')' : ''}`, 'Anulează', async () => {
    document.querySelectorAll('.voice.fu').forEach(x => x.remove());
    for (const cid of ids) await enqueue({ t: 'del', id: S.items.find(i => i.client_id === cid)?.id ?? 'tmp-' + cid });
    toast('Anulat');
  });
  location.hash = '#loc/' + lid;
  followUp(ids);   // then: a photo? what condition? parts? something to remember?
}
// Questions in the app's own look (3D, dark, big buttons) instead of the browser's prompt()/confirm() boxes, which
// carry the server's address as their title. ask → the text, or null; sure → true/false; choose → a value, or null.
function sheetAsk({ q, value = null, ok = 'OK', no = 'Renunță', danger = false, num = false, choices = null }) {
  return new Promise(res => {
    const ov = document.createElement('div'); ov.className = 'voice ask'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', q);
    ov.innerHTML = `<form class="v-box">${value === null ? `<b class="ask-q">${esc(q)}</b>` : `<label class="f"><b class="ask-q">${esc(q)}</b><input name="v" value="${esc(value)}" autocomplete="off"${num ? ' inputmode="decimal"' : ''}></label>`}
      ${choices ? `<div class="grid2">${choices.map(([v, t], i) => `<button type="button" class="btn" data-c="${i}">${esc(t)}</button>`).join('')}</div>` : ''}
      <div class="grid2"><button type="button" class="btn" data-c="no">${esc(no)}</button>${choices ? '' : `<button class="btn ${danger ? 'danger' : 'pri'}">${esc(ok)}</button>`}</div></form>`;
    const end = v => { ov.remove(); removeEventListener('keydown', key, true); off(); res(v); };
    const off = onLeave(() => end(null));
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(null); } };
    ov.querySelector('form').onsubmit = e => { e.preventDefault(); if (!choices) end(value === null ? true : ov.querySelector('input').value); };
    ov.addEventListener('click', e => {
      const c = e.target.closest('[data-c]')?.dataset.c;
      if (e.target === ov || c === 'no') end(null); else if (c != null) end(choices[+c][0]);
    });
    addEventListener('keydown', key, true); document.body.append(ov);
    const i = ov.querySelector('input'); if (i) { i.focus(); i.select(); } else ov.querySelector('button:not([data-c=no])')?.focus();
  });
}
const ask = (q, value = '', o = {}) => sheetAsk({ q, value: String(value ?? ''), ...o });
const sure = (q, ok = 'Da', o = {}) => sheetAsk({ q, ok, ...o }).then(v => v === true);
const choose = (q, choices) => sheetAsk({ q, choices });
function toastAction(msg, label, fn, ms = 9000) {
  document.querySelectorAll('.toast.act').forEach(x => x.remove());
  const t = document.createElement('div'); t.className = 'toast act'; t.innerHTML = `<span>${esc(msg)}</span><button type="button">${esc(label)}</button>`;
  t.querySelector('button').onclick = () => { t.remove(); fn(); };
  document.body.append(t); setTimeout(() => t.remove(), ms);
}
function voice(here) {
  const ov = document.createElement('div'); ov.className = 'voice';
  const hint = here ? `Spune ce pui în ${placeTitle(loc(here))}: „maus, tastatură și două cabluri HDMI”.` : 'Spune: „adaugă maus în cutia H-03” sau „unde e bormașina?”';
  ov.innerHTML = `<div class="v-box"><button class="v-mic" data-v="mic" aria-label="Vorbește">${I.mic}</button>
    <div class="v-said" aria-live="polite"></div><div class="muted small" style="text-align:center">${esc(hint)}</div>
    <input id="v-text" placeholder="sau scrie, sau apasă microfonul de pe tastatură" autocomplete="off" enterkeyhint="go">
    <div class="grid2"><button class="btn" data-v="close">Închide</button><button class="btn pri" data-v="go">Gata</button></div></div>`;
  document.body.append(ov);
  const input = ov.querySelector('#v-text'), said = ov.querySelector('.v-said'), mic = ov.querySelector('.v-mic');
  let rec = null;
  const close = () => { try { rec?.abort(); } catch { } off(); ov.remove(); };
  const off = onLeave(close);
  const go = () => { const txt = input.value; if (!txt.trim()) return; close(); doVoice(txt, here); };
  const listen = () => {
    if (!SR) { said.textContent = 'Aici folosești microfonul de pe tastatură.'; input.focus(); return; }
    try { rec?.abort(); } catch { }
    rec = new SR(); rec.lang = 'ro-RO'; rec.interimResults = true; rec.continuous = false;
    mic.classList.add('rec'); said.textContent = 'Ascult…';
    rec.onresult = e => {
      let txt = '', fin = false;
      for (const r of e.results) { txt += r[0].transcript; fin = fin || r.isFinal; }
      input.value = txt; said.textContent = txt;
      if (fin) setTimeout(() => { if (ov.isConnected) go(); }, 700);
    };
    rec.onerror = e => {
      if (e.error === 'aborted') return;
      said.textContent = e.error === 'network' ? 'Fără semnal microfonul aplicației nu merge: folosește microfonul de pe tastatură.'
        : e.error === 'no-speech' ? 'N-am auzit nimic. Apasă microfonul și mai spune o dată.'
        : 'Microfonul aplicației nu merge aici: folosește microfonul de pe tastatură.';
      input.focus();
    };
    rec.onend = () => mic.classList.remove('rec');
    try { rec.start(); } catch { mic.classList.remove('rec'); input.focus(); }
  };
  ov.addEventListener('click', e => { const v = e.target.closest('[data-v]')?.dataset.v; if (v === 'close' || e.target === ov) close(); if (v === 'go') go(); if (v === 'mic') listen(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  listen();
}

async function readNfc() {
  const r = new NDEFReader(); await r.scan();
  return new Promise(res => { r.onreading = e => res(e.serialNumber); });
}

// ---------------- events ----------------
document.addEventListener('input', e => {
  const t = e.target, a = t.dataset.act, i = t.dataset.i, b = t.dataset.b;
  if (t.id === 'q') { S.q = t.value; S.photoHits = null; render(); return; }
  if (t.id === 'p-name' && S.pending) S.pending.name = t.value;
  if (t.id === 'p-desc' && S.pending) S.pending.description = t.value;
  if (t.id === 'p-set' && S.pending) S.pending.set = t.value;
  if (t.id === 'p-note' && S.pending) S.pending.note = t.value;
  if (t.id === 'pf-code' && S.placeDraft) S.placeDraft.autoCode = false;
  if (t.id === 'pr-name' && S.product) S.product.name = t.value;
  if (t.id === 'q3d') { S.q3d = t.value; render(); return; }
  if (t.dataset.scope === 'p' && S.pending) {
    if (t.dataset.xk) { const x = S.pending.extra ||= {}; const v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? (t.value === '' ? '' : +t.value) : t.value; if (v === '' || v === false) delete x[t.dataset.xk]; else x[t.dataset.xk] = v; }
    if (t.dataset.cf) S.pending[t.dataset.cf] = t.value;
  }
  if (a === 't-name') S.triage.items[i].name = t.value;
  const arr = b === 'u' ? S.scan?.unassigned : S.scan?.boxes[b]?.new;
  if (a === 's-name' && arr) arr[i].name = t.value;
  if (a === 's-qty' && arr) arr[i].qty = +t.value || 1;
});
document.addEventListener('change', e => {
  const t = e.target, a = t.dataset.act, i = t.dataset.i, b = t.dataset.b;
  if (a === 't-chk') { S.triage.items[i].on = t.checked; render(); }
  if (a === 's-chk') { (b === 'u' ? S.scan.unassigned : S.scan.boxes[b].new)[i].on = t.checked; }
  if (a === 's-gone') { S.scan.boxes[b].gone[t.dataset.id] = t.checked; }
  if (a === 'trip-done' && t.checked) tripDone(t.dataset.k, t.dataset.id);
  if (a === 'nt-chk' && S.notify) S.notify.targets = [...document.querySelectorAll('[data-act="nt-chk"]:checked')].map(x => x.value);
  if (t.dataset.kind === 'p' && S.pending) { S.pending.kind = t.value; const car = S.pending.extra?.car; S.pending.extra = t.value === 'roti' && car ? { car } : {}; render(); }
  if (t.dataset.kind === 'i') { const id = decodeURIComponent(location.hash.slice(6)); saveItemForm(id, t.value).then(() => render()); }
  if (t.id === 'pf-parent' && S.placeDraft) { readPlaceForm(); render(); }
  if (a === 'share') {
    api('api/profiles/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share: t.checked }) })
      .then(s => { useSnapshot(s); toast(t.checked ? 'Familia vede acum și locurile tale' : 'Locurile tale le vezi doar tu'); render(); })
      .catch(err => { t.checked = !t.checked; toast(err.status ? err.message : 'Merge doar cu semnal'); });
  }
});
async function saveItemForm(id, kind) {
  const price = $('#i-price').value.trim();
  const k = kind ?? $('[data-kind="i"]')?.value ?? '';
  await enqueue({ t: 'patch', id, data: { name: $('#i-name').value.trim(), description: $('#i-desc').value.trim(), qty: +$('#i-qty').value || 1, tags: $('#i-tags').value.trim(), set_name: $('#i-set').value.trim(),
    note: $('#i-note').value.trim(), ean: $('#i-ean').value.replace(/\D/g, ''),
    bought: $('#i-bought').value, price: price === '' ? null : +price, shop: $('#i-shop').value.trim(), warranty_until: $('#i-warranty').value,
    kind: k, extra: readKind('i'), ...readCommon('i') } });
}
async function tripDone(k, id) {
  if (k === 'item') { const it = S.items.find(x => String(x.id) === String(id)); if (!it) return; await enqueue({ t: 'patch', id, data: { location_id: it.trip_to, trip_to: null, out_note: '' } }); toast(`${it.name}: mutat în ${pathOf(it.location_id)}`); }
  else { const l = loc(id); if (!l) return; await enqueue({ t: 'loc', data: { id: l.id, parent_id: l.trip_to, trip_to: null } }); toast(`${l.code || l.name}: mutată în ${pathOf(l.parent_id)}`); }
}

document.addEventListener('click', async e => {
  const go = e.target.closest('[data-go]')?.dataset.go;
  if (go === 'add') return startAdd();
  if (go === 'scan') return scanAny();
  if (go === 'film') return startFrames(null, 'film');
  if (go === 'triage') return startTriage();
  const el = e.target.closest('[data-act]'); if (!el || el.tagName === 'INPUT') return;
  const a = el.dataset.act, id = el.dataset.id, i = el.dataset.i, b = el.dataset.b;
  switch (a) {
    case 'site': S.site = id ? +id || id : null; localStorage.setItem('site', JSON.stringify(S.site)); render(); break;
    case 'clearphoto': S.photoHits = null; render(); break;
    case 'findphoto': findByPhoto(); break;
    case 'voice': voice(); break;
    case 'l-voice': voice(id); break;
    case 'plan': startPlan(); break;
    case 'plan-create': createFromPlan(); break;
    case 'p-target': S.pending.target = id; render(); break;
    case 'p-newbox': { const nb = S.pending.new_box; const parent = loc(nb.parent_id) ? nb.parent_id : (S.site || await askSite()); if (!parent) break; const t = await createBox({ theme: nb.theme, size: nb.size || 'M', parent_id: parent }); S.pending.target = t; render(); break; }
    case 'p-save': savePending(); break;
    case 'pick': openPicker({ back: '#new', title: 'Unde pui obiectul?', onOk: lid => { S.pending.target = lid; location.hash = '#new'; } }); break;
    case 'pk-sel': S.picker.sel = id; render(); break;
    case 'pk-ok': { const lid = S.picker.sel; touchRecent(lid); S.picker.onOk(lid); break; }
    case 'pk-qr': { const l = await scanCode(tmp => { S.picker.sel = tmp; location.hash = '#pick'; }); if (l) { S.picker.sel = l.id; render(); } break; }
    case 'pk-new': newPlace(S.site, '', tmp => { S.picker.sel = tmp; location.hash = '#pick'; }, '#pick'); break;
    case 't-move': openPicker({ back: '#triage', title: 'Unde pui „' + S.triage.items[i].name + '”?', onOk: lid => { Object.assign(S.triage.items[i], { location_id: lid, new_box: null }); location.hash = '#triage'; } }); break;
    case 't-nbedit': {
      const nb = S.triage.new_boxes.find(x => String(x.key) === String(el.dataset.key)); if (!nb) break;
      const theme = await ask('Ce pui în cutia nouă (tema ei)?', nb.theme); if (theme === null) break; nb.theme = theme.trim() || nb.theme;
      openPicker({ back: '#triage', title: 'Unde stă cutia „' + theme + '”?', containersOnly: true, allowSite: true, onOk: lid => { nb.parent_id = lid; location.hash = '#triage'; } });
      break;
    }
    case 't-save': saveTriage(); break;
    case 's-addrow': (b === 'u' ? S.scan.unassigned : S.scan.boxes[b].new).push({ name: '', qty: 1, on: true }); render(); break;
    case 's-unloc': openPicker({ back: '#scanres', title: 'Unde sunt lucrurile?', allowSite: true, onOk: lid => { S.scan.unassignedLoc = lid; location.hash = '#scanres'; } }); break;
    case 's-save': saveScan(); break;
    case 'l-add': startAdd(id); break;
    case 'l-scanbox': startFrames(id, 'photo'); break;
    case 'l-film': startFrames(null, 'film'); break;
    case 'l-full': { const l = loc(id); await enqueue({ t: 'loc', data: { id: l.id, full: l.full ? 0 : 1 } }); break; }
    case 'l-move': openPicker({ back: '#loc/' + id, title: 'Unde muți ' + (loc(id).code || loc(id).name) + '?', containersOnly: true, allowSite: true, onOk: async pid => { if (String(pid) === String(id)) return; await enqueue({ t: 'loc', data: { id, parent_id: pid } }); location.hash = '#loc/' + id; } }); break;
    case 'l-child': newPlace(id, '', null, '#loc/' + id); break;
    case 'l-print': printPlaces([id]); break;
    case 'print-blank': printBlank(); break;
    case 'print-test': { const st = sites()[0]; InvPrint.open([{ code: (st?.code || 'K') + '-01', title: 'Etichetă de probă: unelte electrice', sub: st?.name || 'Keller' }], { sheet: () => pageUrl('labels', { test: 1 }) }); break; }
    case 'pf-kind': { readPlaceForm(); const d = S.placeDraft; if (!d) break; d.kind = id; if (id === 'box' && !d.code) { d.code = nextCode(d.parent_id); d.autoCode = true; } else if (id !== 'box' && d.autoCode) { d.code = ''; d.autoCode = false; } render(); break; }
    case 'pf-size': readPlaceForm(); if (S.placeDraft) S.placeDraft.size = id; render(); break;
    case 'pf-owner': readPlaceForm(); if (S.placeDraft) S.placeDraft.profile = id || ''; render(); break;
    case 'pf-save': savePlace(); break;
    case 'who': S.profile = id || ''; localStorage.setItem('profile', S.profile); localStorage.setItem('who-asked', '1'); await loadSnapshot(); render(); break;
    case 'look': localStorage.setItem('look', id); applyLook(); render(); break;
    case 'theme': localStorage.setItem('theme', id); applyLook(); render(); break;
    case 'r3d': { S.rot3d = +id ? Math.max(-60, Math.min(60, (S.rot3d ?? -18) + +id)) : 0; document.querySelector('.rig')?.style.setProperty('--ry', S.rot3d + 'deg'); break; }
    case 'gal': (S.galIdx ||= {})[id] = +i; paintGallery(id); break;
    case 'i-photo': {
      const ph = await camera('photo', 'Încă o poză: altă parte, eticheta, accesoriile'); if (!ph) break;
      await enqueue({ t: 'iphoto', id, blob: await shrink(ph, 1600), thumbUrl: await blobToDataUrl(await shrink(ph, 480, 0.7)) }, () => {});
      const it = S.items.find(x => String(x.id) === String(id)); if (it) (S.galIdx ||= {})[id] = nPhotos(it) - 1;
      toast(S.online ? 'Poza se trimite' : 'Poza se trimite când revine semnalul'); paintGallery(id); break;
    }
    case 'i-photo-main': case 'i-photo-del': {
      if (!S.online) { toast('Merge doar cu semnal'); break; }
      if (a === 'i-photo-del' && !await sure('Ștergi poza?', 'Șterge', { danger: true })) break;
      try {
        await api(`api/items/${id}/photos/${el.dataset.pid}${a === 'i-photo-main' ? '/main' : ''}`, { method: a === 'i-photo-main' ? 'POST' : 'DELETE' });
        (S.galIdx ||= {})[id] = 0; await loadSnapshot(); paintGallery(id);
      } catch (err) { toast(err.message); }
      break;
    }
    case 'i-ean-scan': { const c = await camera('code', 'Îndreaptă camera spre codul de bare de pe produs sau cutia lui'); const dg = (c || '').replace(/\s+/g, ''); if (!c) break; if (!/^\d{8,14}$/.test(dg)) { toast('Nu e un cod de bare de produs'); break; } $('#i-ean').value = dg; dirty = location.hash; toast('Cod citit: ' + dg + '. Apasă „Salvează”.'); break; }
    case 'dictate': dictate(document.getElementById(el.dataset.for), el); break;
    case 'pr-add': addProduct(); break;
    case 'pr-search': { const n = ($('#pr-name')?.value || S.product?.data?.product?.name || '').trim(); if (!n) break; S.q = n; S.photoHits = null; location.hash = ''; break; }
    case 'l-photo': { const ph = await camera('photo', 'Fotografiază locul (ex. interiorul dulapului)'); if (ph) { await enqueue({ t: 'loc', data: { id }, blob: ph }); toast('Poza se trimite'); } break; }
    case 'l-nfc': { toast('Apropie telefonul de tag-ul NFC…', 6000); try { const sn = await readNfc(); await enqueue({ t: 'loc', data: { id, nfc: sn } }); toast('Tag legat'); } catch (err) { toast('NFC: ' + err.message); } break; }
    case 'newsite': S.placeDraft = { id: null, kind: 'site', name: '', code: '', conditions: '', back: '#places', after: () => { location.hash = '#places'; } }; if (location.hash === '#place/new') render(); else location.hash = '#place/new'; break;
    case 'i-savetext': await saveItemForm(id); toast('Salvat'); break;
    case 'i-receipt': { const ph = await camera('photo', 'Fotografiază bonul, să se vadă data și prețul'); if (ph) { await enqueue({ t: 'rcpt', id, blob: ph }); toast(S.online ? 'AI-ul citește bonul…' : 'Bonul se trimite când revine netul'); } break; }
    case 'i-trip': openPicker({ back: '#item/' + id, title: 'Unde trebuie dus?', allowSite: true, onOk: async lid => { await enqueue({ t: 'patch', id, data: { trip_to: lid } }); location.hash = '#item/' + id; } }); break;
    case 'l-trip': openPicker({ back: '#loc/' + id, title: 'Unde trebuie dusă ' + (loc(id).code || loc(id).name) + '?', containersOnly: true, allowSite: true, onOk: async pid => { if (String(pid) === String(id)) return; await enqueue({ t: 'loc', data: { id, trip_to: pid } }); location.hash = '#loc/' + id; } }); break;
    case 'trip-rm': if (el.dataset.k === 'item') await enqueue({ t: 'patch', id, data: { trip_to: null } }); else await enqueue({ t: 'loc', data: { id, trip_to: null } }); break;
    case 'dismiss-already': S.dismissed = [...S.dismissed, id].slice(-100); localStorage.setItem('dismissed', JSON.stringify(S.dismissed)); render(); break;
    case 'i-move': {
      const it = S.items.find(x => String(x.id) === String(id));
      const fresh = it && it.created && (Date.now() / 1000 - it.created) < 7 * 86400; // moved soon after filing → AI should learn
      openPicker({ back: '#item/' + id, title: 'Unde muți obiectul?', allowSite: true, onOk: async lid => { await enqueue({ t: 'patch', id, data: { location_id: lid, out_note: '', learn: !!fresh } }); location.hash = '#item/' + id; } });
      break;
    }
    case 'i-out': { const it = S.items.find(x => String(x.id) === String(id)); const note = it.out_note ? '' : await ask('La cine sau unde e acum? (ex. la vecin, în mașină)', S.me ? 'la ' + S.me : 'la mine'); if (note === null) break; await enqueue({ t: 'patch', id, data: { out_note: note } }); break; }
    case 'i-del': if (await sure('Ștergi obiectul din inventar?', 'Șterge', { danger: true })) { await enqueue({ t: 'del', id }); history.back(); } break;
    case 'car-km': {
      const c = loc(id); const v = await ask('Câți km are mașina acum?', c.extra?.km || '', { num: true }); if (v === null) break;
      const km = parseInt(v.replace(/\D/g, ''), 10); if (!km) { toast('Scrie doar numărul, ex. 115800'); break; }
      await enqueue({ t: 'loc', data: { id: c.id, extra: await carKm(c, km) } }); toast('Notat: ' + fmtKm(km)); break;
    }
    case 'car-oil': {
      const c = loc(id); const v = await ask('Schimb de ulei făcut azi. La câți km?', c.extra?.km || '', { num: true }); if (v === null) break;
      const km = parseInt(v.replace(/\D/g, ''), 10); const x = km ? await carKm(c, km) : { ...(c.extra || {}) };
      x.oil_date = todayIso(); if (km) x.oil_km = km; else delete x.oil_km;
      await enqueue({ t: 'loc', data: { id: c.id, extra: x } }); toast('Următorul schimb: ' + oilNext(x), 4000); break;
    }
    case 'car-tuv': {
      const c = loc(id); const d = new Date(); d.setMonth(d.getMonth() + 24);
      const v = await ask('TÜV făcut. Valabil până în (luna și anul de pe abțibild):', `${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`); if (v === null) break;
      const ym = parseMonth(v); if (!ym) { toast('Scrie ca 12.2028'); break; }
      await enqueue({ t: 'loc', data: { id: c.id, extra: { ...(c.extra || {}), tuv: ym } } }); toast('TÜV până la sfârșitul lui ' + fmtMonth(ym)); break;
    }
    case 'car-swap': swapTires(loc(id)); break;
    case 'car-tires': startAdd(null, { kind: 'roti', extra: { car: loc(id).id } }); break;
    case 'car-dl-add': readCarForm(); (S.carDraft.extra.deadlines ||= []).push({ name: '', due: '' }); render(); break;
    case 'car-dl-rm': readCarForm(); S.carDraft.extra.deadlines.splice(+i, 1); render(); break;
    case 'car-save': {
      readCarForm(); const d = S.carDraft; if (!d.name) { toast('Scrie numele mașinii'); break; }
      const old = d.id === 'new' ? null : loc(d.id); const x = { ...d.extra };
      x.deadlines = (x.deadlines || []).filter(dl => dl.name?.trim() && dl.due);
      if (x.km && String(x.km) !== String(old?.extra?.km ?? '')) Object.assign(x, await carKm({ extra: x }, +x.km));
      const data = { kind: 'car', name: d.name, extra: x };
      if (old) data.id = old.id; else data.tmp_id = 'tmp-' + uid();
      await enqueue({ t: 'loc', data }); S.carDraft = null; location.hash = '#loc/' + (old ? old.id : data.tmp_id); break;
    }
    case 'car-del': {
      if (!S.online) { toast('Ștergerea merge doar cu semnal'); break; }
      if (!await sure('Ștergi mașina? Roțile și lucrurile din ea rămân în inventar, fără loc.', 'Șterge', { danger: true })) break;
      try { await api('api/locations/' + id, { method: 'DELETE' }); await loadSnapshot(); S.carDraft = null; location.hash = '#cars'; } catch (err) { toast(err.message); }
      break;
    }
    case 'nt-save': try { await api('api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targets: S.notify.targets }) }); toast(S.notify.targets.length ? 'Salvat' : 'Salvat: nu mai trimit pe niciun telefon'); } catch (err) { toast(err.message); } break;
    case 'nt-test': try { await api('api/notify/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targets: S.notify.targets }) }); toast('Trimis. Uită-te pe telefon.'); } catch (err) { toast(err.message); } break;
  }
});

// ---------------- start ----------------
(async () => {
  applyLook();
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => { });
  if (['#new', '#pick', '#scanres', '#triage', '#plan'].includes(location.hash) || location.hash === '#place/new') location.hash = '';
  const cached = await idb.get('snapshot').catch(() => null);
  if (cached) { useSnapshot(cached); await reapplyQueue(); render(); }
  try { const me = await api('api/me'); S.me = me.name; S.ingress = !!me.ingress; } catch { }
  await loadSnapshot();
  render();
  flush();
  loadAlready(); setInterval(loadAlready, 5 * 60000);
  loadNotify();
})();
