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
  trash: [], trashDays: 30, favs: [], shopList: '',
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
const toast = (msg, ms = 2600) => {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t);
  // one with „Anulează” is showing: this one goes next to it, not over it (below the sheet's top, or above it at the bottom).
  // 1.5.6: by a class, not an inline bottom: that one stayed when a sheet opened and stretched the toast over the sheet
  const a = [...document.querySelectorAll('.toast.act')].pop();
  if (a) { t.classList.add('second'); t.style.setProperty('--h', Math.round(a.getBoundingClientRect().height + 8) + 'px'); }
  setTimeout(() => t.remove(), ms); return t;
};
const loc = id => S.locations.find(l => String(l.id) === String(id));
const sites = () => S.locations.filter(l => l.kind === 'site');
const KIND = { site: 'Locație', room: 'Cameră', zone: 'Zonă', cupboard: 'Dulap', shelf: 'Raft', drawer: 'Sertar', box: 'Cutie', folder: 'Dosar', car: 'Mașină', door: 'Ușă', vitrine: 'Vitrină' };
// a bag (textiles, a vacuum bag) or a case (fishing rods, a drill) is a box with another shape: same code, label and contents
const BOX_FORMS = { bag: { chip: 'Plasă / sac', Name: 'Plasă', word: 'plasa', ph: 'ex. Haine de iarnă' },
  case: { chip: 'Husă / geantă', Name: 'Husă', word: 'husa', ph: 'ex. Undițe de crap' } };
const formOf = l => l?.kind === 'box' && BOX_FORMS[l.extra?.form] ? l.extra.form : '';
const isBag = l => formOf(l) === 'bag';
const kindName = l => BOX_FORMS[formOf(l)]?.Name || (isBay(l) ? 'Deschidere' : KIND[l?.kind]) || 'Loc';
// inside a sentence, with the article: „Ștergi locația «Casă»?”, „Ce fac cu ce e în dulapul «Living»?”
const KIND_ART = { site: 'locația', room: 'camera', zone: 'zona', cupboard: 'dulapul', shelf: 'raftul', drawer: 'sertarul', box: 'cutia', folder: 'dosarul', car: 'mașina', door: 'ușa', vitrine: 'vitrina' };
const kindArt = l => BOX_FORMS[formOf(l)]?.word || (isBay(l) ? 'deschiderea' : KIND_ART[l?.kind]) || 'locul';
const FEM = new Set(['site', 'room', 'zone', 'box', 'car', 'door', 'vitrine']);   // „în ea” / „în el”, „plină” / „plin”
const kidsOf = id => S.locations.filter(x => String(x.parent_id) === String(id));
// shelves and drawers of a cupboard, levels of a rack: numbered 1, 2, 3… from the top (cupboards) or from the bottom (racks)
const LEVEL_KINDS = ['shelf', 'drawer'];
// 1.5.2: behind a door of a cupboard, or in a vitrine, there are shelves and drawers too, numbered from the top
const UNIT_KINDS = ['cupboard', 'shelf', 'door', 'vitrine'];
const SHELFY = ['cupboard', 'door', 'vitrine'];   // what they hold are „rafturi” (a rack has „niveluri”)
const shelfy = u => SHELFY.includes(u?.kind);
const orderOf = u => u?.extra?.order || (isBay(u) ? orderOf(loc(u.parent_id)) : shelfy(u) ? 'top' : 'bottom');   // 1.5.8: a bay counts like its rack
const isLevel = l => !!l && LEVEL_KINDS.includes(l.kind) && !!l.level && UNIT_KINDS.includes(loc(l.parent_id)?.kind);
const levelKids = u => u ? kidsOf(u.id).filter(isLevel) : [];
// 1.5.8: a long rack („Raftul A”, extra.rack = 'A') has bays side by side („Deschiderea 2”, extra.bay = 2), each with its own
// levels and drawers; a rack of one bay holds its levels itself. Addresses as in a warehouse: A-2-3 = rack A, bay 2, level 3
// (A-3 on a rack of one bay, A-2-S1 for a drawer). Bay 1 is on the left looking at the rack, or on the right (extra.dir):
// across the aisle it is the other way round, so that bay 1 is at the same end of the aisle on both sides.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const rackLetter = r => String(r?.extra?.rack || '').toUpperCase();
const isBay = l => !!l && l.kind === 'shelf' && +l.extra?.bay > 0 && !l.level && loc(l.parent_id)?.kind === 'shelf';
const baysOf = r => r ? kidsOf(r.id).filter(isBay).sort((a, b) => a.extra.bay - b.extra.bay) : [];
const isRack = l => !!l && l.kind === 'shelf' && !isLevel(l) && !isBay(l) && (!!rackLetter(l) || baysOf(l).length > 0);
// the rack, the bay and the level (or drawer) a place is, or is on
function rackAt(l) {
  if (!l) return null;
  if (isRack(l)) return { rack: l };
  const p = loc(l.parent_id);
  if (isBay(l)) return isRack(p) ? { rack: p, bay: l } : null;
  if (!isLevel(l)) return null;
  if (isRack(p)) return { rack: p, cell: l };
  const r = isBay(p) ? loc(p.parent_id) : null;
  return isRack(r) ? { rack: r, bay: p, cell: l } : null;
}
const cellNo = k => (k.kind === 'drawer' ? 'S' : '') + k.level;
const addrOf = l => { const a = rackAt(l), L = rackLetter(a?.rack); return L ? [L, a.bay?.extra.bay, a.cell && cellNo(a.cell)].filter(x => x != null && x !== '').join('-') : ''; };
const addrBadge = (l, big) => { const a = !isRack(l) && addrOf(l); return a ? `<span class="addr${big ? ' big' : ''}">${esc(a)}</span> ` : ''; };
// the deepest rack, bay or level on the way to a place: a box on A-2-3 is at A-2-3
const rackStep = lid => routeSteps(lid).filter(s => rackAt(s)).pop();
// the next letter no rack of that location has yet
const nextRackLetter = pid => { const st = siteOf(pid)?.id, used = new Set(S.locations.filter(x => x.kind === 'shelf' && String(siteOf(x.id)?.id) === String(st)).map(rackLetter).filter(Boolean)); return [...LETTERS].find(c => !used.has(c)) || ''; };
// as seen from the front, top to bottom: the shelves, then the drawers
function stackOf(u) {
  const top = orderOf(u) === 'top', ks = levelKids(u);
  const by = (a, b) => top ? a.level - b.level : b.level - a.level;
  return [...ks.filter(k => k.kind !== 'drawer').sort(by), ...ks.filter(k => k.kind === 'drawer').sort(by)];
}
const ORD = ['', 'primul', 'al doilea', 'al treilea', 'al patrulea', 'al cincilea', 'al șaselea', 'al șaptelea', 'al optulea', 'al nouălea', 'al zecelea'];
const ordM = n => ORD[n] || `al ${n}-lea`;
const ORDF = ['', 'prima', 'a doua', 'a treia', 'a patra', 'a cincea', 'a șasea', 'a șaptea', 'a opta', 'a noua', 'a zecea'];
const ordF = n => ORDF[n] || `a ${n}-a`;
// where exactly, in words: „al treilea raft de sus”, „al doilea sertar de sus”, „nivelul 2 de jos, a 3-a de la stânga”
function posText(l) {
  const p = loc(l?.parent_id); if (!l || !p) return '';
  const spot = String(l.extra?.spot || '').trim();   // „în spate, lângă ușa mare”
  if (isLevel(l)) return [`${ordM(+l.level)} ${l.kind === 'drawer' ? 'sertar' : shelfy(p) ? 'raft' : 'nivel'} ${orderOf(p) === 'top' ? 'de sus' : 'de jos'}`, spot].filter(Boolean).join(', ');
  if (isFront(l)) return [frontNameOf(l) === l.name ? '' : frontPos(l), spot].filter(Boolean).join(', ');
  if (isBay(l)) return [`${ordF(+l.extra.bay)} din ${p.extra?.dir === 'right' ? 'dreapta' : 'stânga'}`, spot].filter(Boolean).join(', ');
  if (l.kind === 'box' && p.kind === 'shelf' && (l.level || l.pos)) {
    return [l.level && !isLevel(p) && !levelKids(p).length ? `nivelul ${l.level} de jos` : '', l.pos ? (+l.pos === 1 ? 'prima' : `a ${l.pos}-a`) + ' de la stânga' : '', spot].filter(Boolean).join(', ');
  }
  return spot;
}
// „plină” for a box, a bag, a zone; „plin” for a cupboard, a drawer, a folder
const fullWord = l => FEM.has(l?.kind) ? 'plină' : 'plin';
// every place inside a place, at any depth
function descOf(id) { const out = []; const seen = new Set([String(id)]); const walk = pid => kidsOf(pid).forEach(k => { if (!seen.has(String(k.id))) { seen.add(String(k.id)); out.push(k); walk(k.id); } }); walk(id); return out; }
const placePhoto = l => l?._photo || (l?.photo ? 'photos/' + l.photo : '');
const placeThumb = l => l?._photo || (l?.photo ? 'photos/' + l.photo.replace(/\.jpg$/, '_t.jpg') : '');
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
// 1.5.17: a place only in the app (mail), or one inside it
const virtualOf = l => { let x = l, n = 0; while (x && n++ < 40) { if (x.extra?.virtual) return x; x = loc(x.parent_id); } return null; };
function ownerBadge(l) { const o = l?.space || l?.profile, v = virtualOf(l) ? `<span class="own" title="Doar în aplicație: actele venite pe mail">${I.doc}digital</span>` : ''; if (!o) return v; return v + `<span class="own" title="Locul lui ${esc(profName(o))}">${I.lock}${esc(profName(o) || 'personal')}</span>`; }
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
  if (!r.ok) { let d = r.statusText; try { d = (await r.json()).detail || d; } catch { } const e = new Error(d); e.status = r.status; e.busy = r.headers.has('Retry-After'); throw e; }
  return r.json();
}
// the version this page runs (index.html says it); the server sends its own with every snapshot
const APP_V = document.querySelector('meta[name="app-v"]')?.content || '';
function newVersion(v) {
  if (v && APP_V && v !== APP_V && sessionStorage.getItem('reloadFor') !== v) S.reloadFor = v;
}
async function loadSnapshot() {
  try {
    const s = await api('api/snapshot');
    useSnapshot(s); setOnline(true); newVersion(s.v);
    await idb.set('snapshot', s);
    await reapplyQueue();
  } catch (e) {
    if (!e.status) setOnline(false);
    const s = await idb.get('snapshot');
    if (s) { useSnapshot(s); await reapplyQueue(); }
  }
}
function useSnapshot(s) {
  if (s.qr_pre != null) self.invQrPre = s.qr_pre;   // what the QR on a label holds before the code (print.js)
  Object.assign(S, { locations: s.locations, items: s.items, ai: s.ai, seasons: s.seasons, reminders: s.reminders || [],
    kinds: s.kinds || {}, conditions: s.conditions || S.conditions, people: s.people || [], profiles: s.profiles || [], meProfile: s.me || '',
    trash: s.trash || [], trashDays: s.trash_days || 30, favs: s.favorites || [], shopList: s.shop_list || '', nextCodes: s.next_codes || {}, scans: s.scans || [], drop: s.drop || null, mail: s.mail || [], ver: s.ver || S.ver || '' });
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
    if (!S.items.find(i => i.id === id || i.client_id === d.client_id)) S.items.unshift({ ...d, id, _thumb: op.thumbUrl, ...(op.moreThumbs?.length ? { _photos: [...op.moreThumbs] } : {}), created: Date.now() / 1000, updated: Date.now() / 1000 });
  } else if (op.t === 'patch') {
    const it = itemOf(op.id); if (it) Object.assign(it, d);
  } else if (op.t === 'del') {
    const it = itemOf(op.id); S.items = S.items.filter(i => i !== it);
    // into the bin at once, also offline (the server's own entry replaces it after the next sync)
    if (it && op.key && !op.why && !S.trash.some(x => x.key === op.key))
      S.trash.unshift({ key: op.key, what: 'item', title: it.name, at: nowS(), by: S.me || '', items: 1, places: 0, first: { ...it }, _local: true });
  } else if (op.t === 'undo' || op.t === 'unmerge') {   // 1.5.16: unmerge: a row merged into another, back on its own
    if (op.key) S.trash = S.trash.filter(x => x.key !== op.key);
    const c = op.copy; if (c && !itemOf(c.id) && !(c.client_id && S.items.some(i => i.client_id === c.client_id))) S.items.unshift({ ...c, deleted: null });
  } else if (op.t === 'fav') {
    S.favs = [...S.favs.filter(r => r !== op.ref), ...(op.on ? [op.ref] : [])];
  } else if (op.t === 'loc') {
    const ex = loc(d.id || d.tmp_id);
    if (ex) Object.assign(ex, d.extra ? { ...d, extra: { ...(ex.extra || {}), ...d.extra } } : d); else S.locations.push({ ...d, id: d.tmp_id, full: d.full || 0 });
    if (op.thumbUrl) { const l = loc(d.id || d.tmp_id); if (l) l._photo = op.thumbUrl; }
  } else if (op.t === 'rcpt') {
    const it = itemOf(op.id); if (it) it._receipt = true;
  } else if (op.t === 'iphoto') {
    const it = itemOf(op.id);
    if (it) { if (!it.photo && !it._thumb) it._thumb = op.thumbUrl; else (it._photos ||= []).push(op.thumbUrl); }
  } else if (op.t === 'bulk') {
    d.items.forEach(x => { if (!S.items.find(i => i.client_id === x.client_id)) S.items.unshift({ ...x, id: 'tmp-' + x.client_id, location_id: x.location_id || d.location_id, created: Date.now() / 1000 }); });
  } else if (op.t === 'file') {   // 1.5.9: an act from mail (a PDF): in the list at once, read once it is on the server
    const id = 'tmp-' + d.client_id;
    if (!S.items.find(i => i.id === id || i.client_id === d.client_id)) S.items.unshift({ id, client_id: d.client_id, name: d.filename || 'PDF', kind: 'act', qty: 1, tags: '', location_id: d.location_id ?? null,
      extra: { digital: true }, scan: d.scan, _thumb: op.thumbUrl || '', created: nowS(), updated: nowS() });
  } else if (op.t === 'codes') {   // 1.5.6: blank labels printed: a new box never gets one of their numbers
    for (const c of d.codes || []) { const m = String(c).match(/^([A-Z]{1,3})-(\d{1,4})$/i); if (m) { const k = m[1].toUpperCase(); S.nextCodes = { ...S.nextCodes, [k]: Math.max(S.nextCodes?.[k] || 1, +m[2] + 1) }; } }
  }
}

let flushing = false, flushMore = false;
async function flush() {
  if (flushing) { flushMore = true; return; }   // added while sending: send it right after
  flushing = true; flushMore = false;
  let dups = 0;
  try {
    const idmap = (await idb.get('idmap')) || {};
    const fix = v => (typeof v === 'string' && v.startsWith('tmp-') && idmap[v]) ? idmap[v] : v;
    for (const op of await idb.qAll()) {
      const d = { ...op.data };
      if ('location_id' in d) d.location_id = fix(d.location_id);
      if ('parent_id' in d) d.parent_id = fix(d.parent_id);
      if ('trip_to' in d) d.trip_to = fix(d.trip_to);
      if ('suggested_location_id' in d) { d.suggested_location_id = fix(d.suggested_location_id); if (String(d.suggested_location_id).startsWith('tmp-')) delete d.suggested_location_id; }
      if (d.extra) for (const k of ['car', 'doc', 'folder', 'to', 'prev', 'was_in']) if (d.extra[k] != null) d.extra = { ...d.extra, [k]: fix(d.extra[k]) };
      if (Array.isArray(d.extra?.log)) d.extra = { ...d.extra, log: d.extra.log.map(e => e.doc != null ? { ...e, doc: fix(e.doc) } : e) };
      if (d.extra?.marks) d.extra = { ...d.extra, marks: Object.fromEntries(Object.entries(d.extra.marks).map(([k, v]) => [String(fix(k)), v])) };
      if (op.t === 'item') {
        const fd = new FormData(); fd.append('data', JSON.stringify(d)); if (op.blob) fd.append('photo', op.blob, 'p.jpg');
        (op.more || []).forEach((b, i) => fd.append('more', b, `m${i}.jpg`));   // 1.5.10: its other photos, read together with the first
        const r = await api('api/items', { method: 'POST', body: fd }); idmap['tmp-' + d.client_id] = r.id;
      } else if (op.t === 'file') {   // 1.5.9: a PDF from mail
        const fd = new FormData(); fd.append('data', JSON.stringify(d)); fd.append('file', op.blob, d.filename || 'act.pdf');
        const r = await api('api/acts/file', { method: 'POST', body: fd }); idmap['tmp-' + d.client_id] = r.id;
        if (r.dup) dups += 1;   // 1.7.7: the same act was already in the app (the same file, or the same words in another one)
      } else if (op.t === 'patch') {
        const id = fix(op.id); if (String(id).startsWith('tmp-')) continue;
        await api('api/items/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      } else if (op.t === 'del') {
        const id = fix(op.id), q = new URLSearchParams({ ...(op.key ? { key: op.key } : {}), ...(op.why ? { why: op.why } : {}) });
        if (!String(id).startsWith('tmp-')) await api('api/items/' + id + (String(q) ? '?' + q : ''), { method: 'DELETE' });
      } else if (op.t === 'undo') {
        try { await api(`api/trash/${encodeURIComponent(op.key)}/restore`, { method: 'POST' }); }
        catch (e) { if (e.status !== 404) throw e; }   // never reached the server, or already put back
      } else if (op.t === 'unmerge') {
        const id = fix(op.id); if (!String(id).startsWith('tmp-')) await api(`api/items/${id}/restore`, { method: 'POST' });
      } else if (op.t === 'fav') {
        await api('api/favorites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: op.ref, on: op.on }) });
      } else if (op.t === 'loc') {
        const tmp = d.tmp_id; delete d.tmp_id; if (d.id) d.id = fix(d.id);
        if (String(d.id).startsWith('tmp-')) d.id = undefined;
        const r = await api('api/locations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
        if (tmp) idmap[tmp] = r.id;
        // 1.5.6: its code was taken meanwhile (another phone, or someone's own place): it got the next free one
        if (r.note) { const lid = r.id; r.note.includes('tipărește') ? toastAction(r.note, 'Tipărește eticheta', () => printPlaces([lid]), 15000) : toast(r.note, 8000); }
        if (op.blob) { const fd = new FormData(); fd.append('photo', op.blob, 'p.jpg'); await api(`api/locations/${r.id}/photo`, { method: 'POST', body: fd }); }
      } else if (op.t === 'rcpt') {
        const id = fix(op.id); if (String(id).startsWith('tmp-')) continue;
        const fd = new FormData(); fd.append('photo', op.blob, 'bon.jpg');
        const r = await api(`api/items/${id}/receipt`, { method: 'POST', body: fd });
        const rd = r.read || {};
        toast(rd.error ? 'Bonul e salvat, dar AI-ul nu l-a putut citi' : 'Bon citit: ' + [rd.shop, rd.price != null ? rd.price + ' €' : '', rd.date].filter(Boolean).join(' · '), 5000);
      } else if (op.t === 'iphoto') {
        const id = fix(op.id); if (String(id).startsWith('tmp-')) continue;
        const fd = new FormData(); fd.append('photo', op.blob, 'p.jpg'); if (op.read) fd.append('read', '1');   // 1.5.10: the AI reads it with the others
        try { await api(`api/items/${id}/photo`, { method: 'POST', body: fd }); }
        catch (e) { if (e.status !== 404) throw e; }   // the item was deleted meanwhile: drop the photo
      } else if (op.t === 'codes') {
        await api('api/codes/printed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      } else if (op.t === 'bulk') {
        d.items = d.items.map(x => ({ ...x, location_id: fix(x.location_id || d.location_id), suggested_location_id: fix(x.suggested_location_id), ...(x.extra?.car != null ? { extra: { ...x.extra, car: fix(x.extra.car) } } : {}) }));
        await api('api/items/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      }
      await idb.set('idmap', idmap); await idb.qDel(op.k);
    }
    const route = location.hash;
    await loadSnapshot();
    // a screen showing a temporary id now has a real one
    const m = route.match(/^#(loc|item|front)\/(tmp-.+)$/);
    if (S.front) { if (idmap[S.front.id]) S.front.id = String(idmap[S.front.id]); S.front.cols.forEach(c => c.forEach(f => { if (f.id && idmap[f.id]) f.id = idmap[f.id]; })); }
    if (S.pending?.target && idmap[S.pending.target]) S.pending.target = String(idmap[S.pending.target]);   // 1.5.14: „Hală › În stânga”, made while the form is open
    if (m && idmap[m[2]] && (m[1] === 'loc' || m[1] === 'front')) location.hash = `#${m[1]}/${idmap[m[2]]}`;
    else if (m && m[1] === 'item') { const it = S.items.find(i => 'tmp-' + i.client_id === m[2]); if (it) location.hash = '#item/' + it.id; }
    bgRender();
    if (dups) toast(dups === 1 ? 'Un act îl aveai deja (același conținut): nu l-am pus a doua oară.' : `${nr(dups, 'act', 'acte')} le aveai deja (același conținut): nu le-am pus a doua oară.`, 6000);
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
/* 1.5.11: the part of a photo where the AI saw one thing (box = [ymin, xmin, ymax, xmax], from 0 to 1000), with a margin
   around it, so that each thing from a pile gets a photo of its own */
async function cropBox(src, box, max = 1600, q = 0.85) {
  const img = src instanceof Blob ? await loadImg(src) : src;
  const W = img.naturalWidth, H = img.naturalHeight;
  let [y0, x0, y1, x1] = box.map(v => v / 1000);
  const mx = (x1 - x0) * 0.08, my = (y1 - y0) * 0.08;
  x0 = Math.max(0, x0 - mx); x1 = Math.min(1, x1 + mx); y0 = Math.max(0, y0 - my); y1 = Math.min(1, y1 + my);
  const sw = (x1 - x0) * W, sh = (y1 - y0) * H, k = Math.min(1, max / Math.max(sw, sh)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  c.getContext('2d').drawImage(img, x0 * W, y0 * H, sw, sh, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', q));
}

// ---------------- camera (in-app: nothing is saved to the phone's gallery) ----------------
const canStream = () => window.isSecureContext && navigator.mediaDevices?.getUserMedia;
const desk = () => matchMedia('(hover: hover) and (pointer: fine)').matches;   // a PC with a mouse
// asked only on a PC: a phone's web view may list no camera before it is allowed to use one
async function hasCam() { try { return (await navigator.mediaDevices.enumerateDevices()).some(d => d.kind === 'videoinput'); } catch { return true; } }
/* The Home Assistant phone app (Android, iPhone) has a barcode scanner of its own, which works over http too, where the
   web view gives a page no camera. This page is a frame of Home Assistant's own page, on the same address, so it asks
   that page to open the scanner, as Home Assistant does for its QR codes. Returns undefined when there is no such app. */
function haScanner() {
  try {
    if (window.top === window) return null;
    const ext = window.top.document.querySelector('home-assistant')?.hass?.auth?.external;
    return ext && ext.config?.hasBarCodeScanner && typeof ext.fireMessage === 'function' ? ext : null;
  } catch { return null; }   // another address: not Home Assistant's page
}
function nativeScan(mode, msg) {
  const ext = haScanner(); if (!ext) return undefined;
  const top = window.top;
  return new Promise(resolve => {
    const prev = top.externalBus;   // Home Assistant's own handler: everything else still goes there
    let done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(limit); removeEventListener('pagehide', gone); if (top.externalBus === mine) top.externalBus = prev; resolve(v); };
    const send = m => { try { ext.fireMessage(m); } catch { } };
    const mine = m => {
      if (!m || m.type !== 'command' || !/^bar_code\/(scan_result|aborted)$/.test(m.command)) return prev ? prev(m) : undefined;
      send({ id: m.id, type: 'result', success: true, result: null });
      if (m.command === 'bar_code/aborted') return finish(m.payload?.reason === 'alternative_options' ? { type: true } : null);
      const raw = String(m.payload?.rawValue || '').trim(); if (!raw) return;
      if (mode === 'qr' && m.payload?.format && m.payload.format !== 'qr_code') { send({ type: 'bar_code/notify', payload: { message: 'Ăsta e codul de bare al unui produs. Caută eticheta QR a cutiei.' } }); return; }
      send({ type: 'bar_code/close' }); finish({ code: raw });
    };
    const gone = () => { send({ type: 'bar_code/close' }); finish(null); };   // this page goes away: close the scanner too
    const limit = setTimeout(gone, 5 * 60 * 1000);
    top.externalBus = mine; addEventListener('pagehide', gone);
    send({ type: 'bar_code/scan', payload: { title: mode === 'qr' ? 'Eticheta cutiei' : 'Scanează', description: msg || '', alternative_option_label: 'Scriu codul' } });
  });
}
function pickFiles({ accept = 'image/*', multiple = false, capture = true }) {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = multiple; if (capture) i.setAttribute('capture', 'environment');   // the attribute: what every phone browser reads
    i.onchange = () => res([...i.files]); i.click();
  });
}
/* 1.5.13: a film from the computer or from the phone's own camera, read here as frames, as the in-app camera takes them
   (1024 px): one a second, at most `max`, spread over a longer film. Nothing of the film is kept but these frames;
   [] when this browser cannot play it. */
async function videoFrames(file, max = 12) {
  const url = URL.createObjectURL(file), v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  const on = ev => new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error('timeout')), 15000);
    v.addEventListener(ev, () => { clearTimeout(t); ok(); }, { once: true });
    v.addEventListener('error', () => { clearTimeout(t); no(new Error('video')); }, { once: true });
  });
  try {
    const loaded = on('loadeddata'); v.src = url; await loaded;
    const d = Number.isFinite(v.duration) ? v.duration : 0, n = Math.max(1, Math.min(max, Math.round(d)));
    const out = [];
    for (let k = 0; k < n; k++) {
      const at = n === 1 ? Math.min(d / 2, 0.5) : (k + 0.5) * d / n;
      if (Math.abs(v.currentTime - at) > 0.01) { const sk = on('seeked'); v.currentTime = at; await sk; }
      out.push(await shrink(v, 1024, 0.75));
    }
    return out;
  } catch { return []; }
  finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}
const isFilm = f => /^video\//.test(f.type || '') || /\.(mp4|m4v|mov|webm|3gp|mkv|avi)$/i.test(f.name || '');
// photos stay photos; each film becomes its frames, all of them together at most `max`
async function framesFrom(files, max = 12) {
  const out = [];
  for (const f of files) {
    if (out.length >= max) break;
    if (!isFilm(f)) { out.push(f); continue; }
    const fr = await videoFrames(f, max - out.length);
    if (!fr.length) toast('Filmul acesta nu se poate citi aici. Alege poze, sau filmează din aplicație.', 4500);
    out.push(...fr);
  }
  return out;
}
/* mode: 'photo' → Blob, 'frames' → Blob[] (one frame/second while recording),
   'qr' → string (a box label), 'code' → string (a box label or a product's barcode) */
// a sheet or the camera closes when the screen changes under it (the phone's Back button), as in other apps
// 1.5.1: a photo over the whole screen: double tap or „Mărește” to zoom in and move around, swipe or ‹ › for the next one
function viewPhotos(urls, i = 0) {
  if (!urls.length) return;
  const ov = document.createElement('div'); ov.className = 'pv'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Poza mare');
  ov.innerHTML = `<div class="pv-sc"><img alt=""></div>
    <div class="pv-top"><span class="pv-c"></span><button class="pv-b" data-pv="zoom">Mărește</button><button class="pv-b" data-pv="close" aria-label="Închide">✕</button></div>
    ${urls.length > 1 ? '<button class="pv-b pv-p" data-pv="prev" aria-label="Poza dinainte">‹</button><button class="pv-b pv-n" data-pv="next" aria-label="Poza următoare">›</button>' : ''}`;
  const img = ov.querySelector('img'), sc = ov.querySelector('.pv-sc'), zb = ov.querySelector('[data-pv=zoom]');
  let z = false;
  const setZoom = (on, x = 0.5, y = 0.5) => {
    z = on; ov.classList.toggle('z', z); zb.textContent = z ? 'Micșorează' : 'Mărește';
    if (z) requestAnimationFrame(() => { sc.scrollLeft = Math.max(0, img.offsetWidth * x - sc.clientWidth / 2); sc.scrollTop = Math.max(0, img.offsetHeight * y - sc.clientHeight / 2); });
  };
  const show = () => { setZoom(false); img.src = urls[i]; ov.querySelector('.pv-c').textContent = urls.length > 1 ? `${i + 1} din ${urls.length}` : ''; };
  const go = d => { i = (i + d + urls.length) % urls.length; show(); };
  const end = () => { ov.remove(); removeEventListener('keydown', key, true); off(); };
  const off = onLeave(end);
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(); } else if (e.key === 'ArrowRight' && !z) go(1); else if (e.key === 'ArrowLeft' && !z) go(-1); };
  ov.addEventListener('click', e => {
    const a = e.target.closest('[data-pv]')?.dataset.pv;
    if (a === 'close') end(); else if (a === 'prev') go(-1); else if (a === 'next') go(1); else if (a === 'zoom') setZoom(!z);
    else if (e.target === sc && !z) end();   // the dark space around the photo
  });
  img.addEventListener('dblclick', e => { const r = img.getBoundingClientRect(); setZoom(!z, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); });
  let t0 = null;
  sc.addEventListener('touchstart', e => { t0 = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  sc.addEventListener('touchend', e => {
    if (!t0 || z || urls.length < 2) return; const t = e.changedTouches[0], dx = t.clientX - t0[0], dy = t.clientY - t0[1];
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  }, { passive: true });
  addEventListener('keydown', key, true); document.body.append(ov); show();
}
document.addEventListener('click', e => {
  const im = e.target.closest?.('#view img.big-photo[data-pv], #view .car-hero img'); if (!im) return;
  const it = im.dataset.pv && itemOf(im.dataset.pv);
  if (it) { const list = galList(it); viewPhotos(list.map(p => p.url || 'photos/' + p.file), Math.min(S.galIdx?.[it.id] || 0, list.length - 1)); }
  else viewPhotos([im.getAttribute('src')]);
});
function onLeave(fn) {
  const at = location.hash, h = () => { if (location.hash !== at) fn(); };
  addEventListener('hashchange', h); return () => removeEventListener('hashchange', h);
}
const CODE_ASK = { qr: 'Codul cutiei (ex. K-03):', code: 'Codul cutiei (ex. K-03) sau cifrele codului de bare:' };
// why there is no camera to read codes with, when the reason is the http address
const NO_CAM_HTTP = 'Pe adresa http a Home Assistant telefonul nu dă camera paginii. Scanează din aplicația Home Assistant actualizată sau deschide Inventar pe adresa https (Nabu Casa ori Tailscale).';
const CODE_FORMATS = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'data_matrix'];
/* mode: photo (one), frames (a short film: a frame a second), burst (one photo per thing, „+ Pagină” adds a page
   to the previous one; returns [[photo, page2…], …]), qr / code (reads a code). o.skip: a button that returns 'skip'. */
async function camera(mode, msg, o = {}) {
  const reading = mode === 'qr' || mode === 'code', burst = mode === 'burst';
  // no camera to stream from (a PC without one, the browser said no): a photo from the computer or the phone's own camera app,
  // and the choice to go on without a photo; a sheet first when the click that opened this may be too old for a file window
  const noCam = async late => {
    if (reading) { const c = (await ask(CODE_ASK[mode], '', window.isSecureContext ? {} : { text: NO_CAM_HTTP }))?.trim(); return c || null; }
    if (mode === 'frames') {   // 1.5.13: nothing to film with in the app: a film from the computer, or the phone's own camera, set to film
      const pc = desk();
      const c = await choose(pc ? 'Calculatorul acesta nu are cameră' : (msg || 'Filmează'), pc ? [['file', 'Aleg un film sau poze']]
        : [['film', 'Filmez cu camera telefonului'], ['file', 'Aleg un film sau poze']],
        pc ? 'Filmezi din aplicație, de pe telefon. Aici poți alege un film sau poze făcute înainte: le citesc la fel.' : '');
      if (!c) return null;
      const f = await pickFiles({ accept: c === 'film' ? 'video/*' : 'video/*,image/*', multiple: c === 'file', capture: c === 'film' });
      if (!f.length) return null;
      const fr = await framesFrom(f); return fr.length ? fr : null;
    }
    const pick = desk() ? 'Aleg o poză din calculator' : 'Fac o poză';
    if (o.skip || late) { const c = await choose(msg || 'Poză', [['photo', pick], ...(o.skip ? [['skip', o.skip]] : [])]); if (!c) return null; if (c === 'skip') return 'skip'; }
    const f = await pickFiles({ multiple: mode === 'frames' || burst, capture: !desk() }); if (!f.length) return null;
    return burst ? f.map(x => [x]) : mode === 'frames' ? f : f[0];
  };
  if (reading) {   // in the Home Assistant phone app: its own scanner
    const n = await nativeScan(mode, msg);
    if (n !== undefined) return n?.type ? (((await ask(CODE_ASK[mode])) || '').trim() || null) : n ? n.code : null;
  }
  if (!canStream() || (desk() && !(await hasCam()))) return noCam(false);
  let stream;
  // 1.5.9: o.hi: papers, read later by the AI: the camera's full size (4K where it has it), kept at 2400 px
  const side = o.hi ? 2400 : 1600, qual = o.hi ? 0.85 : 0.82;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: o.hi ? 3840 : 1920 }, height: { ideal: o.hi ? 2160 : 1080 } }, audio: false }); }
  catch { toast('Nu am acces la cameră', 2500); return noCam(true); }
  const ov = document.createElement('div'); ov.className = 'cam';
  ov.innerHTML = `<video autoplay playsinline muted></video><div class="msg">${esc(msg || '')}</div>
    <div class="ctl"><button class="btn" data-x="close">${burst ? 'Gata' : 'Închide'}</button>${reading ? '<button class="btn" data-x="type">Scriu codul</button>' : mode === 'frames' ? '<button class="shutter vid" data-x="shot" aria-label="Pornește filmarea"></button>' : '<button class="shutter" data-x="shot" aria-label="Fotografiază"></button>'}${reading ? '<span style="width:88px"></span>'
      : burst ? `<button class="btn" data-x="page" style="width:88px;padding:0 6px" disabled>${esc(o.more || '+ Pagină')}</button>` : `<button class="btn" data-x="file" style="width:88px;padding:0 6px">Din fișier</button>`}</div><span class="small cam-count" data-x="count"></span>
    ${o.skip ? `<button class="btn cam-skip" data-x="skip">${esc(o.skip)}</button>` : ''}`;
  document.body.append(ov);
  const v = ov.querySelector('video'); v.srcObject = stream;
  const stop = () => { stream.getTracks().forEach(t => t.stop()); ov.remove(); };
  return new Promise(resolve => {
    let frames = [], timer = null, done = false, groups = [];
    const finish = val => { if (done) return; done = true; clearInterval(timer); off(); stop(); resolve(val); };
    const off = onLeave(() => finish(burst && groups.length ? groups : null));
    const count = () => { const n = groups.length, p = groups.flat().length; ov.querySelector('[data-x=count]').textContent = n + (n === 1 ? ' bucată' : ' bucăți') + (p > n ? ` · ${p} poze` : '');
      ov.querySelector('[data-x=page]').disabled = !n; };
    const flash = () => { ov.classList.add('flash'); setTimeout(() => ov.classList.remove('flash'), 140); };
    ov.addEventListener('click', async e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'skip') finish('skip');
      if (x === 'close') finish(mode === 'frames' && frames.length ? frames : burst && groups.length ? groups : null);
      if (x === 'shot' && burst) { flash(); groups.push([await shrink(v, side, qual)]); count(); }
      if (x === 'page' && burst && groups.length) { flash(); groups[groups.length - 1].push(await shrink(v, side, qual)); count(); }
      if (x === 'type') { const c = (await ask(CODE_ASK[mode]))?.trim(); if (c) finish(c); }
      if (x === 'file') {   // a PC without a camera, or a photo taken earlier; 1.5.13: when filming, a film too
        const f = await pickFiles({ accept: mode === 'frames' ? 'video/*,image/*' : 'image/*', multiple: mode === 'frames', capture: false }); if (!f.length) return;
        if (mode !== 'frames') return finish(f[0]);
        const fr = await framesFrom(f, 12 - frames.length); if (fr.length || frames.length) finish([...frames, ...fr]);
      }
      if (x === 'shot' && mode === 'photo') finish(await shrink(v, side, qual));
      if (x === 'shot' && mode === 'frames') {
        const btn = e.target;
        if (!timer) {
          btn.classList.add('rec'); btn.setAttribute('aria-label', 'Oprește filmarea'); ov.querySelector('.msg').textContent = 'Filmez. Mergi încet; apasă iar ca să oprești.';
          const grab = async () => { frames.push(await shrink(v, 1024, 0.75)); ov.querySelector('[data-x=count]').textContent = `● ${frames.length} din 12 cadre`; if (frames.length >= 12) finish(frames); };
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
const aiIdentify = blobs => api('api/ai/identify', { method: 'POST', body: form([].concat(blobs), { site_id: S.site }) });   // 1.5.10: several photos of one thing
const aiTriage = blobs => api('api/ai/triage', { method: 'POST', body: form(blobs, { _multi: 1, site_id: S.site }) });
const aiScan = (blobs, locationId) => api('api/ai/scan', { method: 'POST', body: form(blobs, { _multi: 1, location_id: locationId, site_id: S.site }) });
const aiPlan = blobs => api('api/ai/plan', { method: 'POST', body: form(blobs, { _multi: 1 }) });

// ---------------- search ----------------
// "becurile" finds "Becuri", "bormașina mea" finds "Bormașină": endings and filler words don't count
const FILL = new Set(['mea', 'meu', 'mele', 'mei', 'lui', 'de', 'la', 'cu', 'din', 'in', 'un', 'o', 'niste', 'e', 'este', 'sunt', 'am', 'pus', 'the', 'der', 'die', 'das',
  'si', 'spre', 'catre', 'to', 'auf', 'zu', '-', '–', '→']);
// 1.5.7: a connector written in many ways is one word: „usb c”, „USB Type-C”, „Typ-C” → usb-c; „micro usb” → micro-usb
// (the same rules as conn_norm in kinds.py)
const CONN_RE = [[/\bmicro[\s-]*usb[\s-]*3(?:[.,]0)?\b/g, 'micro-usb3'], [/\bmicro[\s-]*usb\b/g, 'micro-usb'], [/\bmini[\s-]*usb\b/g, 'mini-usb'],
  [/(?<![\w-])usb[\s-]*(?:type|typ|tip)?[\s-]*c\b/g, 'usb-c'], [/(?<![\w-])usb[\s-]*(?:type|typ|tip)?[\s-]*a\b/g, 'usb-a'],
  [/(?<![\w-])usb[\s-]*(?:type|typ|tip)?[\s-]*b\b/g, 'usb-b'], [/\btype?[\s-]*c\b/g, 'usb-c'], [/\btype[\s-]*a\b/g, 'usb-a'],
  [/\bmicro[\s-]*hdmi\b/g, 'micro-hdmi'], [/\bmini[\s-]*hdmi\b/g, 'mini-hdmi'], [/\bmini[\s-]*(?:dp|display[\s-]*port)\b/g, 'mini-displayport'],
  [/(?<![\w-])(?:dp|display[\s-]*port)\b/g, 'displayport'], [/\brj[\s-]*45\b/g, 'rj45']];
const connNorm = t => CONN_RE.reduce((x, [re, w]) => x.replace(re, w), t);
const connOpts = () => S.kinds.cablu?.fields.find(f => f.k === 'end1')?.options || [];
const connShort = k => connOpts().find(o => o[0] === k)?.[2] ?? '';
// a thing's details as words for the search: the answers about it („alimentare baterii AA”), no lists of boxes
const extraText = x => Object.entries(x || {}).map(([k, v]) => k === 'facts' && Array.isArray(v) ? v.map(f => `${f.k} ${f.v}`).join(' ') : v && typeof v === 'object' ? '' : v).join(' ');
// the label of each option chosen and the other words for it („ethernet”, „AUX”, „cornier”, „Spax”), for the search
const optWords = it => (S.kinds[it.kind]?.fields || []).filter(f => f.type === 'select').map(f => f.options.find(o => o[0] === it.extra?.[f.k]))
  .filter(Boolean).map(o => [o[1], o[2], ...(o[3] || [])].filter(Boolean).join(' ')).join(' ');
// 1.5.8: a size is written one way: „20 x 20 x 2” → 20×20×2, „m6x30” → M6×30, „4.5” → 4,5, „ø 8” → Ø8, „18mm” → 18 mm
// (the same rules as clean_size in kinds.py); in the search, lower case
const sizeText = v => String(v ?? '').trim().replace(/\s+/g, ' ').replace(/(\d)\s*[xX*×]\s*(?=[\dMmØø⌀])/g, '$1×').replace(/(\d)\.(?=\d)/g, '$1,')
  .replace(/\bm(?=\d)/g, 'M').replace(/[øØ⌀]\s*(?=\d)/g, 'Ø').replace(/(\d)(mm|cm)\b/g, '$1 $2');
const sizeNorm = t => sizeText(t).toLowerCase();
const SIZE_KINDS = new Set(['material', 'feronerie', 'scula']);
const optShort = (kind, k, v) => (S.kinds[kind]?.fields.find(f => f.k === k)?.options || []).find(o => o[0] === v)?.[2] ?? '';
// a number is whole: „18” finds 18 mm and 2500×1250×18, not 1800 or 2018; „m6” not M60
const numRe = w => new RegExp((/^\d/.test(w) ? '(?<![\\d,])' : '') + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (/\d$/.test(w) ? '(?!\\d)' : ''));
const CABLE_WHAT = { cablu: 'Cablu', adaptor: 'Adaptor', prelungitor: 'Prelungitor', hub: 'Hub' };
const CABLE_SAME = { rj45: 'de rețea', coaxial: 'de antenă', toslink: 'optic' };
// „1.5m” → „1,5 m”, as the server keeps it (clean_length)
const lenText = v => { const t = String(v ?? '').trim(), m = t.match(/^(\d+(?:[.,]\d+)?)\s*(m|cm|mm|metri|metru|meter|metre)\.?$/i);
  return m ? `${m[1].replace('.', ',')} ${/^met/i.test(m[2]) ? 'm' : m[2].toLowerCase()}` : t; };
// 1.5.8: „Placă OSB 2500×1250×18”, „Profil L aluminiu 20×20×2, 1 m”: what it is, the material, the size and the length
function matName(x, size) {
  const w = optShort('material', 'what', x.what), m = optShort('material', 'mat', x.mat); if (!w && !m) return '';
  const head = w ? [w, x.mat === 'lemn' && ['scandura', 'rigla'].includes(x.what) ? '' : m].filter(Boolean).join(' ') : cap(m);
  return [head, sizeText(size)].filter(Boolean).join(' ') + (x.length ? ', ' + lenText(x.length) : '');
}
// „Șuruburi lemn 4×40, Torx, zincat”, „Piulițe M6, inox”
function hwName(x, size) {
  const w = optShort('feronerie', 'what', x.what); if (!w) return '';
  return [[w, sizeText(size)].filter(Boolean).join(' '), optShort('feronerie', 'head', x.head), optShort('feronerie', 'finish', x.finish)].filter(Boolean).join(', ');
}
const autoNameOf = (kind, x, size) => kind === 'cablu' ? cableName(x || {}) : kind === 'material' ? matName(x || {}, size) : kind === 'feronerie' ? hwName(x || {}, size) : '';
// „Cablu USB-A – USB-C, 1 m”, „Adaptor USB-C – HDMI”, „Cablu de rețea, 5 m”: from what it is, its ends and its length
function cableName(x) {
  const a = connShort(x.end1), b = connShort(x.end2); if (!a && !b) return '';
  const mid = a && b && x.end1 === x.end2 && CABLE_SAME[x.end1] ? CABLE_SAME[x.end1] : [a, b].filter(Boolean).join(' – ');
  return `${CABLE_WHAT[x.what] || 'Cablu'} ${mid}${x.length ? ', ' + lenText(x.length) : ''}`;
}
// the name follows the fields (a cable's ends, a board's material and size) while it is the one the app or the AI made;
// a name typed by hand stays
function autoThingName(scope) {
  const el = $(`#${scope}-name`), kind = scope === 'p' ? S.pending?.kind : $('[data-kind="i"]')?.value;
  if (!el || !['cablu', 'material', 'feronerie'].includes(kind)) return;
  const v = el.value.trim(); if (scope === 'p' ? S.pending?.nameTyped : v && v !== (el.dataset.auto || '')) return;
  const size = $(`[data-scope="${scope}"][data-cf="size"]`)?.value ?? (scope === 'p' ? S.pending?.size : '');
  const n = autoNameOf(kind, readKind(scope), size); if (!n) return;
  el.value = n; el.dataset.auto = n; if (scope === 'p' && S.pending) S.pending.name = n;
}
function stem(w) {
  if (/\d/.test(w)) return w;   // 1.5.7: a model, a size, a connector: no ending to cut
  if (w.includes('-')) return w.replace(/-(urilor|urile|uri|ului|ul|ii|le|lor)$/, '');   // „usb-a” stays usb-a; „cd-uri” → cd
  for (const e of ['urilor', 'urile', 'ilor', 'elor', 'ului', 'ele', 'ile', 'uri', 'ul', 'le', 'lui', 'ii', 'a', 'e', 'i']) {
    if (w.length - e.length >= (e.length >= 4 ? 3 : 4) && w.endsWith(e)) return w.slice(0, -e.length);
  }
  return w;
}
// a longer start also counts, for words whose vowels change: "telefoane" finds "Telefon", but not "Televizor"
const hitWord = (h, w) => h.includes(stem(w)) || (w.length >= 6 && !/[\d-]/.test(w) && h.includes(w.slice(0, Math.max(5, w.length - 3))));
// 1.7.6: words that only say „the newest” („contract curent nou”): not looked for, but the newest come first
const SOFT = new Set(['nou', 'noua', 'noul', 'noi', 'recent', 'recente', 'recenta', 'ultim', 'ultimul', 'ultima', 'ultimele', 'ultimii',
  'actual', 'actuala', 'actualul', 'neu', 'neue', 'neuen', 'neuer', 'neues', 'aktuell', 'aktuelle', 'new', 'latest']);
// 1.7.6: the same thing in Romanian and in German (the acts come in German, and the AI names them in Romanian): one word
// finds the others too. The start of a word, or with „$” the whole word. A word asked for finds its group when it starts
// like one of them and is at most 4 letters longer („facturile”, but not „medicament” for „medic”).
const SYN = [
  ['curent', 'electric', 'energie', 'energetic', 'strom', 'elektri'],
  ['contract', 'vertrag', 'vereinbarung'],
  ['factur', 'rechnung', 'invoice'],
  ['asigur', 'polita$', 'polite$', 'politei$', 'versicher', 'police$'],
  ['chiri', 'miet', 'vermiet'],
  ['gaz$', 'gaze$', 'gazul$', 'gas$', 'erdgas'],
  ['apa$', 'apei$', 'wasser', 'abwasser'],
  ['incalzir', 'heizung', 'heizkost', 'fernwarm'],
  ['internet', 'dsl$', 'glasfaser'],
  ['telefon', 'handy', 'mobilfunk'],
  ['banca$', 'banci$', 'bancar', 'bank', 'konto', 'extras$'],
  ['salari', 'fluturas', 'gehalt', 'lohn', 'entgelt'],
  ['impozit', 'taxe$', 'taxa$', 'steuer', 'finanzamt'],
  ['pensi', 'rente$', 'renten'],
  ['masin', 'auto$', 'kfz', 'fahrzeug', 'pkw$'],
  ['medical', 'doctor', 'arzt', 'krankenkass', 'krankenversicher'],
  ['garanti', 'gewahrleist'],
  ['abonament', 'abo$', 'abonnement'],
  ['rezilier', 'kundig'],
  ['credit', 'kredit', 'darlehen', 'finanzier'],
  ['scrisoar', 'brief', 'schreiben'],
  ['bon$', 'bonul$', 'bonuri$', 'kassenbon', 'quittung', 'beleg', 'chitant'],
];
const synOf = w => /\d/.test(w) || w.length < 3 ? null : SYN.find(g => g.some(m => m.endsWith('$') ? w === m.slice(0, -1) : w.startsWith(m) && w.length <= m.length + 4));
const SYN_RX = new Map();
const synHit = (h, w) => { const g = synOf(w); return !!g && g.some(m => { let r = SYN_RX.get(m); if (!r) SYN_RX.set(m, r = new RegExp(`(^|[^a-z0-9])${m.replace('$', '(?![a-z0-9])')}`)); return r.test(h); }); };
const nResults = n => n === 1 ? '1 rezultat' : `${n} ${n >= 20 && (n % 100 === 0 || n % 100 >= 20) ? 'de ' : ''}rezultate`;
const recency = it => Date.parse(it.extra?.date || '') / 1000 || it.created || 0;
// pool: search only in these things (the acts page); no places then
function search(q, terms, pool) {
  // 1.5.8: sizes too („osb 18mm”, „profil 20x20”, „4.5x50”): the decimals stay, „mm” alone does not count
  let words = terms ? null : sizeNorm(connNorm(norm(q))).replace(/[?!]|[.,](?!\d)|(?<!\d)[.,]/g, ' ').split(/\s+/).filter(Boolean);
  if (words && words.length > 1) words = words.filter(w => !FILL.has(w) && w !== 'mm');
  const newest = !!words && words.some(w => SOFT.has(w)) && words.some(w => !SOFT.has(w));
  if (newest) words = words.filter(w => !SOFT.has(w));
  const hay = it => sizeNorm(connNorm(norm([it.name, it.description, it.tags, it.set_name, pathOf(it.location_id), loc(it.location_id)?.theme,
    it.cond, it.owner, it.size, S.kinds[it.kind]?.label, kindLine(it), extraText(it.extra), optWords(it), addrOf(rackStep(it.location_id)),
    it.extra?.mail?.subj, it.extra?.mail?.from, it.kind === 'act' ? it.note : ''].join(' '))));   // 1.7.6: an act from mail: its subject and who sent it
  // 1.7.6: an act also by the same word in the other language (only acts: „bancă” still finds the workbench alone)
  const RX = new Map(), hit = (h, w, it) => { if (!/\d/.test(w)) return hitWord(h, w) || (it?.kind === 'act' && synHit(h, w)); let r = RX.get(w); if (!r) RX.set(w, r = numRe(w)); return r.test(h); };
  // 1.5.7: the connectors asked for are the two ends of a cable, in any order; „usb-c usb-c” is only USB-C at both ends
  const keys = new Set(connOpts().map(o => o[0]).filter(k => k !== 'altul')), conn = (words || []).filter(w => keys.has(w)), rest = (words || []).filter(w => !keys.has(w));
  const ends = it => { const e = [it.extra?.end1, it.extra?.end2]; return conn.every(w => { const j = e.indexOf(w); if (j < 0) return false; e[j] = null; return true; }); };
  const pair = conn.length > new Set(conn).size;   // the same connector twice: both ends, so only a cable or an adapter
  const ok = (h, it) => terms ? terms.some(t => norm(t).split(/\s+/).every(w => h.includes(w)))
    : it?.kind === 'cablu' && conn.length && it.extra?.end1 && it.extra?.end2 ? ends(it) && rest.every(w => hit(h, w, it))
    : !(pair && it?.kind !== 'cablu') && words.every(w => hit(h, w, it));
  const inSite = id => !S.site || String(siteOf(id)?.id) === String(S.site);
  const from = pool || S.items.filter(it => inSite(it.location_id));
  let items = from.filter(it => ok(hay(it), it));
  const locs = terms || pool ? [] : S.locations.filter(l => l.kind !== 'site' && inSite(l.id) && ok(norm([l.code, l.name, l.theme, pathOf(l.id), addrOf(rackStep(l.id))].join(' '))));
  // 1.7.6: nothing with all the words: the closest, those with the most of them
  let close = false;
  if (!items.length && !locs.length && words && words.length > 1 && !conn.length) {
    const scored = from.map(it => { const h = hay(it); return [it, words.filter(w => hit(h, w, it)).length]; }), best = Math.max(0, ...scored.map(x => x[1]));
    if (best) { items = scored.filter(x => x[1] === best).map(x => x[0]); close = true; }
  }
  if (newest) items = [...items].sort((a, b) => recency(b) - recency(a));
  return { items, locs, close, newest };
}

// ---------------- views ----------------
const I = {
  doc: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="vertical-align:-2px"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M10 12h5M10 16h5"/></svg>',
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
  bag: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9 3h6l-1.2 3.2C17 7.6 19.5 11 19.5 15c0 3.6-3 6-7.5 6s-7.5-2.4-7.5-6c0-4 2.5-7.4 5.7-8.8z"/><path d="M9.5 6.4c1.6.6 3.4.6 5 0"/></svg>',
  drawer: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 12h18M10 8h4M10 16h4"/></svg>',
  cupboard: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="2.5" width="16" height="19" rx="1.5"/><path d="M12 2.5v19M10 11v2.5M14 11v2.5"/></svg>',
  door: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="2.5" width="14" height="19" rx="1.5"/><path d="M15.5 10.5v3"/></svg>',
  vitrine: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="2.5" width="14" height="19" rx="1.5"/><path d="M5 9h14M5 15h14M8 6.5l2.5-2M8 12.5l3.5-2.5" stroke-width="1.2"/></svg>',
  case: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2.5" y="9" width="19" height="7" rx="3.5"/><path d="M9 9V7.5h6V9M6 12.5h12"/></svg>',
  folder: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 3h9l3 3v15H6z"/><path d="M15 3v3h3M9 3v18M11.5 10h4M11.5 13h4"/></svg>',
  tool: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5a4 4 0 0 0-2-2z"/><path d="M16 4.5l3.5 3.5"/></svg>',
  bulb: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
  zone: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2.4" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M8 15l3-5 2.5 3 1.5-2 2 4z" stroke-dasharray="none"/></svg>',
};
// line icons for the action bars, the home tiles and the „Mai mult” sheet
const svg = d => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
Object.assign(I, {
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  move: svg('<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>'),
  more: svg('<circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>'),
  pin: svg('<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
  out: svg('<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M4 14v6h16v-6"/>'),
  back_in: svg('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M4 14v6h16v-6"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>'),
  video: svg('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>'),
  image: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>'),
  check: svg('<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 12.5l3 3 5-6.5"/>'),
  truck: svg('<path d="M3 6h11v10H3zM14 9h4l3 3v4h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>'),
  tag: svg('<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>'),
  layers: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  caret: svg('<path d="M9 6l6 6-6 6"/>'),
  flag: svg('<path d="M5 21V4h12l-2.5 4 2.5 4H5"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  bell: svg('<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"/>'),
  grid: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
  recycle: svg('<path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5"/>'),
  ai: svg('<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/>'),
  star: svg('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>'),
  starOn: svg('<path fill="currentColor" d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>'),
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  swap: svg('<path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5"/>'),
  table: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 15h18M9.5 9.5V20"/>'),
  cart: svg('<path d="M3 4h2.2l2.3 10.5h10.3L20 7.5H6.3"/><circle cx="9" cy="19" r="1.5"/><circle cx="17" cy="19" r="1.5"/>'),
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5L12 13l8.5-6.5"/>'),
  copy: svg('<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>'),
});
// A thing without a photo gets a drawing of what it is (a wine bottle for wine, a battery for batteries…),
// found from its name, then from its search words, then from its kind. With a photo, the photo is shown.
const ico = d => `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ITEM_ICONS = {
  bottle: ['#D0507A', '<path d="M10 2.5h4M10.5 2.5v4.2C10.5 8 8 9 8 11.5V20a1.5 1.5 0 0 0 1.5 1.5h5A1.5 1.5 0 0 0 16 20v-8.5c0-2.5-2.5-3.5-2.5-4.8V2.5"/><path d="M8 13.5h8v4H8z"/>'],
  battery: ['#D9A21B', '<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M22 10.5v3M6.5 10v4M10 10v4"/>'],
  drill: ['#E0742B', '<path d="M3 6.5h11a2 2 0 0 1 2 2v1a2 2 0 0 1-2 2H3z"/><path d="M16 8.5h3M19 9h2.5M7 11.5L6 20h4l1-8.5M5.5 17H10"/>'],
  spray: ['#E0742B', '<rect x="7" y="8" width="10" height="13" rx="2"/><path d="M9.5 8V5h5v3M14.5 5H17M19 3.5l1.5-1M19 5h2M19 6.5l1.5 1"/>'],
  plug: ['#D9A21B', '<path d="M9 2.5v5M15 2.5v5M6.5 7.5h11V11a5.5 5.5 0 0 1-11 0zM12 16.5v5"/>'],
  monitor: ['#4C8DF6', '<rect x="2.5" y="4" width="19" height="12.5" rx="1.5"/><path d="M8.5 20.5h7M12 16.5v4"/>'],
  mouse: ['#4C8DF6', '<rect x="6.5" y="2.5" width="11" height="19" rx="5.5"/><path d="M12 2.5v6"/>'],
  phone: ['#4C8DF6', '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>'],
  gamepad: ['#4C8DF6', '<path d="M7 7.5h10a5 5 0 0 1 5 5V14a3 3 0 0 1-5.2 2L15 14H9l-1.8 2A3 3 0 0 1 2 14v-1.5a5 5 0 0 1 5-5z"/><path d="M7.5 10v3.5M5.75 11.75h3.5"/><circle cx="15.5" cy="11" r="1" fill="currentColor" stroke="none"/><circle cx="18" cy="13" r="1" fill="currentColor" stroke="none"/>'],
  headphones: ['#4C8DF6', '<path d="M3.5 16v-4a8.5 8.5 0 0 1 17 0v4"/><rect x="2.5" y="14" width="5" height="7" rx="1.5"/><rect x="16.5" y="14" width="5" height="7" rx="1.5"/>'],
  camera: ['#4C8DF6', '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'],
  printer: ['#4C8DF6', '<path d="M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z"/>'],
  chip: ['#4C8DF6', '<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9.5 3.5V7M14.5 3.5V7M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5"/>'],
  spool: ['#13A89E', '<rect x="4" y="3" width="3" height="18" rx="1"/><rect x="17" y="3" width="3" height="18" rx="1"/><path d="M7 7h10M7 10h10M7 13h10M7 16h10"/>'],
  bulb: ['#D9A21B', '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>'],
  tools: ['#E0742B', '<path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5a4 4 0 0 0-2-2z"/><path d="M16 4.5l3.5 3.5"/>'],
  screw: ['#E0742B', '<path d="M8 3.5h8l-1 3H9zM10 6.5v12l2 2.5 2-2.5v-12M10 9.5l4 1.5M10 12.5l4 1.5M10 15.5l4 1.5"/>'],
  tire: ['#7A8A99', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v5M12 16v5M3 12h5M16 12h5"/>'],
  tent: ['#2FA36B', '<path d="M2.5 20.5L12 4l9.5 16.5zM9 20.5l3-6 3 6"/>'],
  fishing: ['#2FA36B', '<path d="M4 20.5L18.5 3.5v10"/><path d="M18.5 13.5a2 2 0 1 1-2 2"/><circle cx="7.5" cy="16.5" r="2"/>'],
  skate: ['#2FA36B', '<path d="M6 3.5h5l1 6 5.5 2a3 3 0 0 1 2 2.8V16H6zM4 16h17"/><circle cx="8" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>'],
  bike: ['#2FA36B', '<circle cx="5.5" cy="16.5" r="3.5"/><circle cx="18.5" cy="16.5" r="3.5"/><path d="M5.5 16.5L9 9h7l2.5 7.5M9 9l3.5 7.5h-7M14.5 5.5H17l-1 3.5"/>'],
  ball: ['#2FA36B', '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18M5.6 5.6c3.6 3.6 3.6 9.2 0 12.8M18.4 5.6c-3.6 3.6-3.6 9.2 0 12.8"/>'],
  plant: ['#2FA36B', '<path d="M12 21v-8.5M12 12.5c0-4.5 3-7.5 8-7.5 0 4.5-3 7.5-8 7.5zM12 15c0-3.5-2.5-6-7-6 0 3.5 2.5 6 7 6z"/>'],
  shoe: ['#9B6BDF', '<path d="M2.5 17.5V10l4-1 3.5 3.5 6.5 1.5a5 5 0 0 1 5 4v.5zM2.5 20.5h19M8 12l1.5-1.5M10.5 13.5L12 12"/>'],
  shirt: ['#9B6BDF', '<path d="M8.5 3L3 6l2 4.5 2.5-1V21h9V9.5l2.5 1L21 6l-5.5-3a3.5 3.5 0 0 1-7 0z"/>'],
  suitcase: ['#9B6BDF', '<rect x="3.5" y="7.5" width="17" height="12.5" rx="2"/><path d="M9 7.5v-3h6v3M3.5 12.5h17"/>'],
  tree: ['#2FA36B', '<path d="M12 2.5l5.5 7h-3l4.5 6h-14l4.5-6h-3zM12 15.5v5M9 20.5h6"/>'],
  kitchen: ['#E05A4F', '<path d="M4.5 9.5h12v5a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5zM16.5 11H18a2.5 2.5 0 0 1 0 5h-1.5M8.5 3.5c0 1.5 1.5 1.5 1.5 3M12.5 3.5c0 1.5 1.5 1.5 1.5 3"/>'],
  medkit: ['#E05A4F', '<rect x="3" y="6.5" width="18" height="14" rx="2"/><path d="M9 6.5V4h6v2.5M12 10.5v6M9 13.5h6"/>'],
  chair: ['#B07A4F', '<path d="M7 2.5v19M7 12.5h10.5v9M7 7.5h9.5v5"/>'],
  toy: ['#E05A4F', '<rect x="3.5" y="12.5" width="8" height="8" rx="1.5"/><rect x="12.5" y="12.5" width="8" height="8" rx="1.5"/><rect x="8" y="3.5" width="8" height="8" rx="1.5"/>'],
  book: ['#B07A4F', '<path d="M12 6.5C10.5 5 8 4.5 3.5 4.5v14c4.5 0 7 .5 8.5 2 1.5-1.5 4-2 8.5-2v-14c-4.5 0-7 .5-8.5 2zM12 6.5v14"/>'],
  doc: ['#6B8BA4', '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M10 12h5M10 16h5"/>'],
  plank: ['#B07A4F', '<rect x="3" y="5" width="18" height="5.5" rx="1"/><rect x="3" y="13.5" width="18" height="5.5" rx="1"/><path d="M7 7.75h5M13 16.25h4.5"/>'],
  jar: ['#D9A21B', '<path d="M8 3.5h8v3H8z"/><path d="M7 6.5h10a1 1 0 0 1 1 1V19a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7.5a1 1 0 0 1 1-1zM6 11h12"/>'],
};
// words in Romanian and German, written without diacritics; the first match wins (the precise ones first)
const ICON_WORDS = [
  ['bottle', /\b(vin(ul|uri|urile)?|wein|sampani|sekt|prosecco|champagner|bere|bier|whisky|vodka|tuica|palinca|lichior|schnaps|coniac|sticl[aei] de)\b/],
  ['jar', /\b(borcan|gem\b|gemuri|dulceat|marmelad|magiun|zacusc|muratur|untur|miere\b|compot|konfitur|honig|schmalz|einmach)/],
  ['battery', /\b(bateri|acumulator|akku|batterie|powerbank)/],
  ['drill', /\b(bormasin|bohrmaschin|flex\b|polizor|slefuitor|fierastrau|autofiletant|akkuschrauber|stichsag|schleifer|makita|dewalt|hilti|rotopercutor|bohrhammer|pistol de lipit)/],
  ['spray', /\b(vopse|spray|lac\b|lacuri|farbe|lack|silicon|adeziv|kleber|diluant|grund|amorsa|wd-?40|spuma|ulei\b|uleiuri|motoroel|antigel|lichid)/],
  ['chip', /\b(procesor|cpu\b|placa (video|de baza)|grafikkarte|mainboard|ram\b|memori|ssd\b|hdd\b|hard ?disk|stick usb|router|raspberry|arduino|sursa (pc|atx))/],
  ['plug', /\b(cablu|kabel|incarcator|ladegerat|ladekabel|charger|adaptor|alimentator|netzteil|prelungitor|verlangerung|usb\b|hdmi|priza|stecker)/],
  ['mouse', /\b(tastatur|maus|mouse|keyboard)/],
  ['bike', /\b(biciclet|fahrrad|bike|trotinet)/],
  ['gamepad', /\b(manet|joystick|gamepad|controller|volan\b|lenkrad|pedale|consol|playstation|xbox|nintendo|simulator)/],
  ['headphones', /\b(casti\b|kopfhorer|headset|boxa|boxe\b|difuzor|lautsprecher|soundbar|amplificator)/],
  ['monitor', /\b(monitor|televizor|fernseher|tv\b|ecran|laptop|notebook|pc\b|calculator|computer|desktop)/],
  ['phone', /\b(telefon|smartphone|handy|tablet|ipad)/],
  ['camera', /\b(aparat foto|camera foto|kamera|obiectiv|gopro|dron)/],
  ['printer', /\b(imprimant|drucker|printer)/],
  ['spool', /\b(filament|pla\+?(?=\s|$)|petg|abs\b|tpu\b|rasina|resin)/],
  ['bulb', /\b(bec\b|becuri|lamp|lanterna|led\b|leduri|gluhbirne|taschenlamp|veioza|lumin)/],
  ['tools', /\b(ciocan|hammer|surubelnit|schraubendreher|clest|zange|cheie (franceza|fixa|inelara|tubulara)|chei (fixe|tubulare)|scule|werkzeug|nivela|ruleta|cutter|patent\b|menghina|dalta|pila\b)/],
  ['screw', /\b(surub|cuie\b|dibl|piulit|saib|schraube|nagel|dubel|holsurub)/],
  ['plank', /\b(placa (osb|pal|mdf|rigips|de )|osb\b|pal\b|mdf\b|placaj|multiplex|scandur|rigl[aei]\b|sipc|grinda|cornier|profil (l|u|t)\b|teava|platband|rigips|brett|spanplatt|sperrholz)/],
  ['tire', /\b(roti\b|rotile|roata|anvelop|cauciuc|reifen|jant|felge)/],
  ['chair', /\b(scaun|masa\b|mese\b|stuhl|tisch|taburet|fotoliu|sezlong)/],
  ['tent', /\b(cort|zelt|camping|sac de dormit|schlafsack|izopren|saltea gonflabil|luftmatratze)/],
  ['fishing', /\b(undit|lanset|pescuit|mulinet|angel|nada\b|carlig|plumbi|fir de pescuit|minciog|juvelnic|vobler|naluc|feeder|spinning|momeal)/],
  ['skate', /\b(patin|role\b|inline|skate)/],
  ['ball', /\b(minge|ball\b|fotbal|baschet|tenis\b|badminton|schi\b|schiuri|clapari|ski\b|snowboard|sanie|schlitten|gantere?|hantel|fitness)/],
  ['shoe', /\b(pantof|ghete|gheata|adidasi|tenisi|cizm|bocanc|papuc|sandal|schuh|stiefel|sneaker)/],
  ['shirt', /\b(haine|tricou|bluz|camas|geac|jacke|pantalon|hose\b|rochi|fust|pulover|hanorac|imbracamint|textil|lenjeri|prosop|asternut|perde|fular|caciul|manusi|sosete|costum|kleidung|bettwasche|handtuch)/],
  ['suitcase', /\b(valiz|geant|rucsac|koffer|rucksack|tasche)/],
  ['tree', /\b(craciun|brad\b|ornament|globur|weihnacht|christbaum)/],
  ['kitchen', /\b(vase\b|farfuri|oala|oale|tigai|tacamur|pahar|cana\b|cani\b|cesti|ceasca|bucatari|teller|topf|pfanne|besteck|glaser|tasse|mixer|blender|cafea|kaffee|ceainic|espressor)/],
  ['medkit', /\b(medicament|pastil|prim ajutor|trusa medical|bandaj|plasture|medikament|verband|pflaster|termometru|ibuprofen|paracetamol|aspirin|nurofen|sirop|picaturi|unguent|comprimat|tablet(e|ten)\b|kapseln|salbe|tropfen|nasenspray)/],
  ['toy', /\b(jucari|lego|papus|puzzle|spielzeug|joc de societate|jocuri de societate|brettspiel)/],
  ['book', /\b(carte\b|carti\b|buch|bucher|manual|revist|caiet|dictionar|album)/],
  ['plant', /\b(gradin|furtun|garten|plant|ghivec|seminte|samen|grebla|stropitoare|ingrasamant)/],
];
const KIND_ICON = { roti: 'tire', filament: 'spool', electronic: 'chip', cablu: 'plug', chimice: 'spray', act: 'doc', lucrare: 'tools', sport: 'ball', medicament: 'medkit',
  material: 'plank', feronerie: 'screw', scula: 'tools', aliment: 'jar' };
const SPORT_ICON = { pescuit: 'fishing', patinaj: 'skate', camping: 'tent', bicicleta: 'bike' };
function iconKey(it) {
  const find = t => { const h = norm(t); return t ? ICON_WORDS.find(([, re]) => re.test(h))?.[0] : ''; };
  return find(it.name) || (it.kind === 'sport' && SPORT_ICON[it.extra?.activity]) || KIND_ICON[it.kind] || find([it.tags, it.description, it.set_name].join(' ')) || '';
}
function itemThumb(it) {
  const t = thumbSrc(it) || (it.grp ? thumbSrc(twinsOf(it).find(x => thumbSrc(x)) || {}) : ''); if (t) return `<img class="thumb${it.kind === 'act' ? ' doc' : ''}" src="${esc(t)}" alt="" loading="lazy">`;
  const k = iconKey(it), ic = ITEM_ICONS[k];
  return ic ? `<div class="thumb ic" style="--ic:${ic[0]}" data-ic="${k}">${ico(ic[1])}</div>` : `<div class="thumb">${I.box}</div>`;
}
const backBtn = (to = '#') => `<a class="back" href="${to}" aria-label="Înapoi">${I.back}</a>`;
// The page's main actions: an icon over a short word, in one row. The others wait in „⋯ Mai mult”, a sheet from the bottom.
const actBtn = (icon, label, attrs, cls = '') => /^href=/.test(attrs) ? `<a class="act ${cls}" ${attrs}>${icon}<span>${label}</span></a>` : `<button class="act ${cls}" ${attrs}>${icon}<span>${label}</span></button>`;
const actBar = btns => `<div class="acts">${btns.filter(Boolean).join('')}</div>`;
const moreBtn = (m, id = '') => actBtn(I.more, 'Mai mult', `data-act="more" data-m="${m}" data-id="${esc(id)}" aria-haspopup="dialog"`);
const mRow = (icon, label, attrs, cls = '') => /^href=/.test(attrs) ? `<a class="m-row ${cls}" ${attrs}>${icon}<span>${label}</span></a>` : `<button class="m-row ${cls}" ${attrs}>${icon}<span>${label}</span></button>`;
function menuSheet(title, rows) {
  document.querySelectorAll('.voice.menu').forEach(x => x.remove());
  const ov = document.createElement('div'); ov.className = 'voice menu'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', title);
  ov.innerHTML = `<div class="v-box"><b class="ask-q">${esc(title)}</b><div class="m-list">${rows}</div><button type="button" class="btn" data-m="close">Închide</button></div>`;
  const end = () => { ov.remove(); removeEventListener('keydown', key, true); off(); };
  const off = onLeave(end);
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(); } };
  // a row closes the sheet; its action then runs as if it had been pressed on the page
  ov.addEventListener('click', e => { if (e.target === ov || e.target.closest('[data-m=close], [data-act], [data-go], a[href]')) end(); });
  addEventListener('keydown', key, true); document.body.append(ov);
  ov.querySelector('.m-row')?.focus();
}
const spinner = msg => `<div class="row muted"><div class="spin" style="margin:0;flex-shrink:0"></div> ${esc(msg)}</div>`;
const statusPill = () => S.online ? (S.queue ? `<span class="pill">Se trimit ${S.queue}…</span>` : `<span class="pill">Online${S.ai ? ' · AI' : ''}</span>`) : `<span class="pill off">Offline${S.queue ? ' · ' + S.queue + ' în așteptare' : ''}</span>`;
const siteChips = (act = 'site') => `<div class="chips scroll"><button class="chip ${!S.site ? 'on' : ''}" data-act="${act}" data-id="">Toate</button>${sites().map(s => `<button class="chip ${String(S.site) === String(s.id) ? 'on' : ''}" data-act="${act}" data-id="${s.id}">${esc(s.name)}</button>`).join('')}</div>`;
const placeTitle = l => l ? (l.kind === 'box' ? (l.theme || l.name) : l.name) : '';
// the small picture of a place: its photo, else a drawing of what it is
function placeIcon(l) {
  if (l?.kind === 'box' && !formOf(l)) return boxThumb(l);
  const t = placeThumb(l);
  if (t) return `<img class="thumb" src="${esc(t)}" alt="" loading="lazy">`;
  return `<div class="thumb">${l?.kind === 'car' ? I.car : formOf(l) ? I[formOf(l)] : I[l?.kind] || I.shelf}</div>`;
}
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
    html += `<div class="label">${esc(cap(v.reason))}</div>${bs.map(b => noteCard(b, 'încă acasă: o duci înapoi? (în cutie: ⋯ Mai mult › „Pe lista de drum”)')).join('')}`;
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

const optLabel = (kind, k, v) => (S.kinds[kind]?.fields.find(f => f.k === k)?.options || []).find(o => o[0] === v)?.[1] || v;
const money = v => (+v).toLocaleString('ro-RO', { minimumFractionDigits: +v % 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' €';
// „1 an”, „12 ani”, „20 de ani”
const nr = (n, one, many) => n === 1 ? `1 ${one}` : `${n} ${n % 100 >= 20 || (n && n % 100 === 0) ? 'de ' : ''}${many}`;
// the last day a paper has to be kept (the years count from the end of the year it is dated); null: for good or unknown
function keepUntil(it) {
  const k = it.extra?.keep; if (!/^\d+$/.test(k || '')) return null;
  const y = +(it.extra?.date || '').slice(0, 4) || new Date((it.created || Date.now() / 1000) * 1000).getFullYear();
  return `${y + +k}-12-31`;
}
function kindLine(it) {
  const x = it.extra || {}; const p = [];
  if (it.kind === 'roti') {
    p.push({ vara: 'vară', iarna: 'iarnă', all: 'toate anotimpurile' }[x.season], it.size, x.rim, x.dot && 'DOT ' + x.dot, x.tread && String(x.tread).replace('.', ',') + ' mm',
      x.km_total && '~' + fmtKm(x.km_total) + ' făcuți');
    const c = loc(x.car); if (c) p.push(String(it.location_id) === String(c.id) ? 'pe mașină' : 'de la ' + c.name);
  } else if (it.kind === 'act') {
    p.push(optLabel('act', 'doctype', x.doctype), x.from, x.date && fmtDate(x.date), x.amount != null && x.amount !== '' && money(x.amount), x.ref && 'nr. ' + x.ref);
    // 1.7.5: how long the law wants it kept, as a minimum; never „poate fi aruncat”: papers are kept (an old one can be proof)
    const ku = keepUntil(it); p.push(x.keep === 'mereu' ? 'se păstrează mereu' : ku && ku >= todayIso() ? 'se păstrează cel puțin până în ' + ku.slice(0, 4) : '');
    if (x.cancel_by) p.push('de reziliat până pe ' + fmtDate(x.cancel_by));
    if (x.phone) p.push('tel. ' + x.phone);
    if (x.digital) p.push('doar în aplicație');
    const c = x.car != null && loc(x.car); if (c) p.push('pentru ' + carName(c));
  } else if (it.kind === 'lucrare') {
    p.push(x.type === 'idee' ? 'idee' : optLabel('lucrare', 'prio', x.prio), x.status && x.status !== 'de_facut' ? optLabel('lucrare', 'status', x.status) : '',
      x.parts && 'trebuie: ' + x.parts, x.cost != null && x.cost !== '' && money(x.cost), x.due && x.status !== 'facut' && 'până pe ' + fmtDate(x.due), x.done && 'făcut pe ' + fmtDate(x.done));
  } else if (it.kind === 'filament') p.push([x.material, x.color].filter(Boolean).join(' '), x.left != null && x.left + '%', x.dry && 'la uscat');
  else if (it.kind === 'electronic') p.push(x.specs, x.power, x.for_device && 'merge cu ' + x.for_device);
  else if (it.kind === 'cablu') {   // 1.5.7: the ends and the length, unless the name says them already
    const nm = connNorm(norm(it.name)), has = t => t && nm.includes(connNorm(norm(t)));
    const e = [x.end1, x.end2].filter(Boolean).map(connShort).filter(Boolean);
    p.push(e.length && !e.every(has) ? e.join(' – ') : '', !has(x.length) && x.length, x.spec, x.for_device && 'merge cu ' + x.for_device);
  }
  else if (SIZE_KINDS.has(it.kind) || it.kind === 'aliment') {   // 1.5.8: what the name does not say already
    const nm = sizeNorm(connNorm(norm(it.name))), no = t => t && !nm.includes(sizeNorm(norm(t))) ? t : '';
    if (it.kind === 'material') p.push(no(optShort('material', 'mat', x.mat)), no(x.length && lenText(x.length)), x.finish);
    else if (it.kind === 'feronerie') p.push(no(optShort('feronerie', 'head', x.head)), no(optShort('feronerie', 'finish', x.finish)),
      { plin: 'cutie plină', jumatate: 'pe jumătate', putin: 'a rămas puțin' }[x.level]);
    else if (it.kind === 'scula') p.push(x.battery && no(x.battery) && 'acumulator ' + x.battery, x.for_what && 'pentru ' + optLabel('scula', 'for_what', x.for_what));
    else p.push(x.from, x.made && 'pus pe ' + fmtDate(x.made));
    if (no(it.size)) p.push(it.size);
  }
  else if (it.kind === 'chimice') p.push(x.frost && 'ferit de îngheț');
  else if (it.kind === 'medicament') p.push(x.for && 'pentru ' + x.for, x.substance, x.opened && 'deschis pe ' + fmtDate(x.opened));
  else if (it.kind === 'sport' && x.activity && x.activity !== 'altul') p.push(x.activity);
  for (const f of x.facts || []) p.push(`${f.k}: ${f.v}`);   // 1.5.7: the answers to the AI's questions
  if (it.kind !== 'roti' && !SIZE_KINDS.has(it.kind) && it.kind !== 'aliment') p.push(it.size);
  p.push(it.owner);
  const ex = effExp(it);
  if (ex) p.push(it.kind === 'act' ? 'valabil până pe ' + fmtDate(ex)   // 1.7.5: a paper is kept after it ends (proof)
    : (ex < todayIso() ? 'expirat ' : ex !== it.expires ? 'bun până pe ' : 'expiră ') + fmtDate(ex));
  return p.filter(Boolean).join(' · ');
}
const condBadge = it => it.cond || it.cond_note ? ` <span class="cond">${esc([it.cond, it.cond_note].filter(Boolean).join(': '))}</span>` : '';
// A thing in a list: its name, one line of details, one line with where it is (the most precise place first).
// On the page of its own place (o.here) the place is not repeated.
function itemCard(it, note, o = {}) {
  const l = loc(it.location_id); const kl = kindLine(it);
  const info = [kl && `<span style="color:var(--acc2)">${esc(kl)}</span>`, it.note && `<span class="muted">${I.note} ${esc(it.note)}</span>`].filter(Boolean).join(' · ');
  const where = o.here ? '' : l ? `${l.kind === 'box' ? codeBadge(l) + ' ' : ''}<b>${esc(placeTitle(l))}</b>${pathOf(l.parent_id) ? `<span class="muted"> · ${esc(pathOf(l.parent_id))}</span>` : ''}` : '<span class="muted">fără loc</span>';
  return `<a class="card" href="#item/${esc(it.id)}" style="text-decoration:none">
    ${itemThumb(it)}
    <div class="col grow" style="gap:2px"><div class="name ln">${esc(it.name)}${it.qty > 1 ? ` <span class="muted">×${it.qty}</span>` : it.qty === 0 ? ' <span class="muted">×0</span>' : ''}${condBadge(it)}${(k => k ? ` <span class="muted small">· și în ${k === 1 ? 'alt loc' : `alte ${k} locuri`}</span>` : '')(twinsOf(it).length)}${nPhotos(it) > 1 ? ` <span class="muted small">· ${nPhotos(it)} poze</span>` : ''}</div>
    ${info ? `<div class="small ln">${info}</div>` : ''}
    ${where || it.out_note ? `<div class="small ln">${it.out_note ? `<span class="out">scos · ${esc(it.out_note)}</span>${where ? ' · ' : ''}` : ''}${where}</div>` : ''}${note ? `<div class="small" style="color:var(--warn)">${esc(note)}</div>` : ''}</div></a>`;
}
// what is in a place, everything at any depth: „5 obiecte”, or „gol” / „goală”
const inside = l => { const n = countIn(l.id); return n ? nr(n, 'obiect', 'obiecte') : ['car', 'site'].includes(l.kind) ? '' : FEM.has(l.kind) ? 'goală' : 'gol'; };
// A place in a list. o.path === false: the list already shows where it is (a tree, the places inside a place).
function locCard(l, act, o = {}) {
  const path = o.path === false ? '' : pathOf(l.parent_id);
  const what = path || [kindName(l), posText(l)].filter(Boolean).join(', ') + (l.size ? ' ' + l.size : '');
  return `<${act ? 'button' : 'a'} class="card ${l.full ? 'dim' : ''} ${S.picker && String(S.picker.sel) === String(l.id) ? 'sel' : ''}" ${act ? `data-act="${act}" data-id="${esc(l.id)}"` : `href="#loc/${esc(l.id)}" style="text-decoration:none"`}>
    ${placeIcon(l)}
    <div class="col grow" style="gap:2px"><div class="row ln" style="gap:8px">${codeBadge(l)}${addrBadge(l)}<span class="name">${esc(placeTitle(l))}</span>${ownerBadge(l)}</div>
    <div class="muted small ln">${esc([what, inside(l), l.full && fullWord(l)].filter(Boolean).join(' · '))}</div></div></${act ? 'button' : 'a'}>`;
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
    const same = h.same_id && itemOf(h.same_id), sl = same && loc(same.location_id), pl = !same && h.place_id && loc(h.place_id);
    const ids = new Set(h.ids.map(String)); if (same) ids.delete(String(same.id));
    const list = [...S.items.filter(i => ids.has(String(i.id))), ...r.items.filter(i => !ids.has(String(i.id)) && String(i.id) !== String(same?.id))];
    body = `<div class="row">${h.thumbUrl ? `<img class="thumb" src="${esc(h.thumbUrl)}" alt="">` : ''}<div class="muted grow">Pare a fi: <b>${esc(h.name)}</b>${h.belongs_to ? ` · ține de: <b>${esc(h.belongs_to)}</b>` : ''}</div><button class="chip" data-act="clearphoto">Șterge</button></div>
      ${same ? `<div class="sugg"><div class="label" style="color:var(--acc)">E în inventar</div>${itemCard(same)}
          ${sl ? `<div class="small">Locul lui: <b>${esc(placeTitle(sl))}</b>${posText(sl) ? ', ' + esc(posText(sl)) : ''}${pathOf(sl.parent_id) ? ` <span class="muted">· ${esc(pathOf(sl.parent_id))}</span>` : ''}</div>
          <a class="btn pri" href="#route/${esc(same.id)}">Cum ajungi, cu poze</a>` : '<div class="muted small">Nu i s-a pus încă un loc.</div>'}</div>`
      : pl ? `<div class="sugg"><div class="label" style="color:var(--acc)">Nu e în inventar. Locul potrivit</div>${locCard(pl)}${h.reason ? `<div class="small">${esc(h.reason)}</div>` : ''}
          <div class="grid2"><button class="btn pri" data-act="ph-add">Adaugă-l acolo</button><button class="btn" data-act="ph-addelse">Adaug-l în alt loc</button></div></div>`
      : `<div class="sugg"><div class="small">${h.reason ? esc(h.reason) : 'Nu știu sigur unde îi e locul.'}</div><button class="btn" data-act="ph-addelse">Adaugă-l în inventar</button></div>`}
      ${list.length ? `<div class="label">${same ? 'Și lucruri asemănătoare' : 'Lucruri asemănătoare'}</div><div class="cards">${list.map(it => itemCard(it)).join('')}</div>` : ''}`;
  } else if (q) {
    const r = search(q);
    body = `<div class="muted">${r.close ? `Nimic cu toate cuvintele. Cele mai apropiate: ${r.items.length}` : nResults(r.items.length + r.locs.length)}${r.newest ? ', cele mai noi întâi' : ''}</div><div class="cards">${r.locs.map(l => locCard(l)).join('')}${r.items.map(it => itemCard(it)).join('')}</div>`;
  } else {
    const noBoxes = !S.locations.some(l => l.kind === 'box');
    const recent = S.recent.map(loc).filter(l => l && (!S.site || String(siteOf(l.id)?.id) === String(S.site))).slice(0, 6);
    const latest = S.items.filter(it => !S.site || String(siteOf(it.location_id)?.id) === String(S.site)).slice(0, 6);
    const nTrip = tripEntries().length;
    const tile = (icon, label, attrs) => /^href=/.test(attrs) ? `<a class="tile" ${attrs}>${icon}<span>${label}</span></a>` : `<button class="tile" ${attrs}>${icon}<span>${label}</span></button>`;
    body = `${favChips()}${dropBlock()}${remBlock()}${seasonBlock()}
      ${loansCard()}
      ${nTrip ? `<a class="card" href="#trip" style="text-decoration:none"><div class="thumb">${I.truck}</div><div class="col grow" style="gap:2px"><b>Listă de drum: ${nTrip}</b><span class="muted small ln">De dus sau de adus între casă, Keller și hală</span></div></a>` : ''}
      ${alreadyBlock()}
      ${noBoxes ? `<div class="sugg"><div class="label" style="color:var(--acc)">Cum începi</div>
        <button class="card" data-act="plan"><b>1.</b><span class="grow">Plan de cutii: filmezi grămezile și rafturile, afli câte cutii și ce mărimi îți trebuie.</span></button>
        <button class="card" data-act="print-blank"><b>2.</b><span class="grow">Tipărești etichete goale (K-01, K-02…), pe foaie A4 sau la imprimanta de etichete, și le lipești pe cutii.</span></button>
        <button class="card" data-go="triage"><b>3.</b><span class="grow">Grămadă: o poză la mai multe lucruri, iar AI-ul le împarte pe cutii.</span></button></div>` : ''}
      <div class="tiles">${tile(I.shelf, 'Locuri și cutii', 'href="#places"')}${tile(I.car, 'Mașini și roți', 'href="#cars"')}${tile(I.folder, 'Acte și dosare', 'href="#acte"')}
        ${tile(I.tool, 'Stări: rezervă, de reparat', 'href="#stari"')}${tile(I.cam, 'Unde îi e locul?', 'data-act="findphoto"')}${tile(I.layers, 'Grămadă', 'data-go="triage"')}
        ${tile(I.clock, 'Ce nu mai folosești', 'href="#ordine"')}${tile(I.move, 'Ce merită mutat', 'href="#mutari"')}${tile(I.more, 'Mai mult', 'data-act="more" data-m="home" aria-haspopup="dialog"')}</div>
      ${recent.length ? `<div class="label">Folosite recent</div><div class="chips scroll">${recent.map(l => `<a class="chip" href="#loc/${esc(l.id)}" style="text-decoration:none">${l.kind === 'box' && l.code ? `<b>${esc(l.code)}</b> ` : ''}${esc(placeTitle(l))}</a>`).join('')}</div>` : ''}
      <div class="row"><h2 class="grow">Adăugate ultima dată</h2>${S.items.length ? `<a class="chip" href="#toate" style="text-decoration:none">${I.table}Toate (${S.items.filter(i => i.kind !== 'lucrare').length})</a>` : ''}</div>${latest.length ? `<div class="cards">${latest.map(it => itemCard(it)).join('')}</div>` : '<div class="muted">Încă nimic.</div>'}`;
  }
  return `<div class="top"><h1>Unde e?</h1><div class="row" style="gap:8px">${statusPill()}<a class="back" href="#settings" aria-label="Setări">${I.gear}</a></div></div>
    ${whoCard()}
    <div class="search">${I.search}<input id="q" type="search" placeholder="Caută: bormașină, Bohrmaschine…" value="${esc(S.q)}" aria-label="Caută" autocomplete="off"><button class="back" style="border:0;width:40px;height:40px" data-act="voice" aria-label="Spune ce cauți sau ce adaugi">${I.mic}</button><button class="back" style="border:0;width:40px;height:40px" data-act="findphoto" aria-label="Caută după poză">${I.cam}</button></div>
    ${siteChips()}${body}`;
}

// ---------------- kinds of things: their own fields ----------------
const kindSelect = (kind, scope) => `<label class="f">Tip<select data-kind="${scope}"><option value="">obiect obișnuit</option>${Object.entries(S.kinds).filter(([k, v]) => v.ai !== false || k === kind).map(([k, v]) => `<option value="${k}" ${kind === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>`;
// 1.5.8: for materials, screws and tools the size is what matters most: it comes right after what it is
const sizeField = (o, scope) => `<label class="f">Mărime<input data-cf="size" data-scope="${scope}" value="${esc(o.size || '')}" placeholder="${esc(S.kinds[o.kind]?.size_hint || '38, 4 persoane, 27 inch')}" autocomplete="off"></label>`;
const WIDE_SEL = { material: ['what', 'mat'], feronerie: ['what'], scula: ['what'] };   // 1.5.8: their names are long, so a whole row
function kindFields(kind, x, scope, o) {
  const k = S.kinds[kind]; if (!k) return '';
  const byPack = kind === 'medicament' && Array.isArray(x?.packs);   // 1.5.3: the opening day is kept on each box
  const at = o && SIZE_KINDS.has(kind) ? (kind === 'material' ? 2 : 1) : -1;   // after what it is (and its material)
  return `<div class="kf">${k.fields.map((f, i) => (i === Math.min(at, k.fields.length - 1) ? sizeField(o, scope) : '') + (() => {
    const v = (x || {})[f.k]; const a = `data-xk="${f.k}" data-scope="${scope}"`;
    if (byPack && f.k === 'opened') return '';
    if (f.type === 'car') {
      const cs = cars();
      return cs.length ? `<label class="f">${esc(f.label)}<select ${a}><option value="">—</option>${cs.map(c => `<option value="${esc(c.id)}" ${String(v) === String(c.id) ? 'selected' : ''}>${esc(carName(c))}</option>`).join('')}</select></label>`
        : `<div class="muted small" style="align-self:center">Adaugă mașina la „Mașini și roți”, ca s-o poți alege aici.</div>`;
    }
    if (f.type === 'ref' || f.type === 'packs' || f.type === 'obj' || f.hide) return '';   // a link kept by the app (the invoice of a job), the boxes of a medicine, 1.7.0 where a mail act came from: not typed here
    if (f.type === 'select') return `<label class="f${WIDE_SEL[kind]?.includes(f.k) ? ' wide' : ''}">${esc(f.label)}<select ${a}><option value=""></option>${f.options.map(([o, l]) => `<option value="${esc(o)}" ${v === o ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    if (f.type === 'check') return `<label class="chk"><input type="checkbox" ${a} ${v ? 'checked' : ''}><span>${esc(f.label)}</span></label>`;
    const type = f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text';
    return `<label class="f">${esc(f.label)}<input ${a} type="${type}" ${f.step ? `step="${f.step}" inputmode="decimal"` : ''} value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || '')}"></label>`;
  })()).join('')}</div>`;
}
function commonFields(o, scope) {
  const cond = !STOCK_KINDS.has(o.kind) || o.cond || o.cond_note, exp = !NO_EXPIRY.has(o.kind) || o.expires;   // 1.5.8: shown again when it has one
  return `<div class="kf">
    ${cond ? `<label class="f">Stare<select data-cf="cond" data-scope="${scope}">${S.conditions.map(([v, l]) => `<option value="${esc(v)}" ${(o.cond || '') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    <label class="f">Ce are sau ce lipsește<input data-cf="cond_note" data-scope="${scope}" value="${esc(o.cond_note || '')}" placeholder="ex. acumulatorul e defect, lipsește sursa" autocomplete="off"></label>` : ''}
    <label class="f">Al cui<input data-cf="owner" data-scope="${scope}" list="people" value="${esc(o.owner || '')}" placeholder="al casei"></label>
    ${SIZE_KINDS.has(o.kind) ? '' : sizeField(o, scope)}
    ${o.kind === 'medicament' && Array.isArray(o.extra?.packs) ? '<div class="muted small" style="align-self:center">Când expiră și când e deschisă: la fiecare cutie, mai sus.</div>'
      : o.kind === 'medicament' ? `<label class="f">Expiră (luna/anul)${MONTH_IN(`data-cf="expires" data-scope="${scope}" data-month="1"`, o.expires)}</label>`
      : exp ? `<label class="f">${o.kind === 'act' ? 'Valabil până pe' : 'Expiră pe'}<input data-cf="expires" data-scope="${scope}" type="date" value="${esc(o.expires || '')}"></label>` : ''}
    ${o.kind === 'aliment' ? `<div class="chips" style="align-self:end" role="group" aria-label="Expiră cam peste">${[[3, '3 luni'], [6, '6 luni'], [12, '1 an'], [24, '2 ani']].map(([m, l]) =>
      `<button class="chip" data-act="exp-in" data-m="${m}" data-scope="${scope}">${l}</button>`).join('')}</div>` : ''}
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
function readCommon(scope) {
  const o = {};
  document.querySelectorAll(`[data-scope="${scope}"][data-cf]`).forEach(el => {
    if (!el.dataset.month) { o[el.dataset.cf] = el.value.trim(); return; }
    const v = fromMonth(el.value, el.dataset.old);   // 1.5.5: a month; what cannot be read keeps the expiry it had
    if (!v && el.value.trim()) toast('Expirarea n-am înțeles-o: scrie luna și anul ca pe cutie, de exemplu 05/2028. A rămas cea de dinainte.', 5000);
    o[el.dataset.cf] = v || (el.value.trim() ? el.dataset.old || '' : '');
  });
  if (o.size && SIZE_KINDS.has($(`[data-kind="${scope}"]`)?.value)) o.size = sizeText(o.size);   // 1.5.8: as the server keeps it
  return o;
}
const detailsOpen = o => !!(o.kind || o.cond || o.cond_note || o.owner || o.size || o.expires);
const detailsBox = (o, scope) => `<details class="f" data-d="${scope}-kind" ${detailsOpen(o) ? 'open' : ''}><summary class="label" style="cursor:pointer">${['Tip', !STOCK_KINDS.has(o.kind) || o.cond || o.cond_note ? 'stare' : '', 'mărime', !NO_EXPIRY.has(o.kind) || o.expires ? 'expiră' : ''].filter(Boolean).join(', ')}${o.kind && S.kinds[o.kind] ? ': ' + esc(S.kinds[o.kind].label) : ''}</summary>
  <div class="col" style="margin-top:8px">${kindSelect(o.kind, scope)}<div class="kfs">${kindFields(o.kind, o.extra, scope, o)}${commonFields(o, scope)}</div>${scope === 'i' ? factFields(o) : ''}</div></details>`;
// 1.5.7: the answers about it, given when it was added: each can be changed, or cleared to drop it
const factFields = o => (o.extra?.facts || []).length ? `<div class="kf">${o.extra.facts.map(f => `<label class="f">${esc(cap(f.k))}<input data-fact="${esc(f.k)}" value="${esc(f.v)}" autocomplete="off"></label>`).join('')}</div>` : '';
const readFacts = () => [...document.querySelectorAll('#view [data-fact]')].map(el => ({ k: el.dataset.fact, v: el.value.trim() })).filter(f => f.v);

// 1.5.7: the AI's questions about this very thing (a mouse: how it is powered, whether it is complete, whether it works),
// answered with one tap; a second tap on the same answer takes it back
const askBox = p => (p.ask || []).length ? `<div class="sugg qbox" role="group" aria-label="Despre el"><div class="label">Despre el</div>${p.ask.map((q, i) =>
  `<div class="qa"><span class="q">${esc(q.q)}</span><div class="chips">${q.a.map(a => `<button class="chip ${p.answers?.[q.q] === a ? 'on' : ''}" data-act="p-ans" data-i="${i}" data-v="${esc(a)}" aria-pressed="${p.answers?.[q.q] === a}">${esc(a)}</button>`).join('')}</div></div>`).join('')}</div>` : '';
// what an answer changes: „Funcționează?” the condition, „E complet?” what is missing, a field of its kind (a cable's length)
function applyAnswer(p, q, v, prev) {
  const k = norm(q.k);
  if (k === 'stare') {
    const c = S.conditions.find(([key, label]) => norm(label) === norm(v) || (key && norm(key) === norm(v)));
    if (v && c) p.cond = c[0]; else if (!v && prev) p.cond = '';
  } else if (k === 'complet') {
    if (/^(lipses|nu are|fara)/.test(norm(v))) { p.cond_note = v; if (!p.cond) p.cond = 'incomplet'; }
    else if (prev && p.cond_note === prev) { p.cond_note = ''; if (p.cond === 'incomplet') p.cond = ''; }
  } else if (q.field === 'size') p.size = v || '';   // 1.5.8: a board's thickness
  else if (q.field) { p.extra ||= {}; if (v) p.extra[q.field] = v; else delete p.extra[q.field]; }
}
// the answers kept with the thing: all but the condition and a missing part (they have their own fields) and a field's
const askFacts = p => (p.ask || []).map(q => [q, p.answers?.[q.q]]).filter(([q, v]) => v && !q.field && norm(q.k) !== 'stare'
  && !(norm(q.k) === 'complet' && /^(lipses|nu are|fara)/.test(norm(v)))).map(([q, v]) => ({ k: q.k, v }));
function vNew() {
  const p = S.pending; if (!p) { location.hash = ''; return ''; }
  if (p.kind === 'aliment' && !p.loading && !p.extra?.made) p.extra = { ...(p.extra || {}), made: todayIso() };   // 1.5.8: „Pus pe”: today, also when the AI said it is food
  const top = p.suggestions?.[0]; const tl = top && loc(top.location_id);
  const others = (p.suggestions || []).slice(1).map(s => loc(s.location_id)).filter(Boolean);
  const chosen = p.target && loc(p.target);
  const nbPick = !chosen && p.nb_pick && p.new_box, nbPar = nbPick && loc(p.new_box.parent_id);
  const target = chosen || (nbPick ? null : tl);
  return `<div class="row">${backBtn('#')}<h2 class="grow">Obiect nou</h2>${statusPill()}</div>
    ${p.thumbUrl ? `<img class="big-photo" src="${esc(p.thumbUrl)}" alt="">${morePhotos(p)}` : `<button class="photo-add" data-act="p-photo">${I.cam}<span>Adaugă o poză (opțional)</span></button>`}
    ${p.loading ? spinner((p.more || []).length ? 'AI-ul se uită la poze…' : 'AI-ul se uită la poză…') : ''}
    ${retryBox(p, 'p-retry')}
    ${splitBox(p)}
    ${p.same_id && itemOf(p.same_id) && !p.sameSeen ? `<div class="sugg" style="border-color:var(--warn)"><b>Pare că îl ai deja</b>${itemCard(itemOf(p.same_id))}
      <div class="grid2"><a class="btn" href="#route/${esc(itemOf(p.same_id).id)}">Unde e</a><button class="btn" data-act="p-notsame">E altul, îl adaug</button></div>${joinBtn(p)}</div>` : ''}
    ${p.kind === 'medicament' && !p.loading ? medNew(p) : `<label class="f">Nume<input id="p-name" value="${esc(p.name)}" data-auto="${esc(autoNameOf(p.kind, p.extra, p.size))}" placeholder="${p.kind === 'roti' ? 'ex. Roți de iarnă pe jante de oțel' : p.kind === 'cablu' ? 'se face singur din capete' : ['material', 'feronerie'].includes(p.kind) ? 'se face singur din ce e și mărime' : p.kind === 'aliment' ? 'ce e înăuntru, ex. Gem de caise' : 'ex. Bormașină Bosch'}"></label>
    ${p.loading ? '' : askBox(p)}
    ${!p.loading && (p.labelFacts || []).length ? `<div class="sugg"><div class="label">Citit din poze</div>${factFields({ extra: { facts: p.labelFacts } })}</div>` : ''}
    <div class="row"><label class="f grow">Descriere<input id="p-desc" value="${esc(p.description || '')}"></label><label class="f" style="width:80px">Buc.<input id="p-qty" type="number" min="1" value="${p.qty || 1}"></label></div>
    <label class="f">Set (lucruri care merg împreună, opțional)<input id="p-set" value="${esc(p.set || '')}" placeholder="ex. Bormașină Bosch 18V"></label>
    <label class="f">De ținut minte (opțional)<input id="p-note" value="${esc(p.note || '')}" placeholder="ex. lipsește un burghiu" autocomplete="off"></label>
    ${p.loading ? '' : detailsBox(p, 'p')}`}
    ${chosen ? `<div class="sugg"><div class="label">Ai ales</div><div class="row">${codeBadge(chosen, true)}<div class="col" style="gap:2px"><b>${esc(placeTitle(chosen))}</b><span class="muted small">${esc(pathOf(chosen.parent_id))}</span></div></div>
        ${SPOT_KINDS.includes(chosen.kind) ? `<div class="chips"><button class="chip" data-act="p-spot">${I.pin} Unde exact? (în stânga, lângă ușă…)</button></div>` : ''}</div>`
      : nbPick ? `<div class="sugg"><div class="label">Ai ales</div><div class="row"><span class="code" style="background:#6B7178">NOUĂ</span><div class="col grow" style="gap:2px"><b>Cutie nouă: ${esc(p.new_box.theme)}</b><span class="muted small">${esc(nbPar ? 'în ' + pathOf(nbPar.id) : '')}</span></div></div>
        <div class="small">O fac când salvezi${nbPar || S.site ? `, cu eticheta ${esc(nextCode(nbPar ? nbPar.id : S.site))}` : ''}. Pune lucrul în ea și lipește-i eticheta.</div><div class="chips"><button class="chip" data-act="p-nbundo">Fără cutie nouă</button></div></div>`
      : tl ? `<div class="sugg"><div class="label" style="color:var(--acc)">Îți propun</div><div class="row">${codeBadge(tl, true)}<div class="col" style="gap:2px"><b>${esc(placeTitle(tl))}</b><span class="muted small">${esc(pathOf(tl.parent_id))}</span></div></div><div class="small">${esc(top.reason || '')}</div></div>` : ''}
    ${!chosen && !nbPick && others.length ? `<div class="label">Sau</div>${others.map(l => locCard(l, 'p-target')).join('')}` : ''}
    ${!chosen && !nbPick && p.new_box ? newBoxCard(p.new_box) : ''}
    <div class="grid2"><button class="btn" data-act="pick">Altă cutie / locație</button><button class="btn pri" data-act="p-save" ${target || nbPick ? '' : 'disabled'}>${target ? (target.kind === 'zone' ? 'Salvează aici' : 'Pune în ' + esc(SPOT_KINDS.includes(target.kind) ? target.name : target.code || target.name)) : nbPick ? 'Pune în cutia nouă' : 'Alege unde'}</button></div>`;
}

// what can be saved from a pile: the things kept and named, and whether each of them has a place
function triageState(t) {
  const nb = key => t.new_boxes.find(b => String(b.key) === String(key)) || { key, theme: 'Diverse', size: 'M', parent_id: S.site };
  const on = t.items.filter(x => x.on && x.name.trim()), n = on.length;
  const homeless = on.some(x => !x.location_id && x.new_box != null && !loc(nb(x.new_box).parent_id));
  const nowhere = on.filter(x => !x.location_id && x.new_box == null).length;
  return { nb, n, homeless, nowhere, ready: !!n && !homeless && !nowhere };
}
const saveLabel = n => `Salvează ${n} ${n === 1 ? 'lucru' : 'lucruri'}`;
function vTriage() {
  const t = S.triage; if (!t) { location.hash = ''; return ''; }
  const groups = {};
  t.items.forEach((x, i) => { const k = x.location_id ? 'L:' + x.location_id : x.new_box != null ? 'N:' + x.new_box : 'U'; (groups[k] ||= []).push(i); });
  const { nb, n, homeless, nowhere, ready } = triageState(t);
  const row = i => {
    const x = t.items[i], k = x.known_id && itemOf(x.known_id);
    const note = k ? (String(k.location_id) === String(x.location_id) ? (t.mode === 'ai' ? 'e deja în inventar: locul lui e aici' : 'deja notat aici') : `e trecut la ${pathOf(k.location_id) || 'fără loc'}: îl mut`) : '';
    const adv = t.mode === 'ai' && x.advice;
    return `<div class="t-row"><div class="row" style="gap:6px"><input type="checkbox" data-act="t-chk" data-i="${i}" ${x.on ? 'checked' : ''} aria-label="Păstrează">${x.thumb ? `<img class="t-th" src="${esc(x.thumb)}" alt="">` : ''}<input class="grow t-in" data-act="t-name" data-i="${i}" value="${esc(x.name)}" placeholder="ce e" aria-label="Nume"><span class="muted small">×${x.qty || 1}</span><button class="chip" data-act="t-move" data-i="${i}">${x.location_id || x.new_box != null ? 'Altundeva' : 'Unde?'}</button></div>
      ${note || adv ? `<div class="small t-note">${note ? `<span class="known">${esc(note)}</span>` : ''}${adv ? `<span class="muted">${esc(x.advice)}</span>` : ''}</div>` : ''}</div>`;
  };
  const block = ([k, idxs]) => {
    if (k === 'U') return `<div class="sugg" style="border-color:var(--warn)"><div class="row"><b class="grow">Încă fără loc</b><button class="chip on" data-act="t-all">Toate într-un loc</button></div><div class="list">${idxs.map(row).join('')}</div></div>`;
    const isNew = k.startsWith('N:'), l = !isNew && loc(k.slice(2)), b = isNew && nb(k.slice(2));
    const head = isNew
      ? `<div class="row"><span class="code" style="background:#6B7178">NOUĂ</span><div class="col grow" style="gap:2px"><b>Cutie nouă: ${esc(b.theme)}</b><span class="muted small">${esc([b.size, pathOf(b.parent_id) || 'fără loc'].filter(Boolean).join(' · '))}</span></div></div>`
      : `<div class="row">${codeBadge(l)}<div class="col grow" style="gap:2px"><b>${t.mode === 'ai' ? 'Du în ' : ''}${esc(placeTitle(l))}</b><span class="muted small">${esc([pathOf(l?.parent_id), posText(l)].filter(Boolean).join(' · '))}</span></div></div>`;
    return `<div class="sugg" style="border-color:${isNew ? '#6B7178' : 'var(--acc)'}">${head}<div class="list">${idxs.map(row).join('')}</div>
      ${isNew ? `<div class="chips">${loc(b.parent_id) && loc(b.parent_id).kind !== 'site' && !loc(b.parent_id).full ? `<button class="chip" data-act="t-nbflat" data-key="${esc(b.key)}">Fără cutie: direct în ${esc(placeTitle(loc(b.parent_id)))}</button>` : ''}<button class="chip ${loc(b.parent_id) ? '' : 'on'}" data-act="t-nbedit" data-key="${esc(b.key)}">${loc(b.parent_id) ? 'Schimbă tema sau locul cutiei' : 'Alege unde stă cutia nouă'}</button></div>` : ''}</div>`;
  };
  const order = Object.entries(groups).sort((a, b) => (a[0] === 'U') - (b[0] === 'U'));
  return `<div class="row">${backBtn(t.back || '#')}<h2 class="grow">Grămadă</h2>${statusPill()}</div>
    <img class="big-photo" src="${esc(t.thumbUrl)}" alt="">
    <div class="seg" role="radiogroup" aria-label="Ce faci cu ele">${TRIAGE_MODES.map(([v, , short]) => `<button class="${t.mode === v ? 'on' : ''}" data-act="t-mode" data-id="${v}" role="radio" aria-checked="${t.mode === v}">${short}</button>`).join('')}</div>
    <div class="muted small">${t.mode === 'here' ? (t.here ? `Rămân în <b>${esc(pathOf(t.here))}</b>. Le notez acolo; ce era trecut în altă parte se mută aici. <button class="chip" data-act="t-here">Alt loc</button>` : '<button class="chip on" data-act="t-here">Alege unde sunt</button>')
      : t.mode === 'ai' ? 'Fiecare grup e un loc: du lucrurile acolo. Sub fiecare lucru, ce zice AI-ul.' : 'Alegi tu locul: tot deodată („Toate într-un loc”) sau pe rând („Unde?”).'}</div>
    ${t.loading ? spinner(t.mode === 'ai' ? 'AI-ul recunoaște lucrurile și le împarte pe locuri…' : 'AI-ul recunoaște lucrurile…') : ''}
    ${retryBox(t, 't-retry')}
    ${order.map(block).join('')}
    ${t.loading ? '' : `<button class="chip" data-act="t-addrow" style="align-self:flex-start">+ Adaug eu ceva</button>`}
    ${!t.loading && t.items.length ? `${homeless ? '<div class="muted small">Mai trebuie ales unde stă cutia nouă.</div>' : ''}${nowhere ? `<div class="muted small">Mai alege locul pentru ${nowhere === 1 ? 'un lucru' : nowhere + ' lucruri'}.</div>` : ''}
      <button class="btn pri" data-act="t-save" ${ready ? '' : 'disabled'}>${saveLabel(n)}</button>` : ''}`;
}

function vScanRes() {
  const sc = S.scan; if (!sc) { location.hash = ''; return ''; }
  const single = sc.mode === 'box';
  const l0 = single && loc(sc.boxes[0]?.location_id);
  const rows = (arr, b) => arr.map((x, i) => `<div><input type="checkbox" data-act="s-chk" data-b="${b}" data-i="${i}" ${x.on ? 'checked' : ''} aria-label="Adaugă"><input class="grow" style="font:inherit;border:0;padding:6px;min-width:0" data-act="s-name" data-b="${b}" data-i="${i}" value="${esc(x.name)}" aria-label="Nume"><input type="number" min="1" style="width:56px;font:inherit;padding:6px" data-act="s-qty" data-b="${b}" data-i="${i}" value="${x.qty || 1}" aria-label="Bucăți"></div>`).join('');
  return `<div class="row">${backBtn(l0 ? '#loc/' + l0.id : '#')}<h2 class="grow">${single ? 'Verificare: ' + esc(placeTitle(l0) || 'loc') : 'Ce am văzut pe raft'}</h2>${statusPill()}</div>
    ${sc.loading ? spinner('AI-ul compară ce vede cu inventarul…') : ''}
    ${retryBox(sc, 's-retry')}
    ${sc.boxes.map((b, bi) => { const l = b.location_id && loc(b.location_id); return `<div class="sugg">
      <div class="row">${l ? codeBadge(l) : `<span class="code" style="background:#6B7178">${esc(b.code || 'NOUĂ')}</span>`}<b class="grow">${l ? esc(placeTitle(l)) : 'Cutie încă neînregistrată (o creez)'}</b></div>
      ${b.seen.length ? `<div class="small">Văzute, totul în regulă: ${b.seen.map(itemName).map(esc).join(', ')}</div>` : ''}
      ${b.new.length ? `<div class="label">Noi ${single ? 'aici' : 'în cutie'}</div><div class="list">${rows(b.new, bi)}</div>` : ''}
      <button class="chip" data-act="s-addrow" data-b="${bi}" style="align-self:flex-start">+ Adaug eu ceva</button>
      ${b.unseen.length ? `<div class="label">Nu le-am văzut${single ? '' : ' (în film se văd doar din afară)'}</div><div class="muted small">Bifează doar ce chiar nu mai e ${single ? 'aici' : 'în cutie'}.</div><div class="list">${b.unseen.map(id => `<div><input type="checkbox" data-act="s-gone" data-b="${bi}" data-id="${esc(id)}" ${b.gone[id] ? 'checked' : ''} aria-label="Nu mai e aici"><span class="grow">${esc(itemName(id))}</span></div>`).join('')}</div>` : ''}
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
  const bad = new Set((pk.exclude || []).map(String));
  const list = S.locations.filter(l => l.kind !== 'site' && inSite(l) && !bad.has(String(l.id)) && (!pk.containersOnly || l.kind !== 'car'))
    .sort((a, b) => ((pk.prefer || []).includes(String(b.id)) - (pk.prefer || []).includes(String(a.id))) || (a.full - b.full) || pathOf(a.id).localeCompare(pathOf(b.id)));
  const sel = pk.sel && loc(pk.sel);
  return `<div class="row">${backBtn(pk.back || '#')}<h2 class="grow">${esc(pk.title || 'Unde pui?')}</h2></div>
    ${siteChips('site')}
    <div class="grid2"><button class="btn" data-act="pk-qr">Scanez QR-ul</button><button class="btn" data-act="mb-new">+ Loc nou${S.site ? ' aici' : ''}</button></div>
    ${pk.allowSite ? (S.site ? [loc(S.site)] : sites()).map(st => `<button class="card ${String(pk.sel) === String(st.id) ? 'sel' : ''}" data-act="pk-sel" data-id="${st.id}"><div class="thumb">${I.shelf}</div><b>Direct în ${esc(st.name)}</b></button>`).join('') : ''}
    ${list.length ? `<div class="cards">${list.map(l => locCard(l, 'pk-sel')).join('')}</div>` : '<div class="muted">Niciun loc aici încă. Fă unul nou.</div>'}
    <button class="btn pri" data-act="pk-ok" ${sel ? '' : 'disabled'} style="position:sticky;bottom:16px">${sel ? 'Alege ' + esc(sel.code || sel.name) : 'Alege un loc'}</button>`;
}

function vLoc(id) {
  const l = loc(id); if (!l) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`;
  if (l.kind === 'car') return vCar(l);
  touchRecent(l.id);
  const docs = isDocPlace(l), lid = esc(l.id), hid = pagesHidden();
  const items = S.items.filter(i => String(i.location_id) === String(l.id) && !hid.has(String(i.id)))
    .sort((a, b) => docs ? String(b.extra?.date || '').localeCompare(String(a.extra?.date || '')) || b.created - a.created : 0);
  const kids = kidsOf(l.id), stack = stackOf(l), bays = baysOf(l), other = kids.filter(k => !stack.includes(k) && !isFront(k) && !bays.includes(k));
  const front = l.kind === 'cupboard' ? frontCells(l) : [], fstep = frontStep(l.id), rstep = !isRack(l) && rackStep(l.id);   // 1.5.2: drawn from the front
  const condMode = String(S.condAt) === String(l.id);
  const pt = posText(l);
  const unit = UNIT_KINDS.includes(l.kind) && !isLevel(l);
  const sel = S.sel && String(S.sel.at) === String(l.id);
  const about = [kindName(l) + (pt ? ', ' + pt : ''), l.size && 'mărime ' + l.size, inside(l), l.full && `<b>${fullWord(l)}</b>`, l.conditions, l.season && 'de sezon: ' + l.season, l.level && !isLevel(l) && 'nivelul ' + l.level]
    .filter(Boolean).map(x => /^<b>/.test(x) ? x : esc(x)).join(' · ');
  const levelWordPl = shelfy(l) ? 'Rafturi și sertare' : stack.some(k => k.kind === 'drawer') ? 'Niveluri și sertare' : 'Niveluri';
  const levelChips = !unit ? '' : shelfy(l)
    ? `<button class="chip" data-act="l-level" data-k="shelf" data-id="${lid}">${I.plus} Raft</button><button class="chip" data-act="l-level" data-k="drawer" data-id="${lid}">${I.plus} Sertar</button>`
    : `<button class="chip" data-act="l-level" data-k="shelf" data-id="${lid}">${I.plus} Nivel</button>${l.kind === 'shelf' ? `<button class="chip" data-act="l-level" data-k="drawer" data-id="${lid}">${I.plus} Sertar</button>` : ''}`;
  return `<div class="row">${backBtn(l.parent_id ? '#loc/' + l.parent_id : '#places')}<div class="muted small grow ln">${esc(pathOf(l.parent_id))}</div>${starBtn('l', l.id)}${statusPill()}</div>
    <div class="row">${codeBadge(l, true)}${addrBadge(l, true)}<div class="col grow" style="gap:2px"><h1 style="font-size:22px">${esc(placeTitle(l))}</h1>
      <span class="muted small">${about}</span>${ownerBadge(l) ? `<span>${ownerBadge(l)}</span>` : ''}</div></div>
    ${actBar([actBtn(I.edit, 'Editează', `href="#place/${lid}"`),
      l.kind === 'site' ? '' : actBtn(I.move, 'Mută', `data-act="l-move" data-id="${lid}"`),
      l.kind === 'site' ? '' : actBtn(I.print, 'Etichetă', `data-act="${l.code ? 'l-print' : 'l-code'}" data-id="${lid}"`),
      kids.length || items.length ? actBtn(I.cube, '3D', `href="#view3d/${lid}"`) : '',
      moreBtn('loc', l.id)])}
    ${fstep ? frontMini(fstep, '#loc/' + (String(fstep.id) === String(l.id) ? fstep.parent_id : fstep.id)) : ''}
    ${rstep ? rackMini(rstep, '#loc/' + rackAt(rstep).rack.id) : ''}
    ${l.trip_to ? `<div class="small">Pe lista de drum: du în <b>${esc(pathOf(l.trip_to))}</b></div>` : ''}
    ${l.kind === 'site' ? '' : expiryBlock(l)}
    ${docs || l.extra?.inbox ? scansBanner(l) : ''}${l.extra?.inbox ? `<div class="pg-ban">${I.flag}<span class="grow">Aici se adună hârtiile noi. Le fotografiezi pe rând și îți spun în ce dosar merge fiecare.</span><button class="chip" data-act="l-sort" data-id="${lid}">Sortează-le</button></div>` : ''}
    ${l.kind === 'folder' ? seriesLine(l) : ''}${movedAway(l)}${docs ? misfiledBlock(items) : ''}
    ${sel ? '' : `<div class="label">Adaugă aici</div><div class="adds${docs ? ' docs' : ''}">${docs
      ? `<button class="btn pri" data-act="l-scan" data-id="${lid}">${I.layers}<span>Răsfoiește</span></button><button class="btn" data-act="l-add" data-id="${lid}">${I.cam}<span>Un act</span></button>`
      : `<button class="btn pri" data-act="l-add" data-id="${lid}">${I.cam}<span>Cu poză</span></button><button class="btn pri" data-act="l-voice" data-id="${lid}">${I.mic}<span>Vocal</span></button>`}
      <button class="btn" data-act="l-child" data-id="${lid}">${I.plus}<span>${docs ? 'Dosar, loc' : 'Cutie, loc'}</span></button></div>`}
    ${placePhoto(l) ? markedPhoto(l) : ''}
    ${front.length ? `<div class="row"><h2 class="grow">Din față</h2>${holoOn() ? '' : `<button class="chip ${S.cb3d ? 'on' : ''}" data-act="cb-3d" aria-pressed="${!!S.cb3d}">3D</button>`}<a class="chip" href="#front/${lid}">${I.edit} Schimbă forma</a></div>
      ${holoOn() || S.cb3d ? Holo.cupboard(l, front) : `${frontHtml(front)}<div class="muted small">Atinge o ușă, un sertar sau vitrina: vezi ce e înăuntru.</div>`}` : ''}
    ${bays.length ? `<div class="row"><h2 class="grow">Din față</h2><button class="chip" data-act="r-bay" data-id="${lid}">${I.plus} Deschidere</button><button class="chip" data-act="r-copy" data-id="${lid}">Copiază</button></div>
      ${rackHtml(l)}<div class="muted small">${esc(rackLegend(l))}</div>` : ''}
    ${stack.length || (unit && !front.length && !bays.length) ? `<div class="row"><h2 class="grow">${levelWordPl}</h2>${levelChips}</div>
      ${stack.length ? `<div class="stack ${l.kind}">${stack.map(stackRow).join('')}</div>` : `<div class="muted small">${shelfy(l) ? 'Niciun raft încă.' : 'Niciun nivel încă.'}${l.kind === 'cupboard' ? ` Are uși cu sertare în spate sau o vitrină? <a href="#front/${lid}">Desenează-l din față</a>.` : ''}</div>`}` : ''}
    ${sel ? selBlock(l, items, other) : `${other.length ? `<div class="row"><h2 class="grow">Conține <span class="muted small">${other.length}</span></h2>${other.some(k => k.kind === 'folder') ? `<button class="chip" data-act="l-folder" data-id="${lid}">${I.plus} Dosar nou</button>` : ''}</div><div class="cards">${other.map(k => locCard(k, null, { path: false })).join('')}</div>` : ''}
    ${items.length ? `<div class="row"><h2 class="grow">${docs ? 'Acte' : 'Obiecte'} <span class="muted small">${items.length}</span></h2><button class="chip ${condMode ? 'on' : ''}" data-act="cond-mode" data-id="${lid}">${condMode ? 'Gata cu stările' : 'Stare la fiecare'}</button></div>
      ${condMode ? `<div class="list">${items.map(condRow).join('')}</div>` : `<div class="cards">${items.map(it => itemCard(it, '', { here: true })).join('')}</div>`}` : stack.length || other.length || front.length || bays.length ? '' : `<div class="muted">${docs ? 'Niciun act încă.' : FEM.has(l.kind) ? 'Goală încă.' : 'Gol încă.'}</div>`}`}`;
}
// „⋯ Mai mult” on the home screen
function homeMenu() {
  return [mRow(I.table, 'Toate obiectele, într-un tabel', 'href="#toate"'), mRow(I.swap, 'Împrumuturi' + (loans().length ? ` (${loans().length})` : ''), 'href="#imprumut"'),
    mRow(I.trash, 'Coș de gunoi' + (S.trash.length ? ` (${S.trash.length})` : ''), 'href="#cos"'),
    mRow(I.grid, 'Plan de cutii', 'data-act="plan"'), mRow(I.bell, 'Mementouri pe telefon', 'href="#notify"'),
    mRow(I.cam, 'Las un lucru (cu poză)', 'data-act="dr-try"'), mRow(I.pin, 'Lucruri lăsate de alții', 'href="#predare"'),
    ...sites().map(st => mRow(I.cube, 'Vedere 3D: ' + esc(st.name), `href="#view3d/${esc(st.id)}"`)),
    mRow(I.print, 'Etichete noi, goale', 'data-act="print-blank"'),
    standalone() || onTailnet() ? '' : mRow(I.phone, 'Pe telefon, și fără semnal', 'href="#phone"'),
    mRow(I.gear, 'Setări', 'href="#settings"')].join('');
}
// „⋯ Mai mult” on the page of a place: what is used more rarely
function placeMenu(l) {
  const lid = esc(l.id), docs = isDocPlace(l), kids = kidsOf(l.id), stack = stackOf(l);
  const loose = S.items.filter(i => String(i.location_id) === String(l.id)).length + kids.filter(k => !stack.includes(k)).length;
  const nxt = l.kind === 'folder' && nextFolder(l);
  return [...(docs ? [mRow(I.check, 'Alege mai multe acte: tipărește sau șterge', `data-act="l-select" data-id="${lid}"`),
    mRow(I.layers, 'Acte pe rând: câte o poză de act', `data-act="l-burst" data-id="${lid}"`), mRow(I.doc, 'PDF din mail', `data-act="l-pdf" data-id="${lid}"`),
    mRow(I.mic, 'Adaugă vocal', `data-act="l-voice" data-id="${lid}"`)] : [mRow(I.layers, 'Lucruri pe rând, cu poze', `data-act="l-burst" data-id="${lid}"`),
      mRow(I.grid, 'Mai multe lucruri dintr-o poză', `data-act="l-pile" data-id="${lid}"`)]),
    l.kind === 'folder' && !nxt ? mRow(I.plus, `Dosar nou în continuare: „${esc(contName(l.name))}”`, `data-act="l-cont" data-id="${lid}"`) : '',
    ['drawer', 'box', 'folder'].includes(l.kind) || l.extra?.inbox ? mRow(I.flag, l.extra?.inbox ? 'Nu mai e locul hârtiilor noi' : 'Aici se adună hârtiile noi', `data-act="l-inbox" data-id="${lid}"`) : '',
    stack.length ? mRow(I.image, `Poze la ${shelfy(l) ? 'rafturi' : 'niveluri'}, pe rând`, `data-act="l-kidphotos" data-id="${lid}"`) : '',
    l.kind === 'cupboard' ? mRow(I.grid, frontCols(l).length ? 'Schimbă forma dulapului' : 'Forma dulapului: uși, sertare, vitrină', `href="#front/${lid}"`) : '',
    l.kind === 'cupboard' && frontCols(l).length ? mRow(I.print, 'Etichete pentru uși și sertare', `data-act="front-labels" data-id="${lid}"`) : '',
    l.kind === 'shelf' && !isLevel(l) && !isBay(l) ? mRow(I.plus, baysOf(l).length ? 'Încă o deschidere' : 'Raft lung: împarte în deschideri', `data-act="r-bay" data-id="${lid}"`) : '',
    isRack(l) ? mRow(I.layers, 'Copiază raftul (de ex. pentru vizavi)', `data-act="r-copy" data-id="${lid}"`) : '',
    isRack(l) ? mRow(I.print, 'Etichete pentru fiecare nivel', `data-act="r-labels" data-id="${lid}"`) : '',
    mRow(I.cam, placePhoto(l) ? 'Altă poză la loc' : 'Poză la loc', `data-act="l-photo" data-id="${lid}"`),
    placePhoto(l) && kids.length ? mRow(I.pin, 'Arată pe poză unde e fiecare', `href="#marks/${lid}"`) : '',
    mRow(I.check, 'Verifică cu o poză', `data-act="l-scanbox" data-id="${lid}"`),
    mRow(I.video, 'Filmează', `data-act="l-film" data-id="${lid}"`),
    loose > 1 && !S.sel ? mRow(I.move, 'Mută mai multe', `data-act="sel-start" data-id="${lid}"`) : '',
    mRow(I.flag, l.full ? 'Mai are loc' : 'Marchează ' + fullWord(l), `data-act="l-full" data-id="${lid}"`),
    l.kind === 'site' ? '' : l.trip_to ? mRow(I.truck, 'Scoate de pe lista de drum', `data-act="trip-rm" data-k="loc" data-id="${lid}"`) : mRow(I.truck, 'Pe lista de drum', `data-act="l-trip" data-id="${lid}"`),
    l.code ? mRow(I.print, 'Etichetă pe foaie A4', `href="${esc(pageUrl('labels', { ids: l.id }))}" target="_blank"`)
      : l.kind === 'site' ? '' : mRow(I.print, 'Cod nou și etichetă, de lipit înăuntru', `data-act="l-code" data-id="${lid}"`),
    'NDEFReader' in window ? mRow(I.tag, l.nfc ? 'NFC legat ✓' : 'Leagă un tag NFC', `data-act="l-nfc" data-id="${lid}"`) : '',
    mRow(I.trash, 'Șterge ' + kindArt(l), `data-act="l-del" data-id="${lid}"`, 'danger')].join('');
}
// 1.5.1: on the page of a place (a drawer with medicines, a shelf with sprays), what in it has expired or expires within 30 days
function expiryBlock(l) {
  const ids = new Set([String(l.id), ...descOf(l.id).map(x => String(x.id))]), today = todayIso(), soon = addDays(today, 30);
  const list = S.items.filter(i => ids.has(String(i.location_id)) && !i.out_note && i.kind !== 'act')   // 1.7.5: papers are kept
    .map(i => [i, effExp(i)]).filter(([, e]) => e && e <= soon)
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  if (!list.length) return '';
  const gone = list.filter(([, e]) => e < today).length, near = list.length - gone;
  const days = e => { const n = Math.round((new Date(e + 'T12:00:00') - new Date(today + 'T12:00:00')) / 864e5); return n === 0 ? 'azi' : n === 1 ? 'mâine' : `în ${n} zile`; };
  const head = [gone && (gone === 1 ? 'un lucru a expirat' : `${gone} lucruri au expirat`), near && (near === 1 ? 'unul expiră curând' : `${near} expiră curând`)].filter(Boolean).join(', ');
  const rows = list.slice(0, 8).map(([i, e]) => {
    const late = e < today, inner = String(i.location_id) !== String(l.id) ? loc(i.location_id) : null;
    return `<a class="exp-row ${late ? 'gone' : ''}" href="#item/${esc(i.id)}"><b class="grow">${esc(i.name)}${inner ? ` <span class="muted small">· ${esc(placeTitle(inner))}</span>` : ''}</b>
      <span class="small">${late ? 'expirat pe ' + fmtDate(e) : (e !== i.expires ? 'bun până pe ' : 'expiră pe ') + fmtDate(e) + ', ' + days(e)}</span></a>`;
  }).join('');
  const meds = list.some(([i, e]) => e < today && i.kind === 'medicament');
  return `<div class="expw ${gone ? 'gone' : ''}"><b>Atenție: ${head}</b><div class="exp-list">${rows}</div>
    ${list.length > 8 ? `<div class="small muted">și încă ${list.length - 8}</div>` : ''}
    ${meds ? '<div class="small">Medicamentele expirate nu se aruncă în chiuvetă sau la WC: întreabă la farmacie unde le duci.</div>' : ''}</div>`;
}
// papers: a folder, or a place inside one (a section of a binder)
const isDocPlace = l => !!l && routeSteps(l.id).some(x => x.kind === 'folder');
// a thing with its condition, changed right in the list
const condRow = it => `<div class="cond-row"><a href="#item/${esc(it.id)}" class="grow" style="min-width:0;color:inherit"><b>${esc(it.name)}</b>${it.qty > 1 ? ` <span class="muted">×${it.qty}</span>` : ''}</a>
  <select data-act="cond-set" data-id="${esc(it.id)}" aria-label="Starea: ${esc(it.name)}">${S.conditions.map(([v, t]) => `<option value="${esc(v)}" ${(it.cond || '') === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
  <input data-act="cond-note" data-id="${esc(it.id)}" value="${esc(it.cond_note || '')}" placeholder="ce are, ce lipsește" aria-label="Ce are sau ce lipsește: ${esc(it.name)}" autocomplete="off"></div>`;
// photos in a row: each photo a new thing (or paper) in this place; the AI names and fills them in the background
const PLACEHOLDER = /^(Act nou, de citit|Lucru nou, de recunoscut|Lăsat de .+)$/;   // 1.5.15: left by someone, not named yet
async function burstAdd(lid) {
  const l = loc(lid); if (!l) return;
  const docs = isDocPlace(l);
  const groups = await camera('burst', docs ? 'Fotografiază fiecare act. „+ Pagină” adaugă încă o pagină la actul de dinainte.'
    : 'Fotografiază fiecare lucru, pe rând. „+ Poză” mai face o poză lucrului de dinainte (eticheta, spatele). AI-ul le dă nume și le completează.', { hi: docs, more: docs ? '+ Pagină' : '+ Poză' });
  if (!Array.isArray(groups) || !groups.length) return;
  for (const g of groups) {   // 1.5.10: all the photos of one thing in one go, so that the AI reads them together
    const cid = uid(), [first, ...rest] = g;
    await enqueue({ t: 'item', data: { client_id: cid, name: docs ? 'Act nou, de citit' : 'Lucru nou, de recunoscut', qty: 1, tags: '', location_id: l.id, kind: docs ? 'act' : '', extra: {}, auto: true },
      blob: first, more: rest, moreThumbs: await Promise.all(rest.map(async b => blobToDataUrl(await shrink(b, 480, 0.7)))), thumbUrl: await blobToDataUrl(await shrink(first, 480, 0.7)) }, () => {});
  }
  render();
  const n = groups.length, what = docs ? (n === 1 ? 'act' : 'acte') : (n === 1 ? 'lucru' : 'lucruri');
  toast(`Am pus ${n} ${what} în ${placeTitle(l)}. ${S.online ? 'AI-ul le citește acum; verifică-le apoi.' : 'AI-ul le citește când revine semnalul.'}`, 6000);
}
// ---------------- 1.5.9: a binder's papers sheet after sheet, the drawer of new papers, PDFs from mail ----------------
/* „Răsfoiește”: the camera stays open over the binder. When the sheet has stood still for a moment and something moved
   since the last photo (the page was turned), it takes the photo by itself, with a beep. A photo that came out blurred is
   taken again. The pages go to the server like any act, with their batch; once all of them are there, the AI reads them
   a few at a time: where an act ends, what it is, and where it belongs. Nothing stays in the phone's gallery. */
const PAGE_NAME = 'Act nou, de citit';
const SCAN_TIP = 'Ține telefonul deasupra foii, cu toată foaia în cadru. Când stă nemișcată fac poza singur, cu un bip; apoi întorci foaia.';
// a small grey copy of what the camera sees, to tell whether the sheet stands still
function grayOf(src, w, ctx) {
  const vw = src.videoWidth || src.width, vh = src.videoHeight || src.height;
  if (!vw || !vh) return null;
  const h = Math.max(1, Math.round(w * vh / vw));
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) { ctx.canvas.width = w; ctx.canvas.height = h; }
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return g;
}
const frameDiff = (a, b) => { if (!a || !b || a.length !== b.length) return 255; let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
function canvasOf(src, max) {
  const w = src.videoWidth || src.width, h = src.videoHeight || src.height, k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c;
}
const jpegOf = (c, q) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
/* how sharp a page is: on the edges of the letters, the second derivative against the first one (a blurred photo has
   soft edges, so the ratio falls: about 0.8 sharp, 0.4 a little blurred, under 0.26 unreadable); and whether a lamp's
   reflection burnt a part of it white (in a 12 × 12 grid: one cell almost all white, most cells not) */
function pageQuality(c) {
  const w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data, g = new Int16Array(w * h);
  const cw = Math.ceil(w / 12), ch = Math.ceil(h / 12), cells = new Uint32Array(144);
  let white = 0;
  for (let i = 0, j = 0; j < g.length; i += 4, j++) {
    g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    if (d[i] > 251 && d[i + 1] > 251 && d[i + 2] > 251) { white++; cells[Math.min(11, Math.floor(j / w / ch)) * 12 + Math.min(11, Math.floor((j % w) / cw))]++; }
  }
  let lap = 0, grad = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let k = y * w + 1, e = y * w + w - 1; k < e; k++) {
    const gr = Math.abs(g[k + 1] - g[k - 1]) + Math.abs(g[k + w] - g[k - w]);
    if (gr > 40) { lap += Math.abs(4 * g[k] - g[k - 1] - g[k + 1] - g[k - w] - g[k + w]); grad += gr; n++; }
  }
  // a reflection is a white spot on a page that is otherwise not white: a page all bright (much light, white paper) is no glare
  const fr = [...cells].map(x => x / (cw * ch)).sort((a, b) => a - b);
  return { sharp: n > 200 ? lap / grad : null, glare: white / (w * h) > 0.006 && fr[143] > 0.6 && fr[72] < 0.1 };
}
// a short beep and a buzz when a page is in; two lower ones when it should be taken again
function beeper() {
  let ac = null; try { ac = new (window.AudioContext || window.webkitAudioContext)(); ac.resume?.(); } catch { }
  const beep = (hz = 1320, ms = 70, n = 1) => {
    try { navigator.vibrate?.(n > 1 ? [40, 70, 40] : 35); } catch { }
    if (!ac) return;
    for (let i = 0; i < n; i++) {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * (ms + 70) / 1000;
      o.frequency.value = hz; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + ms / 1000 + 0.03);
    }
  };
  beep.close = () => { try { ac?.close(); } catch { } };
  return beep;
}
// the screen stays on while the pages are photographed (also from inside Home Assistant's page)
async function keepAwake() {
  let top = null; try { top = window.top.navigator; } catch { }
  for (const nav of [navigator, top]) { try { if (nav?.wakeLock) return await nav.wakeLock.request('screen'); } catch { } }
  return null;
}
// the camera over a binder: returns the pages (Blob[]), in order, or null
async function scanCamera(title) {
  const files = async () => { const f = await pickFiles({ multiple: true, capture: !desk() }); return f.length ? f : null; };
  if (!canStream() || (desk() && !(await hasCam()))) return files();
  const beep = beeper();   // made now, while the tap that opened it counts: otherwise a phone may play no sound
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false }); }
  catch { beep.close(); toast('Nu am acces la cameră', 2500); return files(); }
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() || {};
  if (caps.focusMode?.includes?.('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => { });
  const ov = document.createElement('div'); ov.className = 'cam scan';
  ov.innerHTML = `<video autoplay playsinline muted></video>
    <div class="msg"><div>${esc(title)}</div><div class="scan-tip" data-x="tip">${esc(SCAN_TIP)}</div></div>
    <div class="scan-bar">${caps.torch ? '<button class="chip" data-x="torch">Lanternă</button>' : ''}<button class="chip on" data-x="auto" aria-pressed="true">Poză singură</button><button class="chip" data-x="redo" disabled>Refă ultima</button></div>
    <div class="scan-strip" data-x="strip"></div>
    <div class="ctl"><button class="btn" data-x="close">Gata</button><button class="shutter" data-x="shot" aria-label="Fă poza acum"></button><span class="scan-n" data-x="count">0 pagini</span></div>`;
  document.body.append(ov);
  const v = ov.querySelector('video'); v.srcObject = stream;
  const lock = await keepAwake();
  return new Promise(resolve => {
    const pages = [], tiny = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), mid = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    let auto = true, prev = null, last = null, still = 0, moved = true, busy = false, done = false, tries = 0, lim = 3, shaky = 0, torch = false;
    const $x = k => ov.querySelector(`[data-x=${k}]`);
    const tip = (t, warn) => { const e = $x('tip'); e.textContent = t || SCAN_TIP; e.classList.toggle('warn', !!warn); };
    const paint = () => {
      $x('count').textContent = nr(pages.length, 'pagină', 'pagini'); $x('redo').disabled = !pages.length;
      const from = Math.max(0, pages.length - 5);
      $x('strip').innerHTML = pages.slice(from).map((p, i) => `<span class="scan-t ${p.bad ? 'bad' : ''}"><img src="${p.url}" alt=""><span>${from + i + 1}</span></span>`).join('');
    };
    const finish = () => {
      if (done) return; done = true; clearInterval(timer); off(); beep.close(); try { lock?.release(); } catch { }
      stream.getTracks().forEach(t => t.stop()); ov.remove(); pages.forEach(p => URL.revokeObjectURL(p.url));
      resolve(pages.length ? pages.map(p => p.blob) : null);
    };
    const off = onLeave(finish);   // Back on the phone: what was photographed stays
    const take = async how => {
      if (busy || done || !v.videoWidth) return; busy = true;
      try {
        const c = canvasOf(v, 2400), qc = canvasOf(c, 1200), q = pageQuality(qc);
        const sh = pages.map(p => p.q.sharp).filter(x => x != null).sort((a, b) => a - b), med = sh[sh.length >> 1];
        // no edge at all: so blurred that no letter is left, or an empty page (that one is kept after two tries)
        const none = q.sharp == null && sh.length > 0;
        const blur = q.sharp != null && (q.sharp < 0.26 || (sh.length >= 2 && q.sharp < 0.55 * med));
        if ((blur || none) && how === 'auto' && tries < 2) { tries++; beep(520, 110, 2); tip('Ieșise neclară: o fac din nou. Ține telefonul nemișcat.', true); still = 0; moved = true; return; }
        tries = 0;
        const blob = await jpegOf(c, 0.85), th = await jpegOf(canvasOf(qc, 200), 0.6);
        pages.push({ blob, url: URL.createObjectURL(th), q, bad: blur || q.glare });
        last = grayOf(v, 160, mid); moved = false; still = 0;
        ov.classList.add('flash'); setTimeout(() => ov.classList.remove('flash'), 140);
        if (blur) { beep(520, 110, 2); tip(`Pagina ${pages.length} e neclară: „Refă ultima”, sau las-o așa.`, true); }
        else if (none) { beep(); tip(`Pagina ${pages.length} pare goală. Dacă nu e, „Refă ultima”.`, true); }
        else if (q.glare) { beep(520, 110, 2); tip(`Pe pagina ${pages.length} e o pată de lumină: înclină puțin telefonul și „Refă ultima”.`, true); }
        else { beep(); tip(''); }
        paint();
      } finally { busy = false; }
    };
    const timer = setInterval(() => {
      if (busy || done || !auto) return;
      const f = grayOf(v, 64, tiny); if (!f) return;
      const m = frameDiff(f, prev); prev = f;
      if (m > 12) moved = true;   // a hand, a page turning
      if (m < lim) still++;
      else { still = 0; if (moved && m < lim + 3 && ++shaky > 25) { lim = Math.min(6, lim + 1); shaky = 0; } }   // shaky hands: a bit less strict
      $x('shot').classList.toggle('ready', still >= 3);
      if (still < 6 || !moved) return;
      let sum = 0; for (const x of f) sum += x; if (sum / f.length < 25) return;   // dark: the phone lies on its face
      if (last && frameDiff(grayOf(v, 160, mid), last) < 1.2) { moved = false; return; }   // the same sheet, not moved at all
      take('auto');
    }, 120);
    ov.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'close') finish();
      else if (x === 'shot') take('hand');
      else if (x === 'auto') { auto = !auto; const b = $x('auto'); b.classList.toggle('on', auto); b.setAttribute('aria-pressed', String(auto)); b.textContent = auto ? 'Poză singură' : 'Poză doar cu butonul'; still = 0; }
      else if (x === 'torch') { torch = !torch; track.applyConstraints({ advanced: [{ torch }] }).catch(() => { }); $x('torch').classList.toggle('on', torch); }
      else if (x === 'redo' && pages.length) { const p = pages.pop(); URL.revokeObjectURL(p.url); last = null; moved = true; still = 0; tries = 0; tip('O fac din nou: ține foaia în cadru, nemișcată.'); paint(); }
    });
  });
}
// the pages, sent like any act, with their batch: the server reads them once all are there. mode 'sort': new papers, each to its folder
async function scanPages(lid, mode = '') {
  const l = loc(lid);
  const pages = await scanCamera(mode === 'sort' ? 'Hârtiile noi, foaie cu foaie' : `„${l ? placeTitle(l) : 'Dosarul'}”, de la prima foaie`);
  if (!pages?.length) return;
  const b = uid().replace(/[^\w]/g, '').slice(0, 24), n = pages.length;
  for (let i = 0; i < n; i++) {
    const blob = pages[i] instanceof File ? await shrink(pages[i], 2400, 0.85) : pages[i];
    await enqueue({ t: 'item', data: { client_id: uid(), name: PAGE_NAME, qty: 1, tags: '', location_id: l ? l.id : null, kind: 'act', extra: {}, scan: { b, i, n, mode } },
      blob, thumbUrl: await blobToDataUrl(await shrink(blob, 320, 0.6)) }, () => { });
  }
  location.hash = '#pagini/' + b;
}
// acts that came by mail: PDFs (or pictures) chosen on the phone or the computer, only in the app, no paper
async function pdfAdd(lid = null) {
  const all = await pickFiles({ accept: 'application/pdf,image/*', multiple: true, capture: false });
  const files = all.filter(f => (/pdf/i.test(f.type) || /\.pdf$/i.test(f.name) || /^image\//.test(f.type)) && f.size <= 40e6);
  if (all.length > files.length) toast(all.length - files.length === 1 ? 'Un fișier nu e PDF sau poză, ori are peste 40 MB: l-am lăsat.' : `${all.length - files.length} fișiere nu sunt PDF sau poze, ori au peste 40 MB: le-am lăsat.`, 5000);
  if (!files.length) return;
  const b = uid().replace(/[^\w]/g, '').slice(0, 24), n = files.length;
  for (let i = 0; i < n; i++) {
    const f = files[i], img = /^image\//.test(f.type);
    await enqueue({ t: 'file', data: { client_id: uid(), location_id: lid, filename: f.name, scan: { b, i, n, mode: 'pdf' } },
      blob: img ? await shrink(f, 2400, 0.85) : f, thumbUrl: img ? await blobToDataUrl(await shrink(f, 320, 0.6)) : '' }, () => { });
  }
  location.hash = '#pagini/' + b;
}
// 1.5.18: printing. The printers of the house are asked first whether they are on and ready; one that is off, without
// paper or not answering is said so and nothing is sent to it. The app runs at home, so the printer at home gets the act
// from anywhere. Copies (1–99) and both sides are chosen first, then the printer. „De pe telefon” opens the acts as pages
// in a tab: the print menu of the phone (Chrome) or of the computer finds any printer near it, at somebody else's too,
// and asks for its password if it has one. The Home Assistant app can't print: there the pages open in Chrome, on the
// phone address. „Direct” (remembered on this phone): next time straight to that printer, same copies and sides, when ready.
const prAuto = () => { try { return JSON.parse(localStorage.getItem('print-auto') || 'null'); } catch { return null; } };
const nCopies = n => n === 1 ? '1 copie' : `${n} ${n % 100 >= 20 || n % 100 === 0 ? 'de ' : ''}copii`;
const inHaApp = () => /Home ?Assistant\//i.test(navigator.userAgent);
// where „De pe telefon” opens the pages: here, in a new tab; in the Home Assistant app, in Chrome on the phone address ('' = not set up)
function printPhoneUrl(ids) {
  const q = { ids: ids.join(',') };
  if (!(S.ingress && inHaApp())) return pageUrl('tipar', q);
  const ph = S.phone;
  return ph?.state === 'ready' && ph.url ? `${ph.url.replace(/\/+$/, '')}/tipar?${new URLSearchParams({ ...q, p: S.meProfile || '' })}` : '';
}
async function printSend(ids, p, copies, sides, force) {
  const t = toast(`Trimit la „${p.name}”…`, 600000);
  try {
    const r = await api('api/print/acts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, copies, sides, printer: p.i, force: !!force }) });
    t.remove();
    const how = [r.copies > 1 ? nCopies(r.copies) : '', r.sides && r.sides !== 'one-sided' ? 'pe ambele fețe' : sides && sides !== 'one-sided' ? 'pe o față (pe ambele nu poate)' : ''].filter(Boolean).join(', ');
    const cut = r.cut?.length ? `Din ${r.cut.map(x => `„${x}”`).join(', ')} am trimis doar primele ${r.pages_max} de pagini.` : '';
    if (r.failed?.length) await info(r.printed.length ? `Tipărite: ${r.printed.length}. Nu au mers: ${r.failed.length}` : 'Nu s-a tipărit', [r.failed.map(f => `${f.name}: ${f.error}`).join('\n'), cut].filter(Boolean).join('\n\n'));
    else if (cut) await info(`Trimis la „${r.printer}”${how ? ', ' + how : ''}`, cut);
    else toast((r.printed.length === 1 ? `Trimis la „${r.printer}”` : `Trimise la „${r.printer}”: ${r.printed.length}`) + (how ? `, ${how}` : ''), 4000);
    return true;
  } catch (e) { t.remove(); await info('Nu s-a tipărit', e.status ? e.message : 'Fără legătură cu Home Assistant. Poți tipări de pe telefon.'); return false; }
}
async function printActs(ids) {
  ids = ids.filter(x => !String(x).startsWith('tmp-'));
  if (!ids.length) return;
  const app = S.ingress && inHaApp();
  const seek = S.printer ? toast('Caut imprimantele…', 20000) : null;   // gone as soon as they answered
  const [list] = await Promise.all([
    S.printer ? api('api/printers').then(r => r.printers || [], () => []) : [],
    app ? api('api/phone').then(x => { S.phone = x; }, () => { }) : null]);
  seek?.remove();
  const auto = prAuto(), ap = auto && list.find(p => p.i === auto.i && p.name === auto.name);
  if (ap?.ready) return printSend(ids, ap, auto.copies || 1, auto.sides || 'one-sided');
  return new Promise(res => {
    const ok = list.filter(p => p.ok), duplex = ok.some(p => p.duplex), most = Math.min(99, Math.max(1, ...ok.map(p => p.copies_max || 99)));
    let copies = Math.max(1, Math.min(most, Math.round(+auto?.copies) || 1)), sides = duplex && auto?.sides ? auto.sides : 'one-sided';
    const href = printPhoneUrl(ids);
    const ov = document.createElement('div'); ov.className = 'voice ask'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
    const state = p => !p.ok ? (p.why || 'Nu răspunde') : p.ready ? `✓ Pornită, gata${p.model ? ' · ' + p.model : ''}${p.duplex ? ' · față-verso' : ''}` : `Pornită, dar ${p.problems?.join(', ') || 'oprită'}`;
    const sideChips = () => [['one-sided', 'O față'], ['two-sided-long-edge', 'Ambele fețe']].map(([k, t]) => `<button type="button" class="chip ${sides === k ? 'on' : ''}" data-c="side" data-s="${k}" aria-pressed="${sides === k}">${t}</button>`).join('');
    const phone = `<span>${I.doc} De pe telefon sau calculator</span><span class="small muted">${app ? 'se deschide în Chrome; ' : ''}orice imprimantă de lângă tine, și la alții acasă; acolo alegi copiile, față-verso și pui parola, dacă are</span>`;
    ov.innerHTML = `<div class="v-box"><b class="ask-q">${ids.length === 1 ? 'Tipărește actul' : `Tipărește ${ids.length} acte`}</b>
      ${auto && !ap?.ready ? `<div class="small" style="color:var(--warn)">„${esc(auto.name)}” nu e gata acum, așa că te întreb.</div>` : ''}
      ${ok.length ? `<div class="row" style="gap:8px;align-items:center"><span class="grow">Copii</span><button type="button" class="chip" data-c="minus" aria-label="O copie mai puțin">−</button><input type="number" data-n inputmode="numeric" min="1" max="${most}" value="${copies}" aria-label="Copii" style="width:4.2em;text-align:center"><button type="button" class="chip" data-c="plus" aria-label="O copie mai mult">+</button></div>
        ${duplex ? `<div class="row" style="gap:8px;align-items:center"><span class="grow">Pe foaie</span><span class="chips" data-sides>${sideChips()}</span></div>` : ''}
        <label class="row" style="gap:8px;align-items:center"><input type="checkbox" data-auto ${auto ? 'checked' : ''}> <span class="small">Data viitoare trimite direct, la fel, fără să mă întrebi (dacă e gata)</span></label>
        <div class="small muted">Trimite la:</div>` : ''}
      ${list.map(p => `<button type="button" class="btn ${p.ready ? 'pri' : ''}" data-c="p" data-i="${p.i}" ${p.ok ? '' : 'disabled'} style="flex-direction:column;align-items:flex-start;gap:2px;text-align:left">
        <span>${I.print} ${esc(p.name)}</span><span class="small" style="opacity:.85">${esc(state(p))}</span></button>`).join('')}
      ${S.printer && !ok.length ? '<div class="small muted">Imprimanta de acasă nu răspunde. Dacă ești în altă parte, tipărește de pe telefon.</div>' : ''}
      ${href ? `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener" data-c="phone" style="flex-direction:column;align-items:flex-start;gap:2px;text-align:left">${phone}</a>`
        : `<button type="button" class="btn" data-c="phone-help" style="flex-direction:column;align-items:flex-start;gap:2px;text-align:left">${phone}</button>`}
      <button type="button" class="btn" data-c="no">Renunță</button></div>`;
    const end = v => { ov.remove(); off(); res(v); };
    const off = onLeave(() => end(null));
    const num = () => ov.querySelector('[data-n]');
    const setCopies = n => { copies = Math.max(1, Math.min(most, Math.round(+n) || 1)); if (num()) num().value = copies; };
    ov.addEventListener('change', e => { if (e.target.matches('[data-n]')) setCopies(e.target.value); });
    ov.addEventListener('click', async e => {
      const b = e.target.closest('[data-c]'), c = b?.dataset.c;
      if (e.target === ov || c === 'no') return end(null);
      if (c === 'minus' || c === 'plus') { setCopies((+num()?.value || copies) + (c === 'plus' ? 1 : -1)); return; }
      if (c === 'side') { sides = b.dataset.s; ov.querySelector('[data-sides]').innerHTML = sideChips(); return; }
      if (c === 'phone') { setTimeout(() => end(null), 0); return; }   // the link opens the pages in a tab; this sheet goes
      if (c === 'phone-help') {
        end(null);
        await info('De pe telefon', 'Aplicația Home Assistant nu poate tipări. Pornește întâi adresa pentru telefon (Setări › „Pe telefon, și fără semnal”): de acolo „De pe telefon” deschide actele în Chrome, unde tipărești la orice imprimantă de lângă tine.');
        return;
      }
      if (c === 'p') {
        const p = list.find(x => x.i === +b.dataset.i); if (!p) return;
        if (num()) setCopies(num().value);
        const keep = ov.querySelector('[data-auto]')?.checked;
        if (keep) localStorage.setItem('print-auto', JSON.stringify({ i: p.i, name: p.name, copies, sides })); else localStorage.removeItem('print-auto');
        if (!p.ready && !await sure(`„${p.name}” ${p.problems?.join(', ') || 'nu e gata'}. Trimit totuși?`, 'Trimite')) return;
        end(null); await printSend(ids, p, copies, sides, !p.ready);
      }
    });
    document.body.append(ov);
  });
}
// 1.5.17: several acts of a folder (and of the folders in it) at once: tick them, then print or delete
function selectActs(lid) {
  const places = new Set([String(lid), ...descOf(lid).map(x => String(x.id))]);
  const acts = S.items.filter(i => i.kind === 'act' && places.has(String(i.location_id)))
    .sort((a, b) => String(b.extra?.date || '').localeCompare(String(a.extra?.date || '')) || (b.created || 0) - (a.created || 0));
  if (!acts.length) return info('Niciun act aici', 'În dosarul acesta nu e încă niciun act.');
  return new Promise(res => {
    const ov = document.createElement('div'); ov.className = 'voice ask'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
    const where = l => String(l) === String(lid) ? '' : (loc(l)?.name || '');
    ov.innerHTML = `<div class="v-box"><b class="ask-q">Alege actele (${acts.length})</b>
      <label class="row" style="gap:8px;align-items:center"><input type="checkbox" data-all> <span>Toate</span></label>
      <div class="list" style="max-height:52vh;overflow:auto">${acts.map(a => `<label class="row" style="gap:10px;align-items:center;padding:6px 2px"><input type="checkbox" value="${esc(a.id)}">
        <span class="col grow" style="gap:2px;min-width:0"><b class="ln">${esc(a.name)}</b><span class="muted small ln">${esc([a.extra?.date ? fmtDate(a.extra.date) : '', a.extra?.from || '', where(a.location_id), a.extra?.digital ? 'doar în aplicație' : ''].filter(Boolean).join(' · '))}</span></span></label>`).join('')}</div>
      <div class="grid2"><button type="button" class="btn pri" data-c="print">${I.print}<span>Tipărește</span></button><button type="button" class="btn danger" data-c="del">${I.trash}<span>Șterge</span></button></div>
      <button type="button" class="btn" data-c="no">Renunță</button></div>`;
    const picked = () => [...ov.querySelectorAll('input[type=checkbox][value]:checked')].map(x => x.value);
    const count = () => { const n = picked().length; ov.querySelectorAll('[data-c=print] span,[data-c=del] span').forEach(sp => { sp.textContent = (sp.closest('[data-c=print]') ? 'Tipărește' : 'Șterge') + (n ? ` (${n})` : ''); }); };
    const end = v => { ov.remove(); off(); res(v); };
    const off = onLeave(() => end(null));
    ov.addEventListener('change', e => { if (e.target.matches('[data-all]')) ov.querySelectorAll('input[value]').forEach(x => { x.checked = e.target.checked; }); count(); });
    ov.addEventListener('click', async e => {
      const c = e.target.closest('[data-c]')?.dataset.c;
      if (e.target === ov || c === 'no') return end(null);
      const ids = picked();
      if (!c || !ids.length) { if (c) toast('Bifează întâi actele'); return; }
      if (c === 'print') { end(null); await printActs(ids); }
      if (c === 'del') {
        if (!await sure(ids.length === 1 ? 'Ștergi actul ales?' : `Ștergi ${ids.length} acte?`, 'Șterge', { danger: true, text: BIN_TEXT })) return;
        end(null);
        const its = ids.map(itemOf).filter(Boolean);
        await delMany(its, its.length === 1 ? `Șters: „${shortName(its[0].name)}”. Stă 30 de zile în coșul de gunoi.` : `Șterse: ${its.length}. Stau 30 de zile în coșul de gunoi.`);
      }
    });
    document.body.append(ov); count();
  });
}
// a place chosen in the list of places, as a promise: null when he goes back without choosing
function pickPlace(opts) {
  return new Promise(res => {
    const back = location.hash; let ok = false;
    const h = () => { if (location.hash !== '#pick') { removeEventListener('hashchange', h); if (!ok) res(null); } };
    openPicker({ ...opts, back, onOk: lid => { ok = true; res(lid); location.hash = back; } });
    setTimeout(() => addEventListener('hashchange', h), 0);
  });
}
// „Facturi” → „Facturi 2” → „Facturi 3”; „Facturi 2019” → „Facturi 2019, dosarul 2”
const contName = name => { const s = String(name || 'Dosar').trim(), m = s.match(/^(.*\D)(\d{1,2})$/); return m ? m[1] + (+m[2] + 1) : /\d{4}$/.test(s) ? s + ', dosarul 2' : s + ' 2'; };
const folderHomes = () => [...new Set(S.locations.filter(l => l.kind === 'folder' && l.parent_id).map(l => String(l.parent_id)))];
const nextFolder = f => S.locations.find(x => x.kind === 'folder' && String(x.extra?.prev) === String(f.id));
// a new folder (asked where it stands, unless parent is given); prev: the full folder it goes on from
async function newFolder(name, prev = null, parent) {
  let pid = parent;
  if (pid === undefined) { pid = await pickPlace({ title: `Unde stă dosarul nou „${name}”?`, containersOnly: true, allowSite: true, prefer: folderHomes() }); if (pid == null) return null; }
  const tmp = 'tmp-' + uid();
  await enqueue({ t: 'loc', data: { tmp_id: tmp, kind: 'folder', name, parent_id: pid ?? null, extra: prev != null ? { prev } : {} } }, () => { });
  return tmp;
}
// 1.5.14: „Dosar nou” on the page of acts: its name, where it stands, then its label for the spine.
// The same name again: the continuation of that folder („Facturi 2”), or another folder with the same name.
// parent: made on the page of the drawer it goes in, so it is not asked where it stands
async function folderNew({ why = '', parent } = {}) {
  let name = await askName('Cum se numește dosarul nou?', (why ? why + ' ' : '') + 'Scrie ce acte ții în el: Facturi, Bancă, Asigurări, Mașina…');
  if (!name) return null;
  let prev = null;
  const same = S.locations.find(l => l.kind === 'folder' && norm(l.name) === norm(name));
  if (same) {
    let last = same; for (let i = 0; i < 50 && nextFolder(last); i++) last = nextFolder(last);
    const c = await choose(`Ai deja dosarul „${placeTitle(same)}”${same.parent_id ? `, în ${pathOf(same.parent_id)}` : ''}.`,
      [['cont', `„${contName(last.name)}”, continuarea lui`], ['same', `Alt dosar, tot „${name}”`]], 'S-a umplut? Fă continuarea: hârtiile noi de acel fel merg apoi în ea.');
    if (!c) return null;
    if (c === 'cont') { prev = last.id; name = contName(last.name); }
  }
  const near = prev != null && loc(prev)?.parent_id != null ? [String(loc(prev).parent_id)] : [];
  const pid = parent !== undefined ? parent : await pickPlace({ title: `Unde stă dosarul „${name}”?`, containersOnly: true, allowSite: true, prefer: [...near, ...folderHomes()] });
  if (pid == null) return null;
  const id = await newFolder(name, prev, pid);
  location.hash = '#loc/' + id; render();
  toastAction(`Dosarul „${name}” e gata`, 'Tipărește eticheta', () => placeLabel(id), 15000);
  return id;
}
// a name typed in a sheet: asked again when it is empty; null when he gives up
async function askName(q, text, ok = 'Mai departe') {
  for (;;) {
    const v = await ask(q, '', { text, ok });
    if (v == null) return null;
    const s = v.trim().replace(/\s+/g, ' ').slice(0, 80); if (s) return s;
    toast('Scrie un nume');
  }
}
// 1.5.14: „Adaugă” on „Locuri și cutii”: every kind of thing, each the simple way
function addMenu() {
  menuSheet('Ce adaugi?', [
    mRow(I.cam, 'Un obiect: cu poză sau scris', 'data-go="add"'),
    mRow(ico(ITEM_ICONS.jar[1]), 'Un borcan, ceva de mâncare', 'data-act="add-jar"'),
    mRow(I.box, 'O cutie, cu etichetă', 'data-act="add-place" data-k="box"'),
    mRow(I.bag, 'O plasă sau un sac', 'data-act="add-place" data-k="bag"'),
    mRow(I.case, 'O husă sau o geantă', 'data-act="add-place" data-k="case"'),
    mRow(I.folder, 'Un dosar, pentru acte', 'data-act="doc-folder"'),
    mRow(I.drawer, 'Un raft sau un sertar, într-un dulap', 'data-act="add-level"'),
    mRow(I.cupboard, 'Un dulap', 'data-act="add-place" data-k="cupboard"'),
    mRow(I.shelf, 'Un raft deschis, de sine stătător', 'data-act="add-place" data-k="shelf"'),
    mRow(I.zone, 'Un loc fără etichetă: un colț, un perete', 'data-act="add-place" data-k="zone"'),
    cars().length ? mRow(I.bulb, 'O idee pentru mașină', 'data-act="add-idea"') : ''].join(''));
}
// a box, a bag or a case: what goes in it, where it stands, then its label; a spot without a label: its name and where it is
const ADD_WHAT = { box: ['Ce pui în cutia nouă?', 'De exemplu Unelte electrice, Cabluri, Crăciun.', 'cutia'],
  bag: ['Ce pui în plasa nouă?', 'De exemplu Haine de iarnă, Perne.', 'plasa'], case: ['Ce ții în husa nouă?', 'De exemplu Undițe de crap, Cortul.', 'husa'],
  zone: ['Cum îi spui locului?', 'De exemplu În stânga ușii, Peretele din spate. Pentru ce stă fără cutie și fără etichetă: o bicicletă, schiurile, o scară.', 'locul'] };
async function placeNew(k) {
  const [q, text, word] = ADD_WHAT[k], form = BOX_FORMS[k] ? k : '', kind = k === 'zone' ? 'zone' : 'box';
  const name = await askName(q, text); if (!name) return null;
  const pid = await pickPlace({ title: kind === 'zone' ? `Unde e „${name}”?` : `Unde stă ${word} „${name}”?`, containersOnly: true, allowSite: true });
  if (pid == null) return null;
  const tmp = 'tmp-' + uid(), data = { tmp_id: tmp, kind, name, parent_id: pid };
  if (kind === 'box') Object.assign(data, { theme: name, size: 'M', code: nextCode(pid), extra: { form } });
  await enqueue({ t: 'loc', data }, () => {});
  location.hash = '#loc/' + tmp; render();
  if (kind === 'box') toastAction(`${cap(word)} ${data.code} e gata`, 'Tipărește eticheta', () => placeLabel(tmp), 15000);
  else toast(`„${name}” e gata, fără etichetă. Pune lucrurile aici cu „Cu poză” sau „Vocal”.`, 5000);
  return tmp;
}
// a shelf or a drawer more, in a cupboard (or behind one of its doors) or on a rack; drawn from the front, or with bays: on its page
const levelUnit = l => UNIT_KINDS.includes(l.kind) && !isLevel(l) && !(l.kind === 'cupboard' && frontCells(l).length) && !(isRack(l) && baysOf(l).length);
async function levelNew() {
  if (!S.locations.some(levelUnit)) return toast('Încă n-ai niciun dulap sau raft. Fă-l întâi: „Adaugă” › Un dulap.', 5000);
  const pid = await pickPlace({ title: 'În ce dulap sau raft?', exclude: S.locations.filter(l => !levelUnit(l)).map(l => l.id) });
  const u = pid != null && loc(pid); if (!u) return;
  const k = await choose(`Ce adaugi în „${placeTitle(u)}”?`, [['shelf', shelfy(u) ? 'Un raft' : 'Un nivel'], ['drawer', 'Un sertar']]); if (!k) return;
  const id = await addLevel(u.id, k); if (!id) return;
  location.hash = '#loc/' + u.id; render();
  toastAction(`Am adăugat ${loc(id)?.name || ''} în „${placeTitle(u)}”`, 'Tipărește eticheta', () => placeLabel(id), 12000);
}
async function ideaNew() {
  const cs = cars(); if (!cs.length) return;
  const c = cs.length === 1 ? cs[0].id : await choose('Pentru ce mașină e ideea?', cs.map(x => [x.id, carName(x)])); if (c == null) return;
  location.hash = `#task/${encodeURIComponent(c)}/idee`;
}
// 1.5.14: what stands in a location or a room without a box (a bicycle, the skis): where exactly, in a few words.
// It becomes a spot without a label there („Hală › În stânga”); the same words again give the same spot.
const SPOT_KINDS = ['site', 'room'];
async function spotPlace(pid, name) {
  const z = kidsOf(pid).find(k => k.kind === 'zone' && norm(k.name) === norm(name)); if (z) return z.id;
  const tmp = 'tmp-' + uid(); await enqueue({ t: 'loc', data: { tmp_id: tmp, kind: 'zone', name: cap(name), parent_id: pid } }, () => {});
  return tmp;
}
async function askSpot(pid) {
  const l = loc(pid); if (!l || !SPOT_KINDS.includes(l.kind)) return pid;
  const v = await ask(`Unde exact în ${placeTitle(l)}?`, '', { text: 'Dacă vrei: în stânga, lângă ușă, pe peretele din spate…', ok: 'Gata', no: 'Nu contează',
    fills: kidsOf(pid).filter(k => k.kind === 'zone').map(k => k.name).slice(0, 8) });
  const s = String(v || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return s ? spotPlace(pid, s) : pid;
}
// the folder that goes on a full one: next to it, or the one made before
const contFolder = async f => { const n = nextFolder(f); return n ? n.id : newFolder(contName(f.name), f.id, f.parent_id ?? null); };
async function fileAct(it, dest) {
  const x = { ...(it.extra || {}) }; delete x.to;
  await enqueue({ t: 'patch', id: it.id, data: { location_id: dest, extra: x } }, () => { });
}
// where the AI says an act goes: its folder (the next one when it is full), or a new folder; null when he gives up
async function destOf(it) {
  const to = it.extra?.to;
  if (typeof to === 'string' && to.startsWith('new:')) return newFolder(to.slice(4));
  const f = loc(to); if (!f) return null;
  return f.full ? contFolder(f) : f.id;
}
const hasTo = it => it?.extra?.to != null && it.extra.to !== '';
// the pages of batches not read yet: the folder shows the batch, not each page
function pagesHidden() {
  const h = new Set();
  for (const sc of S.scans || []) if (sc.status !== 'done') sc.pages.forEach(p => h.add(String(p)));
  for (const i of S.items) if (i.scan && String(i.id).startsWith('tmp-')) h.add(String(i.id));
  return h;
}
// the batches of a place (all of them when l is null), on its page: still being sent, being read, read and not looked at
function scansBanner(l) {
  const at = x => l == null || String(x) === String(l.id);
  const mine = (S.scans || []).filter(sc => at(sc.place) && !(sc.status === 'done' && sc.seen)).sort((a, b) => b.at - a.at).slice(0, 3);
  const local = [...new Set(S.items.filter(i => i.scan && String(i.id).startsWith('tmp-') && at(i.location_id)).map(i => i.scan.b))].filter(b => !mine.some(sc => sc.b === b));
  const what = sc => sc.mode === 'pdf' ? nr(sc.n, 'fișier din mail', 'fișiere din mail') : nr(sc.n, 'pagină', 'pagini');
  const row = (b, t, warn) => `<a class="pg-ban ${warn ? 'warn' : ''}" href="#pagini/${esc(b)}">${I.layers}<span class="grow">${t}</span>${I.caret}</a>`;
  return [...local.map(b => row(b, 'Pagini încă pe telefon: se trimit când e semnal')),
    ...mine.map(sc => row(sc.b, sc.status === 'done' ? `${cap(agoText(sc.at))}: ${what(sc)} → ${nr(sc.docs.length, 'act', 'acte')}. Verifică-le`
      : sc.status === 'failed' ? `${cap(what(sc))} așteaptă AI-ul: atinge ca să mai încerci` : `AI-ul citește ${what(sc)}…`, sc.status === 'failed'))].join('');
}
// on a folder's page: the one it goes on from, the one that goes on it
function seriesLine(l) {
  const prev = loc(l.extra?.prev), next = nextFolder(l);
  const where = x => String(x.parent_id) !== String(l.parent_id) && pathOf(x.parent_id) ? ` <span class="muted">(${esc(pathOf(x.parent_id))})</span>` : '';
  return prev || next ? `<div class="small">${prev ? `Continuarea lui <a href="#loc/${esc(prev.id)}">„${esc(placeTitle(prev))}”</a>${where(prev)}` : ''}${prev && next ? ' · ' : ''}${next ? `Continuă în <a href="#loc/${esc(next.id)}">„${esc(placeTitle(next))}”</a>${where(next)}` : ''}</div>` : '';
}
// on the page of the place a folder or a box left: where it went (90 days)
function movedAway(l) {
  const old = addDays(todayIso(), -90);
  const gone = S.locations.filter(x => String(x.extra?.was_in) === String(l.id) && String(x.parent_id) !== String(l.id) && (x.extra?.moved_on || '') >= old);
  return gone.length ? `<div class="small muted">Mutate de aici: ${gone.map(x => `<a href="#loc/${esc(x.id)}">„${esc(placeTitle(x))}”</a> → ${esc(pathOf(x.parent_id) || 'fără loc')}`).join('; ')}</div>` : '';
}
// what is said about where an act goes, on the check screen and on the act's page
function toLine(it, mode) {
  const to = it.extra?.to, id = esc(it.id), go = (t = 'Mută-l') => `<button class="chip" data-act="pg-go" data-id="${id}">${t}</button>`;
  if (mode === '') {   // a folder looked through: only the ones that seem to belong elsewhere
    if (typeof to === 'string' && to.startsWith('new:')) return { cls: 'warn', html: `Pare că merge într-un dosar nou: „${esc(to.slice(4))}”`, btns: go() + `<button class="chip" data-act="pg-stay" data-id="${id}">Rămâne aici</button>` };
    const f = hasTo(it) && loc(to);
    return f ? { cls: 'warn', html: `Pare din „${esc(placeTitle(f))}”${pathOf(f.parent_id) ? ' · ' + esc(pathOf(f.parent_id)) : ''}`, btns: go() + `<button class="chip" data-act="pg-stay" data-id="${id}">Rămâne aici</button>` } : null;
  }
  const other = t => `<button class="chip" data-act="pg-other" data-id="${id}" data-m="${esc(mode)}">${t}</button>`;
  if (typeof to === 'string' && to.startsWith('new:')) return { html: `→ dosar nou: „${esc(to.slice(4))}”`, btns: other('Alt dosar') };
  const f = hasTo(it) && loc(to);
  if (f) return { html: `→ „${esc(placeTitle(f))}”${f.full ? `, care e plin: în „${esc(nextFolder(f) ? placeTitle(nextFolder(f)) : contName(f.name))}”${nextFolder(f) ? '' : ', nou, lângă el'}` : pathOf(f.parent_id) ? ' · ' + esc(pathOf(f.parent_id)) : ''}`, btns: other('Alt dosar') };
  const here = loc(it.location_id);
  if (isDocPlace(here)) return { cls: 'ok', html: `✓ în „${esc(placeTitle(here))}”`, btns: other('Alt dosar') };
  return { cls: 'warn', html: 'Nu știu în ce dosar merge', btns: other('Alege dosarul') };
}
function pgRow(it, above, mode) {
  const id = esc(it.id), list = galList(it), n = list.length, d = toLine(it, mode), p = list[0];
  return `<div class="pg-doc"><a class="pg-th" href="#item/${id}">${p ? `<img src="${esc(p.url || 'photos/' + (p.thumb || p.file))}" alt="" loading="lazy">` : `<span class="thumb">${I.doc}</span>`}${n > 1 ? `<b>${n}</b>` : ''}</a>
    <div class="col grow" style="gap:3px;min-width:0"><a href="#item/${id}" class="ln" style="color:inherit"><b>${esc(it.name)}</b></a>
      ${kindLine(it) ? `<span class="small ln muted">${esc(kindLine(it))}</span>` : ''}
      ${d ? `<span class="small pg-to ${d.cls || ''}">${d.html}</span>` : ''}
      <span class="row pg-acts">${d?.btns || ''}${n > 1 ? `<button class="chip" data-act="pg-split" data-id="${id}">Desparte</button>` : ''}${above && !it.file && !above.file ? `<button class="chip" data-act="pg-join" data-id="${id}" data-to="${esc(above.id)}">Unește cu cel de sus</button>` : ''}</span></div></div>`;
}
// on a folder's page: the acts the AI thinks belong in another folder
function misfiledBlock(items) {
  const bad = items.filter(i => i.kind === 'act' && hasTo(i));
  if (!bad.length) return '';
  return `<div class="pg-mis"><b>${bad.length === 1 ? 'Un act pare pus greșit' : bad.length + ' acte par puse greșit'}</b>${bad.slice(0, 8).map(it => { const d = toLine(it, '');
    return `<div><a href="#item/${esc(it.id)}" style="color:inherit"><b>${esc(it.name)}</b></a>${d ? `<div class="small">${d.html}</div><div class="row pg-acts">${d.btns}</div>` : ''}</div>`; }).join('')}
    ${bad.length > 8 ? `<div class="small">și încă ${bad.length - 8}</div>` : ''}</div>`;
}
// what the AI made of a batch: the acts, in the order they were photographed, and where each goes
let pagesTimer = null;
function vPages(b) {
  const sc = (S.scans || []).find(x => x.b === b), local = S.items.filter(i => String(i.id).startsWith('tmp-') && i.scan?.b === b);
  const n = sc?.n ?? local[0]?.scan?.n ?? 0, mode = sc ? sc.mode : local[0]?.scan?.mode || '';
  const place = loc(sc ? sc.place : local[0]?.location_id), back = place && mode !== 'pdf' ? '#loc/' + place.id : '#acte';
  const what = mode === 'pdf' ? ['fișier', 'fișiere'] : ['pagină', 'pagini'];
  const head = `<div class="row">${backBtn(back)}<h2 class="grow ln">${mode === 'pdf' ? 'Acte din mail' : mode === 'sort' ? 'Hârtii noi' : `Răsfoit: „${esc(place ? placeTitle(place) : 'dosar')}”`}</h2>${statusPill()}</div>`;
  if (!sc && !local.length) return head + '<div class="muted">Nu le mai găsesc: le arăt aici 14 zile.</div>';
  const docs = (sc?.docs || []).map(id => itemOf(id)).filter(Boolean);
  let state = '';
  if (local.length) state = `<div class="pg-state"><span class="spin s"></span><span>Trimit ${nr(n, ...what)} la Home Assistant…${S.online ? '' : ' Acum nu e semnal: le trimit singur când revine. Poți închide aplicația.'}</span></div>`;
  else if (sc.status === 'failed') state = `<div class="pg-state warn"><span class="grow">${esc(sc.err || 'AI-ul n-a putut citi acum.')}</span><button class="chip" data-act="pg-retry" data-id="${esc(b)}">Mai încearcă</button></div>`;
  else if (sc.status !== 'done') state = `<div class="pg-state"><span class="spin s"></span><span>${sc.got < sc.n ? `Am primit ${sc.got} din ${nr(sc.n, ...what)}.` : `AI-ul citește ${nr(sc.n, ...what)}…`}${docs.length ? ` Până acum: ${nr(docs.length, 'act', 'acte')}.` : ''}</span></div>`;
  else state = `<div class="muted small">${cap(nr(sc.n, ...what))} → ${nr(docs.length, 'act', 'acte')}.${mode === '' ? ' Paginile unui act stau împreună; dacă AI-ul a greșit: „Desparte” sau „Unește cu cel de sus”.' : ''}</div>`;
  const busy = local.length || (sc && !['done', 'failed'].includes(sc.status));
  clearTimeout(pagesTimer);
  if (busy && !local.length) pagesTimer = setTimeout(() => pagesPoll(b), 3000);
  const pend = docs.filter(hasTo).length, done = sc?.status === 'done';
  const hint = mode === 'sort' && pend ? '<div class="small">Pune fiecare foaie în dosarul scris lângă ea, apoi apasă „Le-am pus unde scrie”.</div>'
    : mode === 'pdf' && docs.length ? '<div class="small">Sunt doar în aplicație, fără hârtie. Cele cu dosar sigur sunt deja puse la locul lor.</div>' : '';
  return `${head}${state}${hint}<div class="pg-list">${docs.map((it, i) => pgRow(it, docs[i - 1], mode)).join('')}</div>
    ${!done ? '' : mode !== '' && pend ? `<div class="grid2"><button class="btn pri" data-act="pg-all" data-id="${esc(b)}">${mode === 'pdf' ? 'Pune-le unde scrie' : 'Le-am pus unde scrie'}</button>
      <button class="btn" data-act="pg-done" data-id="${esc(b)}">Mai târziu</button></div>` : `<button class="btn pri" data-act="pg-done" data-id="${esc(b)}">Gata</button>`}`;
}
// while the AI reads: the list of batches only (small), the whole snapshot when something changed
async function pagesPoll(b) {
  if (location.hash !== '#pagini/' + b) return;
  try {
    const r = await api('api/scans'), nw = r.scans.find(x => x.b === b), old = (S.scans || []).find(x => x.b === b);
    if (!nw || !old || nw.status !== old.status || nw.docs.length !== old.docs.length || nw.got !== old.got) await loadSnapshot(); else S.scans = r.scans;
  } catch { }
  if (location.hash === '#pagini/' + b) render();
}
// „Hârtii noi” on the page of the papers: the place they gather in (asked once), then the camera
async function newPapers() {
  const boxes = S.locations.filter(l => l.extra?.inbox);
  let lid = boxes.length === 1 ? boxes[0].id : null;
  if (boxes.length > 1) lid = await choose('Unde sunt hârtiile noi?', boxes.map(x => [String(x.id), placeTitle(x) + (pathOf(x.parent_id) ? ' · ' + pathOf(x.parent_id) : '')]));
  else if (!boxes.length) {
    lid = await pickPlace({ title: 'Unde se adună hârtiile noi? (un sertar, o cutie)', containersOnly: true, prefer: folderHomes() });
    if (lid == null) return;
    await enqueue({ t: 'loc', data: { id: lid, extra: { inbox: 1 } } }, () => { });
    toast('Ținut minte: aici se adună hârtiile noi.', 3000);
  }
  if (lid == null) return;
  scanPages(lid, 'sort');
}
// all the papers: search, by kind (1.7.5: no list of papers „to throw away”: papers are kept, an old one can be proof)
function vDocs(sub) {
  const hid = pagesHidden(), docs = S.items.filter(i => i.kind === 'act' && !hid.has(String(i.id))), f = S.docFilter || '', q = norm(S.docQ || '').trim();
  let list = docs.filter(d => !f || d.extra?.doctype === f), close = false;
  if (q) { const r = search(S.docQ, null, list); list = r.items; close = r.close; }   // 1.7.6: like the search on the first page
  list.sort((a, b) => String(b.extra?.date || '').localeCompare(String(a.extra?.date || '')) || b.created - a.created);
  const shown = S.docAll || q ? list : list.slice(0, 60);
  const folders = S.locations.filter(l => l.kind === 'folder' && !virtualOf(l)), digital = S.locations.filter(l => l.kind === 'folder' && virtualOf(l)).sort((a, b) => a.name.localeCompare(b.name, 'ro'));
  const types = [...new Set(docs.map(d => d.extra?.doctype).filter(Boolean))];
  const unread = docs.filter(d => PLACEHOLDER.test(d.name)).length;
  return `<div class="row">${backBtn(sub ? '#acte' : '#')}<h2 class="grow">Acte și dosare</h2>${statusPill()}</div>
    <div class="adds docs four"><button class="btn pri" data-act="doc-new">${I.layers}<span>Hârtii noi</span></button><button class="btn" data-act="doc-scan">${I.doc}<span>Răsfoiește</span></button><button class="btn" data-act="doc-pdf">${I.doc}<span>PDF din mail</span></button><button class="btn" data-act="doc-folder">${I.folder}<span>Dosar nou</span></button></div>
      <div class="muted small">Hârtii noi: îți spun în ce dosar merge fiecare. Răsfoiește: un dosar întreg, foaie cu foaie. PDF din mail: rămâne doar în aplicație. Dosar nou: îi scrii numele, alegi unde stă și îi tipărești eticheta.</div>
      ${mailBanner()}${scansBanner(null)}${dupBanner()}
      <div class="search">${I.search}<input id="docq" type="search" placeholder="Caută: Telekom, chirie, 2024…" value="${esc(S.docQ || '')}" autocomplete="off" aria-label="Caută în acte"></div>
      ${types.length ? `<div class="chips"><button class="chip ${!f ? 'on' : ''}" data-act="doc-f" data-id="">Toate (${docs.length})</button>${types.map(t => `<button class="chip ${f === t ? 'on' : ''}" data-act="doc-f" data-id="${esc(t)}">${esc(cap(optLabel('act', 'doctype', t)))}</button>`).join('')}</div>` : ''}
      ${unread ? `<div class="muted small">${unread} încă necitite de AI.</div>` : ''}
      ${close && list.length ? `<div class="muted small">Nimic cu toate cuvintele. Cele mai apropiate:</div>` : ''}
    <div class="cards">${shown.map(it => itemCard(it)).join('')}</div>${list.length > shown.length ? `<button class="btn" data-act="doc-all">Arată toate (${list.length})</button>` : ''}${list.length ? '' : `<div class="muted">${docs.length ? 'Nimic găsit.' : 'Niciun act încă. Fă întâi un dosar cu „Dosar nou”. Apoi „Răsfoiește”: îl fotografiezi foaie cu foaie, iar AI-ul împarte paginile pe acte și citește de la cine e fiecare, data, suma și cât se păstrează.'}</div>`}
    <div class="row"><div class="label grow">Dosare${folders.length ? ` <span class="muted small">${folders.length}</span>` : ''}</div><button class="chip" data-act="doc-folder">${I.plus} Dosar nou</button></div>
      <div class="cards">${folders.map(l => locCard(l)).join('')}</div>${folders.length ? '' : '<div class="muted small">Niciun dosar încă.</div>'}
      ${digital.length ? `<div class="label">Dosare digitale <span class="muted small">${digital.length} · doar în aplicație, nu pe raft</span></div><div class="cards">${digital.map(l => locCard(l, null, { path: false })).join('')}</div>` : ''}`;
}
// ---------------- 1.7.7: the same act put in more than once ----------------
// The server reads what each act holds (its words page by page, the pictures in it) and says which ones are the same.
// The name and the sender do not count: two acts from the same sender with other data inside are two acts. Nothing is
// deleted by itself: the person chooses which one stays; the others go to the bin.
const DUP_WHY = { file: 'Același fișier.', text: 'Același text, pagină cu pagină.', pics: 'Aceleași pagini scanate, aceleași poze.',
  textpics: 'Același text, dar cu alte poze în el (o semnătură, o ștampilă?): uită-te la ele.',
  data: 'N-au text de comparat (sunt scanate), dar AI-ul a citit pe ele același expeditor, aceeași dată și același număr sau sumă: uită-te la ele.' };
let dupTimer = null;
async function loadDupes(force) {
  if (!S.online || S.dupLoading) return;
  if (!force && S.dupes && Date.now() - S.dupes.at < (S.dupes.busy ? 5000 : 90000)) return;
  S.dupLoading = true;
  const before = JSON.stringify(S.dupes?.groups || null);
  try { S.dupes = { ...(await api('api/acts/dupes')), at: Date.now() }; }
  catch (e) { if (!S.dupes) S.dupes = { groups: [], busy: false, at: Date.now(), error: e.message }; }
  finally { S.dupLoading = false; }
  if (/^#(acte|item\/)/.test(location.hash) && (JSON.stringify(S.dupes.groups) !== before || location.hash.startsWith('#acte/dubluri'))) bgRender();
}
// while the server still reads acts, „Acte la fel” asks again now and then
function dupPoll() {
  if (dupTimer) return;
  dupTimer = setTimeout(() => { dupTimer = null; if (location.hash.startsWith('#acte/dubluri')) loadDupes(true); }, 5000);
}
// the groups as they are now: an act deleted meanwhile is left out, a group of one is no group
const dupGroups = () => (S.dupes?.groups || []).map(g => ({ ...g, ids: g.ids.filter(x => itemOf(x)) })).filter(g => g.ids.length > 1);
const dupOf = id => dupGroups().find(g => g.ids.some(x => String(x) === String(id)));
function dupBanner() {
  loadDupes();
  const gs = dupGroups(), n = gs.reduce((s, g) => s + g.ids.length - 1, 0);
  if (!gs.length) return '';
  return `<a class="sugg" href="#acte/dubluri" style="text-decoration:none;color:inherit"><b>${I.layers} Acte puse de mai multe ori: ${nr(gs.length, 'act', 'acte')}</b>
    <span class="small">${nr(n, 'copie în plus', 'copii în plus')}. Le-am comparat după ce scrie în ele, nu după nume sau expeditor. Alegi tu ce păstrezi.</span></a>`;
}
function vDupes(focus) {
  loadDupes();
  const d = S.dupes, all = dupGroups();
  const list = focus ? all.filter(g => g.ids.some(x => String(x) === String(focus))) : all;
  const sureGs = all.filter(g => g.sure), extra = sureGs.reduce((s, g) => s + g.ids.length - 1, 0);
  if (d?.busy) dupPoll();
  return `<div class="row">${backBtn(focus && itemOf(focus) ? '#item/' + esc(focus) : '#acte')}<h2 class="grow">Acte la fel</h2>${statusPill()}</div>
    <div class="muted small">Actele puse de mai multe ori. Le compar după ce scrie în ele, pagină cu pagină, nu după nume sau după cine le-a trimis: două acte de la același expeditor, cu alte date înăuntru, rămân amândouă. „Păstrez acesta” le pune pe celelalte în coș (stau 30 de zile, le poți pune la loc). „Nu sunt la fel” nu mi le mai arată.</div>
    ${d?.busy ? `<div class="muted small">Mai citesc ce scrie în acte: ${d.done} din ${d.total}. Lista se completează singură.</div>` : ''}
    ${!focus && sureGs.length > 1 ? `<button class="btn" data-act="dup-all">${I.check}<span>Păstrez câte unul la cele sigure (${sureGs.length}): ${nr(extra, 'copie merge', 'copii merg')} în coș</span></button>` : ''}
    ${list.map(dupGroup).join('')}
    ${list.length ? '' : `<div class="muted">${!d ? (S.online ? 'Caut…' : 'Merge doar cu semnal: le compară Home Assistant.') : d.busy ? 'Încă nimic la fel.' : 'Niciun act pus de mai multe ori.'}</div>`}
    ${focus && all.length > list.length ? `<a class="btn" href="#acte/dubluri">Toate actele la fel (${all.length})</a>` : ''}`;
}
function dupGroup(g) {
  const its = g.ids.map(itemOf).filter(Boolean);
  return `<div class="dupg"><div class="row" style="gap:8px;align-items:center"><b class="grow">${g.sure ? `${I.check} Sigur la fel` : 'Par la fel: uită-te tu'}</b>
      <button class="chip" data-act="dup-not" data-id="${esc(g.ids.join('-'))}">Nu sunt la fel</button></div>
    <div class="muted small">${esc(DUP_WHY[g.why] || '')}</div>
    <div class="dupx">${its.map(it => dupCard(it, g)).join('')}</div></div>`;
}
function dupCard(it, g) {
  const keep = String(it.id) === String(g.keep), pages = +(g.pages || {})[it.id] || 0, th = it.thumb || it.photo;
  const what = [pages ? nr(pages, 'pagină', 'pagini') : '', it.extra?.mail ? 'din mail' : it.file ? 'PDF' : 'poze', `pus ${agoText(it.created)}`, it.extra?.review ? 'de verificat' : ''].filter(Boolean).join(' · ');
  return `<div class="dupi${keep ? ' keep' : ''}" data-id="${esc(it.id)}">
    <a class="dupth" href="#item/${esc(it.id)}" aria-label="Deschide ${esc(it.name)}">${th ? `<img src="photos/${esc(th)}" alt="" loading="lazy">` : itemThumb(it)}</a>
    <div class="col" style="gap:3px;min-width:0"><a class="name" href="#item/${esc(it.id)}">${esc(it.name)}</a>
      <span class="muted small">${esc(pathOf(it.location_id) || 'fără loc')}</span>
      <span class="muted small">${esc(what)}</span>${keep ? '\n      <span class="small dupk">Propus să rămână</span>' : ''}
      <button class="chip${keep ? ' on' : ''}" data-act="dup-keep" data-id="${esc(it.id)}">Păstrez acesta</button></div></div>`;
}
// on an act's page: the same act is in the app once more
function dupLine(it) {
  if (String(it.id).startsWith('tmp-')) return '';
  loadDupes();
  const g = dupOf(it.id); if (!g) return '';
  const others = g.ids.filter(x => String(x) !== String(it.id)).map(itemOf).filter(Boolean), k = others.length;
  return `<a class="sugg" href="#acte/dubluri/${esc(it.id)}" style="text-decoration:none;color:inherit"><b>${I.layers} ${g.sure ? 'Același act îl mai ai' : 'Pare că îl mai ai'} ${k === 1 ? 'o dată' : `de ${k} ori`}</b>
    <span class="small">${esc(others.map(o => `„${shortName(o.name)}”, în ${pathOf(o.location_id) || 'fără loc'}`).join('; '))}. Alege pe care îl păstrezi.</span></a>`;
}

// ---------------- 1.7.0: the acts that come from mail by themselves ----------------
// The app reads the person's mailbox itself (it only reads: nothing is deleted, moved or marked as read), takes the
// acts out of it (invoices, contracts, insurance, bank, letters) and puts each one in a folder of their digital part,
// which only they see. A mail without a file is itself the act. Each new act waits on „De verificat”.
const MAIL_DOMAINS = { gmail: ['gmail.com', 'googlemail.com'], gmx: ['gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'gmx.com', 'gmx.eu'], webde: ['web.de'],
  yahoo: ['yahoo.com', 'yahoo.de', 'yahoo.ro', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com'], outlook: ['outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'live.com', 'live.de', 'msn.com'],
  tonline: ['t-online.de', 'magenta.de'], icloud: ['icloud.com', 'me.com', 'mac.com'] };
const mailProv = addr => { const d = String(addr || '').split('@')[1]?.trim().toLowerCase() || ''; return Object.keys(MAIL_DOMAINS).find(k => MAIL_DOMAINS[k].includes(d)) || ''; };
const MAIL_HELP = {
  gmail: { name: 'Gmail', steps: ['Gmail cere o „parolă de aplicație”, nu parola contului. O poți face doar dacă la contul Google e pornită „Verificarea în doi pași”.',
    'Deschide pagina de mai jos, logat cu adresa asta de Gmail.', 'Scrie un nume, de exemplu „Inventar”, și apasă „Creează”.',
    'Google îți arată 16 litere în patru grupuri: le copiezi aici, la „Parola de aplicație”. Spațiile nu contează.'],
    link: ['https://myaccount.google.com/apppasswords', 'Deschide parolele de aplicație Google'] },
  gmx: { name: 'GMX', steps: ['Pe gmx.net, în căsuța ta: E-Mail › Einstellungen › „POP3/IMAP Abruf”.', 'Bifează „POP3 und IMAP Zugriff erlauben” și apasă „Speichern”.',
    'Aici scrii parola ta de GMX (dacă ai pornită verificarea în doi pași: o parolă de aplicație făcută acolo).'] },
  webde: { name: 'WEB.DE', steps: ['Pe web.de, în căsuța ta: E-Mail › Einstellungen › „POP3/IMAP Abruf”.', 'Bifează „POP3 und IMAP Zugriff erlauben” și apasă „Speichern”.',
    'Aici scrii parola ta de WEB.DE (dacă ai pornită verificarea în doi pași: o parolă de aplicație făcută acolo).'] },
  yahoo: { name: 'Yahoo', steps: ['Yahoo cere o parolă de aplicație: în contul Yahoo, la Securitatea contului › „Generează parola aplicației”.', 'Copiezi aici parola pe care ți-o dă.'] },
  icloud: { name: 'iCloud', steps: ['Apple cere o parolă de aplicație: pe account.apple.com, la Conectare și securitate › Parole pentru aplicații.', 'Copiezi aici parola pe care ți-o dă.'] },
  tonline: { name: 'T-Online', steps: ['La T-Online scrii „parola de e-mail”, nu parola de login Telekom. O faci în E-Mail Center › Einstellungen › Passwörter.'] },
  outlook: { name: 'Outlook', no: true, steps: ['Outlook și Hotmail nu mai primesc parola în aplicații ca asta (cer logarea Microsoft). Poți trimite actele de acolo mai departe, pe adresa de Gmail, sau le pui cu „PDF din mail”.'] },
  '': { name: '', steps: ['Scrie parola de la mail. Dacă ai pornită verificarea în doi pași, fă la furnizorul tău o parolă de aplicație și scrie-o pe aceea.',
    'Dacă nu merge, la „Mai mult” scrii serverul IMAP (îl găsești în ajutorul furnizorului, la „IMAP”).'] } };
const MAIL_SINCE = () => { const y = new Date().getFullYear(); return [['', 'Toate mailurile, și cele vechi'], [`${y - 10}-01-01`, `Din ${y - 10} încoace`], [`${y - 5}-01-01`, `Din ${y - 5} încoace`],
  [`${y - 2}-01-01`, `Din ${y - 2} încoace`], [`${y}-01-01`, `Din ${y}`], [todayIso(), 'Doar mailurile de azi încolo']]; };
let mailTimer = null;
const mailAccs = () => S.mailInfo?.accounts || S.mail || [];
const mailAcc = id => mailAccs().find(a => String(a.id) === String(id));
async function loadMail() {
  if (!S.online) return;
  try { S.mailInfo = await api('api/mail'); S.mail = S.mailInfo.accounts; if (location.hash === '#mail') bgRender(); } catch { }
}
const mailReview = () => S.items.filter(i => i.kind === 'act' && i.extra?.review);
function mailState(a) {
  if (a.error) return `<span style="color:var(--danger)">${esc(a.error)}</span>`;
  if (!a.enabled) return 'Oprită de tine: n-o mai citesc până o pornești.';
  if (a.busy) return 'Citesc acum…';
  if (a.wait === 'disk') return 'Oprit: pe discul Home Assistant-ului au rămas mai puțin de 1,5 GB liberi.';
  if (a.wait === 'busy') return 'AI-ul e aglomerat acum: mai încerc peste 20 de minute.';
  const old = a.done ? '' : a.progress ? `Trec prin mailurile vechi: ${a.progress}% din căsuță.` : 'Încep cu mailurile vechi, de la cele mai noi spre cele mai vechi.';
  const todo = a.todo ? ` Mai am de citit ${nr(a.todo, 'mail care poate fi act', 'mailuri care pot fi acte')}.` : '';
  const wait = a.wait === 'ai' && (a.todo || !a.done) ? ' Pe azi am folosit cât AI am voie pentru mailuri: continui mâine dimineață.' : '';
  return (old || (a.todo ? '' : 'La zi: mailurile noi le văd la fiecare sfert de oră.')) + todo + wait;
}
function mailCard(a) {
  const nums = [a.made ? nr(a.made, 'act adus', 'acte aduse') : '', a.seen ? `${Number(a.seen).toLocaleString('ro-RO')} mailuri văzute` : '', a.last ? 'ultima dată ' + atText(a.last) : ''].filter(Boolean).join(' · ');
  return `<div class="card col" style="cursor:default;align-items:stretch;gap:6px">
    <div class="row" style="gap:8px">${I.mail}<b class="grow ln">${esc(a.address)}</b></div>
    <div class="small">${mailState(a)}</div>${nums ? `<div class="muted small">${esc(nums)}</div>` : ''}
    ${a.since ? `<div class="muted small">Doar mailurile din ${esc(fmtDate(a.since))} încoace.</div>` : ''}
    <div class="chips"><button class="chip" data-act="mail-run" data-id="${esc(a.id)}">Verifică acum</button>
      <button class="chip ${a.auth ? 'on' : ''}" data-act="mail-pass" data-id="${esc(a.id)}">Parolă nouă</button>
      <button class="chip" data-act="mail-since" data-id="${esc(a.id)}">De când</button>
      <button class="chip" data-act="mail-on" data-id="${esc(a.id)}">${a.enabled ? 'Oprește' : 'Pornește'}</button>
      <button class="chip" data-act="mail-del" data-id="${esc(a.id)}">${I.trash} Scoate</button></div></div>`;
}
const MAIL_HOSTS = { gmail: 'imap.gmail.com', gmx: 'imap.gmx.net', webde: 'imap.web.de', yahoo: 'imap.mail.yahoo.com', tonline: 'secureimap.t-online.de', icloud: 'imap.mail.me.com' };
const guessHost = addr => MAIL_HOSTS[mailProv(addr)] || (String(addr || '').includes('@') ? 'imap.' + String(addr).split('@')[1].trim().toLowerCase() : '');
function mailForm(f, n) {
  const prov = mailProv(f.address), h = MAIL_HELP[prov] || MAIL_HELP[''];
  return `<details class="f" data-d="mail-add${n ? '-more' : ''}" ${n ? '' : 'open'}><summary class="label" style="cursor:pointer">${n ? 'Încă o adresă' : 'Pune adresa de mail'}</summary>
    <div class="col" style="margin-top:8px">
    <label class="f">Adresa de mail<input id="m-addr" type="email" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(f.address || '')}" placeholder="nume@gmail.com"></label>
    <div class="pg-mis small"><b>${h.name ? esc(h.name) + ': ' : ''}${h.no ? 'nu merge' : 'ce faci întâi'}</b><ol style="margin:0;padding-left:20px">${h.steps.map(t => `<li>${esc(t)}</li>`).join('')}</ol>
      ${h.link ? `<a class="chip" href="${esc(h.link[0])}" target="_blank" rel="noopener noreferrer" style="align-self:flex-start;text-decoration:none">${esc(h.link[1])}</a>` : ''}</div>
    ${h.no ? '' : `<label class="f">${prov === 'gmail' ? 'Parola de aplicație (16 litere)' : 'Parola'}<input id="m-pass" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false"></label>
    <label class="f">De când<select id="m-since">${MAIL_SINCE().map(([v, t]) => `<option value="${esc(v)}" ${(f.since || '') === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
    <details class="f" data-d="mail-more"><summary class="small" style="cursor:pointer">Mai mult: serverul, utilizatorul</summary><div class="kf" style="margin-top:6px">
      <label class="f">Serverul IMAP<input id="m-host" value="${esc(f.host || '')}" placeholder="${esc(guessHost(f.address) || 'imap.exemplu.de')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label class="f">Portul<input id="m-port" type="number" inputmode="numeric" value="${esc(f.port || '')}" placeholder="993"></label>
      <label class="f">Utilizatorul, dacă nu e adresa<input id="m-user" value="${esc(f.user || '')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label></div></details>
    <button type="button" class="btn pri" data-act="mail-add">${I.plus} Pune adresa</button>`}</div></details>`;
}
function vMail() {
  const me = S.ingress ? S.meProfile : S.profile, accs = mailAccs(), rev = mailReview().length;
  return `<div class="row">${backBtn('#settings')}<h2 class="grow">Acte din mail</h2>${statusPill()}</div>
    <div class="muted small">Aplicația citește singură căsuța de mail și pune actele (facturi, contracte, asigurări, bancă, scrisori de la firme sau de la stat) în partea digitală, fiecare în dosarul lui. Sare reclamele, newsletterele și mailurile de la familie și prieteni. Un mail fără atașament devine el însuși actul, ca PDF. În căsuța de mail nu schimbă nimic: nu șterge, nu mută, nu marchează ca citit.</div>
    ${rev ? `<a class="btn pri" href="#acte/mail">${I.check} De verificat: ${nr(rev, 'act', 'acte')}</a>` : ''}
    ${me ? '' : '<div class="pg-mis small">Alege întâi cine ești, în Setări › Cine ești: actele din mail sunt doar ale tale.</div>'}
    ${accs.map(mailCard).join('')}
    ${me ? mailForm(S.mailForm || {}, accs.length) : ''}
    ${me ? `<label class="chk"><input type="checkbox" data-act="mail-share" ${S.mailInfo?.share ? 'checked' : ''}><span>Le văd și cei care îmi văd locurile</span></label>` : ''}
    <div class="muted small">${I.lock} ${S.mailInfo?.share ? 'Actele din mailul tău le văd și cei care îți văd locurile (Setări › „Familia vede și locurile mele”, fără cei de la „Cine NU le vede”). Jarvis nu le spune.' : 'Doar tu vezi actele din mailul tău, chiar și în dosarele pe care le vede familia: nici ceilalți, nici Jarvis.'} Parola stă doar în Home Assistant-ul tău; nu se mai arată nicăieri.</div>
    ${S.mailInfo && !S.mailInfo.ai?.spare ? '<div class="muted small">AI-ul are o singură variantă în Home Assistant, așa că mailurile iau puțin din el pe zi (ca Jarvis să aibă loc): prima trecere merge mai încet.</div>' : ''}`;
}
const readMailForm = () => ({ address: ($('#m-addr')?.value || '').trim(), since: $('#m-since')?.value || '', host: ($('#m-host')?.value || '').trim(),
  port: ($('#m-port')?.value || '').trim(), user: ($('#m-user')?.value || '').trim() });
// the help changes with the address (Gmail, GMX…); what was typed stays, the password too
document.addEventListener('change', e => {
  if (e.target.id !== 'm-addr' || location.hash !== '#mail') return;
  const pw = $('#m-pass')?.value || ''; S.mailForm = readMailForm(); render();
  const p = $('#m-pass'); if (p) { p.value = pw; if (!pw) p.focus(); }
});
async function mailAdd(btn) {
  const f = readMailForm(), pw = $('#m-pass')?.value || '';
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(f.address)) return toast('Scrie adresa de mail întreagă, de exemplu nume@gmail.com.');
  if (!pw.trim()) return toast(mailProv(f.address) === 'gmail' ? 'Scrie parola de aplicație de la Google (16 litere).' : 'Scrie parola.');
  if (!S.online) return toast('Merge doar cu semnal: încerc logarea la mail.');
  // 1.7.4: the button itself says it is trying; the address shows as soon as it is saved, also when the answer got lost on the way
  btn.disabled = true; const label = btn.innerHTML; btn.innerHTML = '<span class="spin s"></span> Încerc logarea…';
  const t = toast('Încerc să mă loghez la mail…', 90000), addr = f.address.toLowerCase();
  const done = a => {
    t.remove(); S.mailForm = {}; render();
    loadSnapshot().then(() => bgRender());   // the digital part and its folders, in the background
    info('Gata, logarea merge', `Încep să citesc mailurile de la ${a.address}: întâi ce e nou, apoi cele vechi, de la cele mai noi spre cele mai vechi. Actele găsite apar la „Acte și dosare”, cu lista „De verificat”. Prima trecere poate dura câteva zile.`);
  };
  try {
    const a = await api('api/mail/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, password: pw }) });
    await loadMail(); done(a);
  } catch (e) {
    if (!e.status || e.status >= 500) {   // no answer, or the way to Home Assistant broke: maybe it was saved all the same
      await loadMail(); const a = mailAccs().find(x => x.address === addr);
      if (a) return done(a);
    }
    t.remove(); toast(e.message, 10000);
  } finally { btn.disabled = false; if (btn.isConnected) btn.innerHTML = label; }
}
async function mailCall(id, path, method, body, ok) {
  if (!S.online) return toast('Merge doar cu semnal.');
  try {
    await api(`api/mail/accounts/${encodeURIComponent(id)}${path ? '/' + path : ''}`, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    await loadMail(); if (method === 'DELETE') await loadSnapshot(); render(); if (ok) toast(ok, 4000);
  } catch (e) { toast(e.message, 8000); }
}
// a new password: typed in a field that hides it, sent only to Home Assistant
function askSecret(a) {
  return new Promise(res => {
    const ov = document.createElement('div'); ov.className = 'voice ask'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = `<form class="v-box"><label class="f"><b class="ask-q">Parola nouă pentru ${esc(a.address)}</b><input name="v" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false"></label>
      <div class="ask-text">${a.provider === 'gmail' ? 'La Gmail: o parolă de aplicație nouă (myaccount.google.com/apppasswords).' : 'Parola de la mail (sau parola de aplicație).'}</div>
      <div class="grid2"><button type="button" class="btn" data-c="no">Renunță</button><button class="btn pri">Încearcă</button></div></form>`;
    const end = v => { ov.remove(); off(); res(v); };
    const off = onLeave(() => end(null));
    ov.querySelector('form').onsubmit = e => { e.preventDefault(); end(ov.querySelector('input').value || null); };
    ov.addEventListener('click', e => { if (e.target === ov || e.target.closest('[data-c=no]')) end(null); });
    document.body.append(ov); ov.querySelector('input').focus();
  });
}
// on „Acte și dosare”: what waits to be looked at, and how the reading goes
function mailBanner() {
  const accs = S.mail || [], rev = mailReview().length;
  if (!accs.length) return `<a class="sugg" href="#mail" style="text-decoration:none;color:inherit"><b>${I.mail} Acte din mail, adăugate singure</b><span class="small">Pui adresa de mail o dată, iar aplicația ia singură facturile, contractele și scrisorile din ea, fiecare în dosarul lui.</span></a>`;
  // 1.7.4: each address on its own line
  const line = a => a.error ? `<span style="color:var(--danger)">${esc(a.address)}: ${esc(a.error)}</span>`
    : `${esc(a.address)}: ${!a.enabled ? 'oprită de tine.' : a.done ? 'la zi.' : `trec prin mailurile vechi, ${a.progress || 0}%.`}`;
  return `<div class="sugg"><b>${I.mail} Acte din mail</b>${rev ? `<a class="btn pri" href="#acte/mail">${I.check} De verificat: ${nr(rev, 'act', 'acte')}</a>` : ''}
    <span class="small">${accs.map(line).join('<br>')} <a href="#mail">Setări</a></span></div>`;
}
const mailNote = it => { const m = it.extra?.mail; return m ? [m.subj ? `„${m.subj}”` : '', m.from ? 'de la ' + m.from : '', m.date ? fmtDate(m.date) : ''].filter(Boolean).join(' · ') : ''; };
function vReview() {
  const list = mailReview().sort((a, b) => String(b.extra?.mail?.date || '').localeCompare(String(a.extra?.mail?.date || '')) || b.created - a.created);
  const shown = S.reviewAll ? list : list.slice(0, 60);
  return `<div class="row">${backBtn('#acte')}<h2 class="grow">De verificat</h2>${statusPill()}</div>
    <div class="muted small">Actele venite singure din mail. Uită-te la nume și la dosar: „E bine” îl scoate de pe listă, „Mută” îl duce în alt dosar, „Șterge” îl pune în coș (în mail rămâne). Când ai timp; până atunci stau unde le-a pus aplicația.</div>
    ${list.length > 1 ? `<button class="btn" data-act="mr-all">${I.check} Toate sunt bune (${list.length})</button>` : ''}
    <div class="col" style="gap:10px">${shown.map(it => `<div class="rv">${itemCard(it)}${mailNote(it) ? `<div class="muted small ln" style="padding:0 6px">${I.mail} ${esc(mailNote(it))}</div>` : ''}
      <div class="chips"><button class="chip on" data-act="mr-ok" data-id="${esc(it.id)}">${I.check} E bine</button><button class="chip" data-act="mr-move" data-id="${esc(it.id)}">${I.move} Mută</button><button class="chip" data-act="mr-del" data-id="${esc(it.id)}">${I.trash} Șterge</button></div></div>`).join('')}</div>
    ${list.length > shown.length ? `<button class="btn" data-act="mr-more">Arată toate (${list.length})</button>` : ''}
    ${list.length ? '' : `<div class="muted">Nimic de verificat.${(S.mail || []).length ? '' : ' Actele vin singure după ce pui adresa de mail, în Setări › Acte din mail.'}</div>`}`;
}
async function reviewAll() {
  const ids = mailReview().map(i => i.id).filter(i => !String(i).startsWith('tmp-'));
  if (!ids.length) return;
  if (!S.online) return toast('Merge doar cu semnal.');
  if (!await sure(`Toate cele ${ids.length} acte sunt bune?`, 'Da, toate', { text: 'Le scot de pe lista „De verificat”. Rămân în dosarele în care sunt.' })) return;
  try {
    const r = await api('api/mail/reviewed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    await loadSnapshot(); render(); toast(`Gata: ${nr(r.n, 'act verificat', 'acte verificate')}`);
  } catch (e) { toast(e.message); }
}
// on the page of an act that came from mail: where from, the mail itself, and „E bine” while it waits to be looked at
function mailBlock(it) {
  const m = it.extra?.mail; if (!m) return '';
  return `<div class="pg-mis small" style="background:var(--card2, var(--warnbg))"><b>${I.mail} Venit singur din mail${m.addr ? ': ' + esc(m.addr) : ''}</b>
    <span>${esc([m.from ? 'De la ' + m.from : '', m.date ? fmtDate(m.date) : ''].filter(Boolean).join(', '))}${m.subj ? `<br>„${esc(m.subj)}”` : ''}</span>
    <span class="muted">${m.file ? 'Atașamentul: ' + esc(m.file) : 'Mailul n-avea atașament: actul e chiar textul lui, ca PDF.'}</span>
    ${it.extra?.review ? `<div class="row pg-acts"><span class="grow">De verificat: sunt bune numele și dosarul?</span><button class="chip on" data-act="mr-ok" data-id="${esc(it.id)}">${I.check} E bine</button><button class="chip" data-act="mr-move" data-id="${esc(it.id)}">${I.move} Mută</button></div>` : ''}</div>
    ${String(it.id).startsWith('tmp-') ? '' : `<div class="${m.link ? 'grid2' : 'col'}"><a class="btn" href="#mailul/${esc(it.id)}">${I.mail}<span>Deschide mailul</span></a>${m.link ? gmailBtn(m.link) : ''}</div>`}`;
}
const gmailBtn = link => `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${I.mail}<span>Deschide în Gmail</span></a>`;
const sizeText2 = n => !n ? '' : n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' kB';
// 1.7.6: the mail an act came from, read again from the mailbox. Only its text: nothing in it is loaded from the internet
function vMailMsg(id) {
  if (!S.mailMsg || String(S.mailMsg.id) !== String(id)) { S.mailMsg = { id, loading: true }; loadMailMsg(id); }
  const r = S.mailMsg, it = itemOf(id), head = t => `<div class="row">${backBtn('#item/' + id)}<h2 class="grow" style="overflow-wrap:anywhere">${esc(t)}</h2>${statusPill()}</div>`;
  if (r.loading) return head('Mailul') + spinner('Îl iau din căsuța de mail…');
  if (r.error) return `${head('Mailul')}<div class="pg-mis small">${esc(r.error)}</div>
    <button class="btn" data-act="mailmsg-again" data-id="${esc(id)}">Încearcă iar</button>${it?.extra?.mail?.link ? gmailBtn(it.extra.mail.link) : ''}`;
  const d = r.data, when = d.date ? new Date(d.date * 1000).toLocaleString('ro-RO', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const files = (d.atts || []).map(a => `<a class="chip" href="${esc(pageUrl(`api/items/${encodeURIComponent(id)}/mail/file/${a.n}`))}" target="_blank" rel="noopener" style="text-decoration:none">${I.doc} ${esc(a.name)}${a.size ? ` <span class="muted small">${esc(sizeText2(a.size))}</span>` : ''}</a>`).join('');
  return `${head(d.subject || '(fără subiect)')}
    <div class="card kv mailhead" style="cursor:default">
      <span class="muted small">De la</span><span class="small">${esc(d.from)}</span>
      ${d.to ? `<span class="muted small">Către</span><span class="small">${esc(d.to)}</span>` : ''}
      ${d.cc ? `<span class="muted small">Cc</span><span class="small">${esc(d.cc)}</span>` : ''}
      ${when ? `<span class="muted small">Primit</span><span class="small">${esc(when)}</span>` : ''}
      <span class="muted small">În</span><span class="small">${esc(d.address || '')}</span></div>
    ${files ? `<div class="label">Fișierele din mail</div><div class="chips">${files}</div>` : ''}
    ${d.gmail ? gmailBtn(d.gmail) : ''}
    <div class="mailtext">${esc(d.text || '(mailul n-are text)')}</div>
    <div class="muted small">Aici e doar textul mailului: pozele și linkurile din el nu se deschid. În căsuța de mail nu se schimbă nimic.</div>`;
}
async function loadMailMsg(id) {
  if (!S.online) { S.mailMsg = { id, error: 'Merge doar cu semnal: mailul se ia din căsuța de mail.' }; return; }
  try { S.mailMsg = { id, data: await api(`api/items/${encodeURIComponent(id)}/mail`) }; }
  catch (e) { S.mailMsg = { id, error: e.message }; }
  if (location.hash === '#mailul/' + id) bgRender();
}
// 1.7.6: an act in another language, translated into Romanian only when asked; the original stays as it is
function trBlock(it) {
  if (String(it.id).startsWith('tmp-') || !(it.file || it.photo) || it.extra?.no_ai) return '';
  const iid = esc(it.id), t = S.tr?.[it.id];
  if (!t || t.hidden) return `<button class="btn" data-act="tr-act" data-id="${iid}">${I.ai}<span>${t?.parts?.length ? 'Arată traducerea' : 'Tradu în română'}</span></button>`;
  if (t.loading && !t.parts?.length) return spinner('Traduc în română…');
  if (t.error && !t.parts?.length) return `<div class="pg-mis small">${esc(t.error)}</div><button class="btn" data-act="tr-act" data-id="${iid}">${I.ai}<span>Încearcă iar</span></button>`;
  if (t.ro) return '<div class="muted small">Actul e deja în română.</div>';
  const from = t.lang ? `Din ${esc(t.lang)}. ` : '';
  return `<div class="trbox"><div class="row"><b class="grow">Traducere în română</b><button class="chip" data-act="tr-hide" data-id="${iid}">Ascunde</button></div>
    <div class="muted small">${from}Doar ca s-o înțelegi: actul rămâne cum e, în original.</div>
    ${(t.parts || []).map(x => `<div class="trtext">${esc(x.text)}</div>`).join('')}
    ${t.loading ? spinner('Traduc paginile următoare…') : t.left ? `<button class="btn" data-act="tr-more" data-id="${iid}">Tradu și restul (${t.left === 1 ? 'o pagină' : t.left + ' pagini'})</button>` : ''}</div>`;
}
async function translateAct(id, more) {
  S.tr = S.tr || {};
  const had = S.tr[id];
  if (had?.parts?.length && had.hidden && !more) { had.hidden = false; return render(); }
  if (!S.online) return toast('Merge doar cu semnal.');
  S.tr[id] = { ...(had || {}), loading: true, hidden: false, error: '' }; render();
  try { S.tr[id] = await api(`api/items/${encodeURIComponent(id)}/translate${more ? '?more=1' : ''}`, { method: 'POST' }); }
  catch (e) { S.tr[id] = { ...(had || {}), loading: false, hidden: false, error: e.message }; if (had?.parts?.length) toast(e.message, 5000); }
  if (location.hash === '#item/' + id) render(); else bgRender();
}
// things by condition: spare parts, missing something, to repair, broken
function vStates() {
  const groups = S.conditions.filter(([v]) => v).map(([v, t]) => [t, S.items.filter(i => i.cond === v && i.kind !== 'lucrare')]).filter(g => g[1].length);
  const noted = S.items.filter(i => !i.cond && i.cond_note);
  return `<div class="row">${backBtn('#')}<h2 class="grow">Stări</h2>${statusPill()}</div>
    <div class="muted small">Ce ții de rezervă, ce e incomplet, de reparat sau stricat. Starea o pui la fiecare lucru („Tip, stare…”), sau la mai multe deodată cu „Stare la fiecare”, în pagina cutiei sau a husei.</div>
    ${groups.map(([t, its]) => `<h2>${esc(cap(t))} <span class="muted small">${its.length}</span></h2><div class="cards">${its.map(it => itemCard(it)).join('')}</div>`).join('') || '<div class="muted">Niciun lucru cu altă stare decât „funcționează”.</div>'}
    ${noted.length ? `<h2>Cu observații</h2><div class="cards">${noted.map(it => itemCard(it)).join('')}</div>` : ''}`;
}
// the photo of a place with the spots of what is in it (a shelf, a drawer, a rack in a zone): tap one to go there
const markLabel = k => isLevel(k) ? (k.kind === 'drawer' ? 'S' : '') + k.level : (k.code || placeTitle(k)).slice(0, 8);
function markedPhoto(l, hi) {
  const pins = Object.entries(l.extra?.marks || {}).map(([kid, [x, y]]) => { const k = loc(kid); return k ? `<a class="mk ${String(kid) === String(hi) ? 'on' : ''}" href="#loc/${esc(k.id)}" style="left:${x}%;top:${y}%" title="${esc(placeTitle(k))}">${esc(markLabel(k))}</a>` : ''; }).join('');
  return `<div class="markpic"><img src="${esc(placePhoto(l))}" alt="Poza locului" draggable="false">${pins}</div>`;
}
// one shelf or drawer of a cupboard, as a row of the cupboard drawn from top to bottom
function stackRow(k) {
  const its = S.items.filter(i => String(i.location_id) === String(k.id)), sub = kidsOf(k.id);
  const n = its.length + sub.reduce((a, b) => a + S.items.filter(i => String(i.location_id) === String(b.id)).length, 0);
  const boxes = sub.every(x => x.kind === 'box' && !isBag(x));
  const t = placeThumb(k);
  return `<a class="st-row ${k.kind}" href="#loc/${esc(k.id)}">${t ? `<img class="st-pic" src="${esc(t)}" alt="">` : `<span class="st-n">${k.kind === 'drawer' ? I.drawer : esc(k.level)}</span>`}
    <span class="col grow" style="gap:2px"><b>${addrBadge(k)}${esc(placeTitle(k))}</b><span class="muted small">${esc(posText(k))} · ${n} ${n === 1 ? 'obiect' : 'obiecte'}${sub.length ? ` · ${sub.length} ${boxes ? (sub.length === 1 ? 'cutie' : 'cutii') : sub.length === 1 ? 'loc' : 'locuri'}` : ''}</span></span>
    <span class="st-th">${its.slice(0, 4).map(i => { if (thumbSrc(i)) return `<img src="${esc(thumbSrc(i))}" alt="" loading="lazy">`; const ic = ITEM_ICONS[iconKey(i)]; return ic ? `<span class="st-ic" style="--ic:${ic[0]}">${ico(ic[1])}</span>` : ''; }).join('')}</span></a>`;
}
// „Mută mai multe”: tick things and boxes, then choose where they all go
function selBlock(l, items, kids) {
  const s = S.sel, n = s.items.length + s.locs.length;
  const row = (k, id, name, sub, on) => `<label class="sel-row"><input type="checkbox" data-act="sel-chk" data-k="${k}" data-id="${esc(id)}" ${on ? 'checked' : ''}><span class="grow">${name}</span><span class="muted small">${esc(sub)}</span></label>`;
  return `<div class="sugg"><b>Bifează ce muți</b><div class="list">
    ${kids.map(k => row('loc', k.id, `${codeBadge(k)} ${esc(placeTitle(k))}`, kindName(k), s.locs.includes(String(k.id)))).join('')}
    ${items.map(it => row('item', it.id, esc(it.name), it.qty > 1 ? '×' + it.qty : '', s.items.includes(String(it.id)))).join('')}</div>
    <div class="grid2"><button class="btn" data-act="sel-cancel">Renunță</button><button class="btn pri" data-act="sel-move" ${n ? '' : 'disabled'}>${n ? `Mută ${n === 1 ? 'unul' : 'cele ' + n}` : 'Bifează ce muți'}</button></div></div>`;
}
// the way to a thing: location › room › cupboard › shelf, with the photos and the spot marked on each
const routeSteps = lid => { const out = []; const seen = new Set(); let l = loc(lid); while (l && !seen.has(l.id)) { seen.add(l.id); out.unshift(l); l = loc(l.parent_id); } return out; };
function routeStep(s, nxt, big, deep) {
  const mark = nxt && s.extra?.marks?.[String(nxt.id)];
  const ph = big ? placePhoto(s) : placeThumb(s);
  const there = nxt ? placeTitle(nxt) + (posText(nxt) ? ', ' + posText(nxt) : '') : '';
  return `<li><a class="r-step" href="#loc/${esc(s.id)}">
    ${ph ? `<span class="r-pic"><img src="${esc(ph)}" alt="" draggable="false">${mark ? `<span class="mk on" style="left:${mark[0]}%;top:${mark[1]}%"></span>` : ''}</span>` : big ? '' : `<span class="r-ico">${s.kind === 'box' ? I[formOf(s) || 'box'] : I[s.kind] || I.shelf}</span>`}
    <span class="col" style="gap:2px"><b>${codeBadge(s)} ${addrBadge(s)}${esc(placeTitle(s))}</b><span class="muted small">${esc([kindName(s), posText(s)].filter(Boolean).join(' · '))}</span>
    ${big && there ? `<span class="small">${mark ? 'Semnul de pe poză: ' : 'Acolo: '}<b>${esc(there)}</b></span>` : ''}
    ${s.kind === 'cupboard' && isFront(nxt) ? `<span class="r-front">${frontHtml(frontCells(s), { hi: nxt.id, small: !big, links: false })}</span>` : ''}${isRack(s) && nxt ? `<span class="r-front">${rackHtml(s, { hi: (rackStep(deep ?? nxt.id) || nxt).id, small: !big, links: false })}</span>` : ''}</span></a></li>`;
}
function vRoute(id) {
  const it = itemOf(id); if (!it) return `<div class="row">${backBtn()}<h2>Obiectul nu există</h2></div>`;
  const steps = routeSteps(it.location_id);
  return `<div class="row">${backBtn('#item/' + it.id)}<h2 class="grow">Cum ajungi la ${esc(it.name)}</h2></div>
    ${steps.length ? `<ol class="route big">${steps.map((s, i) => routeStep(s, steps[i + 1], true, it.location_id)).join('')}
      <li><div class="r-step">${photoSrc(it) ? `<span class="r-pic"><img src="${esc(photoSrc(it))}" alt=""></span>` : itemThumb(it)}<span class="col" style="gap:2px"><b>${esc(it.name)}${it.qty > 1 ? ' ×' + it.qty : ''}</b>${it.out_note ? `<span class="out">scos · ${esc(it.out_note)}</span>` : '<span class="muted small">aici e</span>'}</span></div></li></ol>
      ${steps.some(s => placePhoto(s)) ? '' : '<div class="muted small">Cu o poză la dulap și la fiecare raft (⋯ Mai mult › „Poză la loc”), drumul se vede și în poze.</div>'}`
    : '<div class="muted">Nu are loc încă.</div>'}`;
}
// on the photo of a place: where each shelf, drawer or box is (tap the photo)
function vMarks(id) {
  const l = loc(id); if (!l) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`;
  const st = stackOf(l), ks = [...st, ...kidsOf(l.id).filter(k => !st.includes(k))];
  if (!S.marks || String(S.marks.id) !== String(id)) S.marks = { id: String(id), draft: { ...(l.extra?.marks || {}) }, cur: null };
  const m = S.marks;
  if (!ks.some(k => String(k.id) === String(m.cur))) m.cur = (ks.find(k => !m.draft[String(k.id)]) || ks[0])?.id ?? null;
  return `<div class="row">${backBtn('#loc/' + id)}<h2 class="grow">Unde e fiecare pe poză</h2></div>
    <div class="muted small">Alege din listă, apoi atinge pe poză unde e. Așa drumul până la un lucru se vede pe poze.</div>
    <div class="chips">${ks.map(k => `<button class="chip ${String(k.id) === String(m.cur) ? 'on' : ''}" data-act="mk-cur" data-id="${esc(k.id)}">${m.draft[String(k.id)] ? '✓ ' : ''}${esc(placeTitle(k))}</button>`).join('')}</div>
    <div class="markpic edit" data-act="mk-tap"><img src="${esc(placePhoto(l))}" alt="Poza locului" draggable="false">${Object.entries(m.draft).map(([kid, [x, y]]) => { const k = loc(kid); return k ? `<span class="mk ${String(kid) === String(m.cur) ? 'on' : ''}" style="left:${x}%;top:${y}%">${esc(markLabel(k))}</span>` : ''; }).join('')}</div>
    <div class="grid2"><button class="btn" data-act="mk-clear">Șterge semnul</button><button class="btn pri" data-act="mk-save">Gata</button></div>`;
}

// ---------------- 1.5.2: a cupboard seen from the front: doors, drawers and a vitrine, in columns ----------------
// Each one is a place in the cupboard with extra.col (the column, from the left) and extra.row (from the top). Behind
// a door, or in a vitrine, there are shelves and drawers of their own (Raftul 1, Sertarul 1…, numbered from the top).
const FRONT_KINDS = ['door', 'drawer', 'vitrine'];
const FRONT_H = { door: 3, drawer: 1, vitrine: 7 };   // how tall each is drawn
const isFront = l => !!l && FRONT_KINDS.includes(l.kind) && +l.extra?.col > 0 && loc(l.parent_id)?.kind === 'cupboard';
// the columns, left to right, each from the top down
function frontCols(u) {
  const cols = [];
  (u ? kidsOf(u.id) : []).filter(isFront).forEach(f => { (cols[+f.extra.col - 1] ||= []).push(f); });
  return cols.filter(Boolean).map(c => c.sort((a, b) => (+a.extra.row || 0) - (+b.extra.row || 0)));
}
const FRONT_NAME = { door: 'Ușa', drawer: 'Sertarul', vitrine: 'Vitrina' };
const colWord = (i, n) => n < 2 ? '' : i === 0 ? 'din stânga' : i === n - 1 ? 'din dreapta' : n === 3 ? 'din mijloc' : `din coloana ${i + 1}`;
const rowWord = (i, n, fem) => n < 2 ? '' : i === 0 ? 'de sus' : i === n - 1 ? 'de jos' : n === 3 ? 'din mijloc' : fem ? `a ${i + 1}-a de sus` : `al ${i + 1}-lea de sus`;
// „Ușa de sus din stânga”, „Sertarul din dreapta”, „Vitrina”: where it is, among the others of its kind
function frontNames(cols) {
  return cols.map((col, ci) => col.map(f => {
    const same = col.filter(x => x.kind === f.kind), elsewhere = cols.some((c, cj) => cj !== ci && c.some(x => x.kind === f.kind));
    return [FRONT_NAME[f.kind], rowWord(same.indexOf(f), same.length, f.kind !== 'drawer'), elsewhere ? colWord(ci, cols.length) : ''].filter(Boolean).join(' ');
  }));
}
const frontAt = l => { const cols = frontCols(loc(l?.parent_id)); for (const [ci, c] of cols.entries()) { const ri = c.findIndex(x => String(x.id) === String(l.id)); if (ri >= 0) return { cols, ci, ri }; } return null; };
// the name the app gives it where it is now (a name typed by hand stays)
const frontNameOf = l => { const a = frontAt(l); return a ? frontNames(a.cols)[a.ci][a.ri] : ''; };
// „în stânga, sus”: for one renamed by hand
function frontPos(l) {
  const a = frontAt(l); if (!a) return '';
  const n = a.cols.length, m = a.cols[a.ci].length, ci = a.ci, ri = a.ri;
  return [n < 2 ? '' : ci === 0 ? 'în stânga' : ci === n - 1 ? 'în dreapta' : n === 3 ? 'pe mijloc' : `coloana ${ci + 1}`,
    m < 2 ? '' : ri === 0 ? 'sus' : ri === m - 1 ? 'jos' : m === 3 ? 'la mijloc' : `${ordM(ri + 1)} de sus`].filter(Boolean).join(', ');
}
const innerOf = (f, kind) => levelKids(f).filter(k => (k.kind === 'drawer') === (kind === 'drawer')).length;
// what the drawing shows of each: the kind (or the name given by hand), what is behind it, how many things are in it
const frontCells = u => frontCols(u).map(c => c.map(f => ({ id: f.id, kind: f.kind, title: placeTitle(f), label: f.name === frontNameOf(f) ? KIND[f.kind] : placeTitle(f),
  drawers: innerOf(f, 'drawer'), shelves: innerOf(f, 'shelf'), n: countIn(f.id) })));
function frontHtml(cols, { hi, small, links = !small } = {}) {
  return `<div class="front ${small ? 'sm' : ''}">${cols.map(col => `<div class="fcol" style="flex:${col.length === 1 && col[0].kind === 'vitrine' ? .75 : 1}">${col.map(f => {
    const inner = [f.drawers && nr(+f.drawers, 'sertar', 'sertare'), f.shelves && nr(+f.shelves, 'raft', 'rafturi')].filter(Boolean).join(', ');
    const body = small ? '' : `<span class="fc-t">${esc(f.label || KIND[f.kind])}</span>${inner ? `<span class="fc-in">${esc(inner)}</span>` : ''}${f.n ? `<span class="fc-n" title="${esc(nr(f.n, 'obiect', 'obiecte'))}">${f.n}</span>` : ''}`;
    const attrs = `class="fc ${f.kind}${hi != null && String(f.id) === String(hi) ? ' hi' : ''}" style="flex:${FRONT_H[f.kind]}"`;
    return links && f.id ? `<a ${attrs} href="#loc/${esc(f.id)}" aria-label="${esc(f.title || f.label)}">${body}<i class="fc-h"></i></a>` : `<div ${attrs}>${body}<i class="fc-h"></i></div>`;
  }).join('')}</div>`).join('')}</div>`;
}
// the cupboard drawn small, with that door (or drawer, or vitrine) lit: on the page of what is in it, on the way to a thing
function frontMini(f, to) {
  const u = isFront(f) && loc(f.parent_id); if (!u) return '';
  return `<a class="front-mini" href="${esc(to || '#loc/' + f.id)}">${frontHtml(frontCells(u), { hi: f.id, small: true })}
    <span class="small grow">În ${esc(kindArt(u))} „${esc(placeTitle(u))}”: <b>${esc(placeTitle(f))}</b>${frontNameOf(f) === f.name ? '' : ` <span class="muted">(${esc(frontPos(f))})</span>`}</span></a>`;
}
const frontStep = lid => routeSteps(lid).find(isFront);   // the door, drawer or vitrine on the way to a place
// 1.5.8: a rack seen from the front: its bays side by side (bay 1 on the side extra.dir says), each with its levels from the top down
function rackCols(r) {
  const bays = baysOf(r), cols = (bays.length ? bays : [r]).map(b => ({ b: bays.length ? b : null, cells: stackOf(b) }));
  return r.extra?.dir === 'right' ? cols.reverse() : cols;
}
function rackHtml(r, { hi, small, links = !small } = {}) {
  const a = hi != null ? rackAt(loc(hi)) : null, L = rackLetter(r), on = x => !!x && hi != null && String(x.id) === String(hi);
  const cell = k => {
    const n = countIn(k.id), attrs = `class="rc ${k.kind}${on(k) ? ' hi' : ''}"`, body = small ? '' : `<b>${esc(L ? addrOf(k) : cellNo(k))}</b>${n ? `<i>${n}</i>` : ''}`;
    return links ? `<a ${attrs} href="#loc/${esc(k.id)}" aria-label="${esc(placeTitle(k))}">${body}</a>` : `<span ${attrs}>${body}</span>`;
  };
  return `<div class="rack${small ? ' sm' : ''}">${rackCols(r).map(c => `<div class="rcol${c.b && on(c.b) && !a?.cell ? ' hi' : ''}">${!c.b ? ''
    : links ? `<a class="rc-h" href="#loc/${esc(c.b.id)}">${c.b.extra.bay}</a>` : `<span class="rc-h">${c.b.extra.bay}</span>`}${c.cells.map(cell).join('') || '<span class="rc empty"></span>'}</div>`).join('')}</div>`;
}
// the rack drawn small, with that level (or bay) lit: on the page of a thing on it, on the way to it
function rackMini(l, to) {
  const a = rackAt(l); if (!a || (!a.bay && !a.cell)) return '';
  const where = [a.bay && `deschiderea ${a.bay.extra.bay}`, a.cell && `${a.cell.kind === 'drawer' ? 'sertarul' : 'nivelul'} ${a.cell.level} ${orderOf(loc(a.cell.parent_id)) === 'top' ? 'de sus' : 'de jos'}`].filter(Boolean).join(', ');
  return `<a class="front-mini" href="${esc(to || '#loc/' + a.rack.id)}">${rackHtml(a.rack, { hi: (a.cell || a.bay).id, small: true })}
    <span class="small grow">${addrBadge(a.cell || a.bay)}În ${esc(kindArt(a.rack))} „${esc(placeTitle(a.rack))}”: <b>${esc(where)}</b></span></a>`;
}
// under the big drawing: how it is counted, with an example
function rackLegend(r) {
  const L = rackLetter(r), b = baysOf(r).length, low = orderOf(r) !== 'top';
  return [b ? `Deschiderea 1 e cea din ${r.extra?.dir === 'right' ? 'dreapta' : 'stânga'}` : '', `nivelurile se numără ${low ? 'de jos (1 = jos)' : 'de sus (1 = sus)'}`,
    L ? `${L}-${b ? '2-' : ''}3 = ${b ? 'deschiderea 2, ' : ''}nivelul 3` : ''].filter(Boolean).join('; ').replace(/^./, c => c.toUpperCase()) + '. Atinge o căsuță: vezi ce e acolo.';
}
// „Forma dulapului”: the columns, each from the top down, edited before anything is made
function frontDraft(u) {
  return frontCols(u).map(c => c.map(f => {
    const d = innerOf(f, 'drawer'), sh = innerOf(f, 'shelf');
    return { id: f.id, kind: f.kind, drawers: d, shelves: sh, min_d: d, min_s: sh, full: countIn(f.id) > 0 || descOf(f.id).some(x => !isLevel(x)) };
  }));
}
function vFront(id) {
  const u = loc(id); if (!u || u.kind !== 'cupboard') return `<div class="row">${backBtn()}<h2>Dulapul nu există</h2></div>`;
  if (!S.front || String(S.front.id) !== String(id)) S.front = { id: String(id), text: '', cols: frontDraft(u) };
  const F = S.front; if (!F.cols.length) F.cols = [[]];
  const names = frontNames(F.cols), any = F.cols.some(c => c.length), had = frontCols(u).length;
  const colName = (ci, n) => n < 2 ? 'Dulapul, de sus în jos' : `Coloana ${ci + 1}${ci === 0 ? ', în stânga' : ci === n - 1 ? ', în dreapta' : n === 3 ? ', pe mijloc' : ''}`;
  const num = (f, ci, ri, k, word, min) => `<label class="fe-n"><input type="number" min="${min || 0}" max="12" inputmode="numeric" data-fe="${k}" data-c="${ci}" data-r="${ri}" value="${+f[k] || 0}" aria-label="${word}"> ${word}</label>`;
  const row = (f, ci, ri, n) => `<div class="fe-row"><span class="fe-ic">${I[f.kind]}</span>
    <select data-act="fe-kind" data-c="${ci}" data-r="${ri}" aria-label="Ce e: ${esc(names[ci][ri])}">${FRONT_KINDS.map(k => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${KIND[k]}</option>`).join('')}</select>
    <span class="fe-sub"><span class="muted small ln">${esc(f.id && loc(f.id) && loc(f.id).name !== frontNameOf(loc(f.id)) ? placeTitle(loc(f.id)) : names[ci][ri])}${f.full ? ' · are lucruri în ea' : ''}</span>
      ${f.kind === 'drawer' ? '' : `<span class="fe-ns">${num(f, ci, ri, 'drawers', 'sertare', f.min_d)}${num(f, ci, ri, 'shelves', 'rafturi', f.min_s)}</span>`}</span>
    <span class="fe-btns"><button class="chip" data-act="fe-up" data-c="${ci}" data-r="${ri}" ${ri ? '' : 'disabled'} aria-label="Mai sus">↑</button><button class="chip" data-act="fe-down" data-c="${ci}" data-r="${ri}" ${ri < n - 1 ? '' : 'disabled'} aria-label="Mai jos">↓</button>${f.full ? '' : `<button class="chip" data-act="fe-rm" data-c="${ci}" data-r="${ri}" aria-label="Scoate">×</button>`}</span></div>`;
  return `<div class="row">${backBtn('#loc/' + id)}<h2 class="grow">Forma dulapului</h2></div>
    <div class="muted small">${esc(placeTitle(u))}, văzut din față: coloanele de la stânga la dreapta, în fiecare ce e de sus în jos. Fac din ele ușile, sertarele și vitrina, cu sertarele și rafturile din spatele ușilor.</div>
    <details class="f" data-d="fe-say" ${any ? '' : 'open'}><summary class="label" style="cursor:pointer">Spune-mi cum arată și îl desenez eu</summary>
      <div class="col" style="margin-top:8px"><textarea id="fe-text" rows="3" placeholder="ex. în stânga sus o ușă cu 2 sertare, jos 3 sertare; în dreapta o vitrină cu 4 rafturi">${esc(F.text)}</textarea>
      ${F.busy ? spinner('Îl desenez…') : `<div class="grid2"><button class="btn pri" data-act="fe-ai">Desenează-l</button><button class="btn" data-act="fe-photo">${I.cam}<span>Din poză</span></button></div>`}
      ${F.asked && !F.busy && online() ? `<div class="row" style="gap:8px;flex-wrap:wrap"><span class="muted small grow">${F.unsure ? 'N-am înțeles tot din cuvinte.' : 'Nu e bine?'}</span><button class="chip" data-act="fe-ask-ai">Întreabă AI-ul</button></div>` : ''}
      <div class="muted small">Din cuvinte îl desenez pe telefon, și fără semnal. La AI ajung doar poza sau, dacă apeși „Întreabă AI-ul”, textul.</div></div></details>
    ${any ? frontHtml(F.cols.map(c => c.map(f => ({ ...f, label: KIND[f.kind] }))), { links: false }) : ''}
    ${F.cols.map((col, ci) => `<div class="fe-col"><div class="row" style="gap:6px"><b class="grow">${colName(ci, F.cols.length)}</b>
      ${col.length ? `<button class="chip" data-act="fe-copy" data-c="${ci}">Copiază</button>` : ''}
      ${F.cols.length > 1 && !col.some(f => f.full) ? `<button class="chip" data-act="fe-rmcol" data-c="${ci}" aria-label="Scoate coloana ${ci + 1}">×</button>` : ''}</div>
      ${col.map((f, ri) => row(f, ci, ri, col.length)).join('') || '<div class="muted small">Goală încă: adaugă de sus în jos.</div>'}
      <div class="chips">${FRONT_KINDS.map(k => `<button class="chip" data-act="fe-add" data-c="${ci}" data-k="${k}">${I.plus} ${KIND[k]}</button>`).join('')}</div></div>`).join('')}
    <button class="btn" data-act="fe-addcol">${I.plus} Încă o coloană, în dreapta</button>
    <button class="btn pri" data-act="fe-save" style="position:sticky;bottom:16px" ${any ? '' : 'disabled'}>${had ? 'Salvează forma' : 'Creează ușile și sertarele'}</button>`;
}
const feRead = () => { const t = $('#fe-text'); if (t && S.front) S.front.text = t.value; };
// 1.5.2: the front of a cupboard read from the person's own words, on the phone: no AI and no signal needed.
// „ușă sus cu 2 sertare, jos un sertar…; pe mijloc o vitrină; în dreapta la fel” → [[{k, drawers, shelves}]] (as the AI
// answers), and unsure when some words were not known (then „Întreabă AI-ul” is offered).
const FW = {
  num: { un: 1, una: 1, unu: 1, o: 1, doi: 2, doua: 2, trei: 3, patru: 4, cinci: 5, sase: 6, sapte: 7, opt: 8, noua: 9, zece: 10 },
  door: ['usa', 'usi', 'usile', 'usii', 'usita', 'usite', 'usiti'],
  drawer: ['sertar', 'sertarul', 'sertare', 'sertarele', 'sertaras', 'sertarase', 'sertaru', 'sertarului'],
  vitrine: ['vitrina', 'vitrine', 'vitrinei', 'vitrinele'],
  shelf: ['raft', 'raftul', 'rafturi', 'rafturile', 'polita', 'polite', 'politi'],
  left: ['stanga'], right: ['dreapta'], mid: ['mijloc', 'mijlocul', 'centru', 'centrul'], next: ['coloana', 'coloane', 'coloanei', 'langa'],
  top: ['sus', 'deasupra', 'susul'], bottom: ['jos', 'josul'], below: ['dedesubt', 'dedesupt', 'sub', 'dedesuptul'],
  sep: [',', 'iar', 'apoi', 'dupa', 'urmeaza'],
  fill: ['si', 'este', 'e', 'sunt', 'are', 'au', 'avem', 'am', 'in', 'ia', 'ea', 'el', 'ei', 'ele', 'la', 'pe', 'de', 'din', 'spate', 'spatele',
    'interior', 'interiorul', 'inauntru', 'iarasi', 'iarashi', 'nou', 'cam', 'asa', 'arata', 'dulapul', 'dulap', 'dulapului', 'mobila',
    'partea', 'parte', 'care', 'se', 'afla', 'vede', 'vad', 'mai', 'tot', 'toata', 'ca', 'lui', 'fiecare', 'cate', 'mare', 'mari', 'mic',
    'mica', 'mici', 'inalt', 'inalta', 'inalte', 'primul', 'prima', 'al', 'a', 'doilea', 'treia', 'treilea', 'rand', 'randul', 'nivel',
    'etaj', 'acolo', 'aici', 'acelasi', 'aceeasi', 'ce', 'cum', 'deschis', 'deschisa', 'inchis', 'inchisa', 'unde', 'asta', 'plus', 'cu',
    'fel', 'sticla', 'ultimul', 'ultima', 'apoi', 'dar', 'cel', 'cea', 'putin', 'cele', 'cei', 'mea', 'meu'],
};
const near1 = (a, b) => {   // one letter missing, added or changed: „mijoc”, „sertre”
  const la = a.length, lb = b.length; if (Math.abs(la - lb) > 1 || Math.min(la, lb) < 4) return false;
  let i = 0, j = 0, d = 0;
  while (i < la && j < lb) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (la > lb) i++; else if (lb > la) j++; else { i++; j++; } }
  return d + (la - i) + (lb - j) <= 1;
};
function fwClass(w) {
  if (/^\d+$/.test(w)) return 'num';
  if (w in FW.num) return 'num';
  const cls = ['door', 'drawer', 'vitrine', 'shelf', 'left', 'right', 'mid', 'next', 'top', 'bottom', 'below', 'sep', 'fill'];
  for (const c of cls) if (FW[c].includes(w)) return c;
  for (const c of cls.slice(0, 11)) if (FW[c].some(x => near1(w, x))) return c;
  return '';
}
function parseFront(text) {
  const toks = norm(text).replace(/(\d+)([a-z])/g, '$1 $2').replace(/[;.!?:()\/\n]+/g, ' , ').replace(/,/g, ' , ').split(/\s+/).filter(Boolean);
  const cls = toks.map(fwClass), ELEM = ['door', 'drawer', 'vitrine'], POS = ['left', 'right', 'mid', 'next', 'top', 'bottom', 'below'];
  const cols = [[]], bottom = [false];
  let unsure = false, num = null, cu = false, group = null, clause = null, pend = [];   // clause: what was named since the last comma
  const cur = () => cols.length - 1;
  const newCol = () => { if (cols[cur()].length) { cols.push([]); bottom.push(false); } };
  const goesNext = (k, marks) => marks.some(m => m === 'right' || m === 'next' || (m === 'left' && cols.length > 1))
    || (marks.includes('mid') && (k === 'vitrine' || bottom[cur()]))
    || (marks.includes('top') && bottom[cur()]);
  // a word of place before a door, drawer or vitrine is about it; after one (before „cu”, a comma or the end), about that one
  const before = i => { for (let j = i + 1; j < toks.length; j++) { const c = cls[j]; if (ELEM.includes(c) || toks[j] === 'fel') return true; if (c === 'fill' && toks[j] !== 'cu' || c === 'num' || POS.includes(c)) continue; return false; } return false; };
  const inside = i => toks[i + 1] === 'in' && ['ea', 'ia', 'el', 'spate', 'spatele', 'interior'].includes(toks[i + 2]);
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i], c = cls[i];
    if (!c) { unsure = true; continue; }
    if (c === 'sep') { cu = false; num = null; clause = null; continue; }
    if (c === 'num') { if (toks[i - 1] !== 'a') num = Math.min(/^\d+$/.test(w) ? +w : FW.num[w], 12); continue; }   // „a doua coloană” is no count
    if (w === 'cu') { cu = true; continue; }
    if (w === 'fel' && toks[i - 1] === 'la') {   // „la fel (ca în stânga)”: that column once more
      const fromLeft = toks.slice(i + 1, i + 5).includes('stanga') || pend.includes('right');   // „în dreapta la fel”: as on the left
      const src = cols[cur()].length ? cols[cur()] : cols[cur() - 1] || [];
      const copy = (fromLeft ? cols[0] : src).map(f => ({ ...f }));
      if (copy.length) { newCol(); cols[cur()].push(...copy); group = clause = null; }
      pend = []; while (i + 1 < toks.length && cls[i + 1] !== 'sep') i++;
      continue;
    }
    if (w === 'sticla') { if (group && group[0].k === 'door') group.forEach(f => { f.k = 'vitrine'; delete f.drawers; }); continue; }
    if (c === 'fill') continue;
    if (POS.includes(c)) {
      const m = c === 'bottom' && toks[i - 1] === 'in' ? 'below' : c;   // „în jos” = underneath, not at the very bottom
      if (before(i) || !clause) { pend.push(m); continue; }
      // after a door, drawer or vitrine (and before „cu”, a comma or the end): about it
      if (m === 'bottom') bottom[cur()] = true;
      if (['right', 'next', 'left'].includes(m) || (m === 'mid' && clause[0].k === 'vitrine')) {
        const col = cols[cur()];
        if (col.length > clause.length) { col.splice(col.length - clause.length, clause.length); cols.push([...clause]); bottom.push(false); }
      }
      continue;
    }
    if (c === 'shelf') {
      const n = num ?? (w.endsWith('i') || w.endsWith('le') ? 2 : 1); num = null;
      if (group && group[0].k !== 'drawer') group.forEach(f => { f.shelves = n; }); else unsure = true;
      continue;
    }
    const plural = /(i|e|ele|ile)$/.test(w) && !['usa', 'vitrina'].includes(w);
    let n = num ?? (plural ? 2 : 1); num = null;
    if (c === 'drawer' && group && group[0].k !== 'drawer' && (cu || inside(i)) && !group.some(f => f.drawers)) {
      group.forEach(f => { f.drawers = n; }); continue;   // „ușă cu 2 sertare (în ea)”: the drawers behind that door
    }
    if (plural && num === null && !/^\d/.test(toks[i - 1] || '') && !(toks[i - 1] in FW.num)) unsure = true;
    if (goesNext(c, pend)) newCol();
    if (pend.includes('bottom')) bottom[cur()] = true;
    group = clause = Array.from({ length: n }, () => ({ k: c }));
    cols[cur()].push(...group);
    pend = []; cu = false;
  }
  return { cols: cols.filter(c => c.length), unsure };
}
// what the AI drew (from words or a photo) goes into the editor; what is already made keeps its place, and what has
// things in it is never dropped
function frontFromAI(cols) {
  const F = S.front, old = F.cols;
  F.cols = cols.map((c, ci) => c.map((x, ri) => {
    const o = old[ci]?.[ri]?.id ? old[ci][ri] : null;
    return { ...(o || {}), kind: x.k, drawers: Math.max(x.drawers || 0, o?.min_d || 0), shelves: Math.max(x.shelves || 0, o?.min_s || 0) };
  }));
  const used = new Set(F.cols.flat().map(f => String(f.id)));
  old.forEach((c, ci) => c.forEach(f => { if (f.id && f.full && !used.has(String(f.id))) (F.cols[ci] ||= []).push(f); }));
  for (let i = 0; i < F.cols.length; i++) F.cols[i] ||= [];
}
async function readFront(blob, ai) {
  const F = S.front; if (!F) return; feRead();
  if (!blob && !F.text.trim()) return toast('Scrie întâi cum arată');
  if (!blob && !ai) {   // from words: on the phone, without AI and without signal
    const p = parseFront(F.text);
    F.asked = true; F.unsure = p.unsure || !p.cols.length;
    if (!p.cols.length) { render(); return toast(online() ? 'Nu am înțeles din cuvinte. Apasă „Întreabă AI-ul” sau fă-l de mână, mai jos.' : 'Nu am înțeles. Scrie cu „ușă”, „sertar” și „vitrină”, pe coloane, sau fă-l de mână, mai jos.', 5000); }
    frontFromAI(p.cols); render();
    return toast(p.unsure ? 'Uite cum l-am înțeles, dar n-am știut toate cuvintele. Schimbă ce nu e bine sau apasă „Întreabă AI-ul”.' : 'Uite cum l-am înțeles. Schimbă ce nu e bine, apoi apasă jos pe buton.', 5000);
  }
  if (!online()) return toast(blob ? 'Poza ajunge la AI doar cu semnal. Îl poți face de mână, mai jos.' : 'AI-ul merge doar cu semnal. Îl poți face de mână, mai jos.');
  const fd = new FormData();
  if (blob) fd.append('photo', await shrink(blob, 1600, 0.85), 'dulap.jpg'); else fd.append('text', F.text.trim());
  F.busy = true; render();
  try {
    const r = await api('api/front/read', { method: 'POST', body: fd });
    if (S.front !== F) return;
    frontFromAI(r.cols || []); F.asked = false;
    toast('Uite cum l-am înțeles. Schimbă ce nu e bine, apoi apasă jos pe buton.', 4500);
  } catch (e) { toastAction(e.message || 'AI-ul n-a răspuns', 'Încearcă din nou', () => readFront(blob, ai)); }
  finally { F.busy = false; render(); }
}
// one door, drawer or vitrine more, fewer, moved: then everything is made, renamed or moved at once
async function saveFront() {
  const F = S.front, u = F && loc(F.id); if (!u) return; feRead();
  const cols = F.cols.filter(c => c.length);
  if (!cols.length) return toast('Adaugă măcar o ușă, un sertar sau o vitrină');
  const before = frontCols(u), oldNames = new Map();
  frontNames(before).forEach((c, ci) => c.forEach((nm, ri) => oldNames.set(String(before[ci][ri].id), nm)));
  const names = frontNames(cols), keep = new Set(cols.flat().filter(f => f.id).map(f => String(f.id)));
  // taken out of the drawing: only what is empty (the editor keeps the others), and only with signal
  const gone = before.flat().filter(f => !keep.has(String(f.id)));
  if (gone.length && !S.online) return toast('Scosul din desen merge doar cu semnal. Restul îl poți face acum: pune-le la loc.');
  for (const f of gone) {
    if (countIn(f.id) || descOf(f.id).some(x => !isLevel(x))) continue;
    try { await api(`api/locations/${f.id}?contents=all&key=${binKey()}`, { method: 'DELETE' }); } catch (e) { toast(e.message); }
  }
  if (gone.length) await loadSnapshot();
  const made = { door: 0, drawer: 0, vitrine: 0 }, inner = { drawer: 0, shelf: 0 };
  for (const [ci, col] of cols.entries()) for (const [ri, f] of col.entries()) {
    const pos = { col: ci + 1, row: ri + 1 }, was = f.id && loc(f.id);
    let fid = f.id;
    if (was) {
      const data = { id: was.id };
      if (was.kind !== f.kind) data.kind = f.kind;
      if (+was.extra?.col !== pos.col || +was.extra?.row !== pos.row) data.extra = { ...(was.extra || {}), ...pos };
      if (was.name === oldNames.get(String(was.id)) && was.name !== names[ci][ri]) data.name = names[ci][ri];   // a name the app gave follows the place
      if (Object.keys(data).length > 1) await enqueue({ t: 'loc', data }, () => {});
    } else {
      fid = 'tmp-' + uid(); made[f.kind]++;
      await enqueue({ t: 'loc', data: { tmp_id: fid, kind: f.kind, name: names[ci][ri], parent_id: u.id, extra: { ...pos, order: 'top' } } }, () => {});
    }
    if (f.kind === 'drawer') continue;
    const unit = loc(fid);
    for (const [k, want] of [['shelf', f.shelves], ['drawer', f.drawers]]) {
      for (let i = innerOf(unit, k); i < Math.min(+want || 0, 12); i++) {   // more than there were: after the last one
        const n = nextLevel(unit, k);
        await enqueue({ t: 'loc', data: { tmp_id: 'tmp-' + uid(), kind: k, name: autoName(unit, k, n), parent_id: fid, level: n } }, () => {});
        inner[k]++;
      }
    }
  }
  S.front = null;
  location.hash = '#loc/' + u.id; render();
  const list = a => a.length > 1 ? a.slice(0, -1).join(', ') + ' și ' + a.at(-1) : a[0] || '';
  const front = list([made.door && nr(made.door, 'ușă', 'uși'), made.drawer && nr(made.drawer, 'sertar', 'sertare'), made.vitrine && nr(made.vitrine, 'vitrină', 'vitrine')].filter(Boolean));
  const behind = list([inner.drawer && nr(inner.drawer, 'sertar', 'sertare'), inner.shelf && nr(inner.shelf, 'raft', 'rafturi')].filter(Boolean));
  const msg = front ? `Gata: ${front}${behind ? `, iar înăuntru ${behind}` : ''}.` : behind ? `Gata: înăuntru încă ${behind}.` : 'Gata, forma e salvată.';
  const kept = gone.filter(f => loc(f.id));
  toastAction(kept.length ? `${msg} ${list(kept.map(placeTitle))} ${kept.length === 1 ? 'a rămas' : 'au rămas'}: nu s-au putut șterge.` : msg, 'Etichete pentru ele', () => frontLabels(u.id));
}
// a code for each door, drawer and vitrine (and the drawers and shelves behind the doors), printed all at once
async function frontLabels(uid_) {
  const u = loc(uid_); if (!u) return;
  const ls = frontCols(u).flat().flatMap(f => [f, ...stackOf(f)]);
  if (!ls.length) return toast('Dulapul nu are încă uși sau sertare desenate');
  const fresh = ls.filter(l => !l.code);
  for (const l of fresh) await enqueue({ t: 'loc', data: { id: l.id, code: nextCode(l.id) } }, () => {});
  render();
  if (fresh.length) toast(`${cap(nr(fresh.length, 'cod nou', 'coduri noi'))}. Lipește fiecare etichetă pe dinăuntru.`, 4000);
  printPlaces(ls.map(l => l.id));
}

// main photo + the extra ones; tap one to see it large, the buttons under it act on the one shown
const galList = it => [...(it.photo ? [{ id: 0, file: it.photo, thumb: it.thumb }] : it._thumb ? [{ id: -1, url: it._thumb }] : []),
  ...(it.photos || []), ...(it._photos || []).map(u => ({ id: -1, url: u }))];
function gallery(it) {
  const list = galList(it);
  const cur = Math.min(S.galIdx?.[it.id] || 0, Math.max(0, list.length - 1)), sel = list[cur];
  const src = p => p.url || 'photos/' + p.file, small = p => p.url || 'photos/' + (p.thumb || p.file);
  const real = !String(it.id).startsWith('tmp-');
  return `<div class="gal">${sel ? `<img class="big-photo${it.kind === 'act' ? ' doc' : ''}" data-pv="${esc(it.id)}" src="${esc(src(sel))}" alt="Poza ${cur + 1} din ${list.length}" title="Atinge ca s-o vezi mare">` : ''}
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
  const l = loc(it.location_id), iid = esc(it.id);
  const sibs = it.set_name ? S.items.filter(x => x.set_name === it.set_name && String(x.id) !== String(it.id)) : [];
  const task = it.kind === 'lucrare';
  // search words, set and barcode: rarely typed, folded away unless filled in
  const extraOpen = !!(it.set_name || it.ean || it.min_qty);
  return `<div class="row">${backBtn(l ? '#loc/' + l.id : '#')}<div class="grow"></div>${starBtn('i', it.id)}${statusPill()}</div>
    ${gallery(it)}
    <div class="row" style="align-items:flex-end"><label class="f grow">Nume<input id="i-name" value="${esc(it.name)}" data-auto="${esc(autoNameOf(it.kind, it.extra, it.size))}"></label>${packsOf(it) ? `<label class="f" style="width:80px">Cutii<input id="i-qty" type="number" value="${it.qty ?? 0}" readonly tabindex="-1" aria-readonly="true"></label>` : `<label class="f" style="width:80px">Buc.<input id="i-qty" type="number" min="${it.min_qty ? 0 : 1}" value="${it.qty ?? 1}"></label>`}</div>
    ${task ? '' : l ? `<a class="where" href="#loc/${esc(l.id)}">${placeIcon(l)}<span class="col grow" style="gap:2px"><span class="label">Unde e</span><span class="ln">${l.kind === 'box' ? codeBadge(l) + ' ' : ''}${addrBadge(l)}<b>${esc(placeTitle(l))}</b>${posText(l) ? `<span class="muted small"> · ${esc(posText(l))}</span>` : ''}</span>${pathOf(l.parent_id) ? `<span class="muted small ln">${esc(pathOf(l.parent_id))}</span>` : ''}</span>${I.caret}</a>`
      : '<div class="muted">Fără loc încă: „Mută” îi dă unul.</div>'}
    ${!task && l && frontStep(l.id) ? frontMini(frontStep(l.id), '#route/' + iid) : ''}
    ${!task && l && rackStep(l.id) ? rackMini(rackStep(l.id), '#route/' + iid) : ''}
    ${actBar([!task && l ? actBtn(I.pin, 'Cum ajungi', `href="#route/${iid}"`) : '',
      actBtn(I.move, 'Mută', `data-act="i-move" data-id="${iid}"`),
      task ? '' : actBtn(it.out_note ? I.back_in : I.out, it.out_note ? 'L-am pus înapoi' : 'Am scos-o', `data-act="i-out" data-id="${iid}"`, it.out_note ? 'on' : ''),
      moreBtn('item', it.id)])}
    ${dropBanner(it)}${loanOf(it) ? loanBanner(it) : it.out_note ? `<div class="out">Scos · ${esc(it.out_note)}</div>` : ''}
    ${twinsBlock(it)}${stockRow(it)}${it.kind === 'medicament' ? packsCard(it) : openedRow(it)}
    ${it.trip_to ? `<div class="row"><div class="grow small">Pe lista de drum: du în <b>${esc(pathOf(it.trip_to))}</b></div><button class="chip" data-act="trip-rm" data-k="item" data-id="${iid}">Scoate</button></div>` : ''}
    ${PLACEHOLDER.test(it.name) && it.photo && !pagesHidden().has(String(it.id)) ? `<button class="btn" data-act="i-reread" data-id="${iid}">${I.ai} Citește din nou cu AI</button>` : ''}
    ${it.kind === 'act' ? actBlock(it) : ''}
    ${useBlock(it)}
    <label class="f">Descriere<input id="i-desc" value="${esc(it.description || '')}"></label>
    <label class="f">De ținut minte<span class="row" style="gap:6px"><textarea id="i-note" rows="2" class="grow" placeholder="ex. acumulatorul ține puțin, de cumpărat burghie de 6">${esc(it.note || '')}</textarea>${SR ? `<button class="back" data-act="dictate" data-for="i-note" aria-label="Spune nota">${I.mic}</button>` : ''}</span></label>
    ${detailsBox(it, 'i')}
    <details class="f" data-d="i-more" ${extraOpen ? 'open' : ''}><summary class="label" style="cursor:pointer">Cuvinte de căutare, set, cod de bare, stoc minim</summary>
      <label class="f">Cuvinte de căutare (română, germană…)<input id="i-tags" value="${esc(it.tags || '')}"></label>
      <label class="f">Set (lucruri care merg împreună)<input id="i-set" value="${esc(it.set_name || '')}" placeholder="ex. Bormașină Bosch 18V"></label>
      <label class="f">Cod de bare (EAN)<span class="row" style="gap:6px"><input id="i-ean" class="grow" inputmode="numeric" value="${esc(it.ean || '')}" placeholder="de pe cutia produsului"><button class="back" data-act="i-ean-scan" data-id="${iid}" aria-label="Scanează codul de bare">${I.cam}</button></span></label>
      <label class="f">Stoc minim${twinsOf(it).length ? ' (din toate locurile)' : ''}<span class="row" style="gap:8px"><input id="i-min" type="number" min="1" inputmode="numeric" style="width:110px" value="${esc(it.min_qty ?? '')}" placeholder="ex. 10"><span class="muted small grow">Sub el, intră singur pe lista de cumpărături${S.shopList ? ' „' + esc(S.shopList) + '”' : ''}.</span></span></label>
    </details>
    <details class="f" data-d="i-buy" ${it.price || it.bought || it.receipt || it._receipt ? 'open' : ''}><summary class="label" style="cursor:pointer">Bon, preț și garanție</summary>
      ${it.receipt ? `<a href="photos/${esc(it.receipt)}" target="_blank" class="small" style="color:var(--acc)">Vezi poza bonului</a>` : it._receipt ? '<div class="muted small">Bonul se trimite…</div>' : ''}
      <div class="row"><label class="f grow">Cumpărat pe<input id="i-bought" type="date" value="${esc(it.bought || '')}"></label><label class="f" style="width:110px">Preț (€)<input id="i-price" type="number" step="0.01" min="0" value="${it.price ?? ''}"></label></div>
      <div class="row"><label class="f grow">Magazin<input id="i-shop" value="${esc(it.shop || '')}"></label><label class="f grow">Garanție până pe<input id="i-warranty" type="date" value="${esc(it.warranty_until || '')}"></label></div>
      <button class="btn" data-act="i-receipt" data-id="${iid}">${it.receipt ? 'Altă poză la bon' : 'Fotografiază bonul (AI-ul citește data și prețul)'}</button>
    </details>
    <button class="btn pri" data-act="i-savetext" data-id="${iid}">Salvează</button>
    ${it.kind === 'act' ? docUses(it).map(u => `<div class="small">Factura pentru: <a href="${u.task != null ? '#item/' + esc(u.task) : '#loc/' + esc(u.c.id)}">${esc(u.what)}</a>${u.date ? ', ' + esc(fmtDate(u.date)) : ''} · <a href="#loc/${esc(u.c.id)}">${esc(carName(u.c))}</a></div>`).join('') : ''}
    ${task ? (() => { const d = it.extra?.doc != null && it.extra.doc !== '' && itemOf(it.extra.doc); return d
      ? `<div class="label">Factura</div><div class="list"><a class="hist" href="#item/${esc(d.id)}"><span class="col grow" style="gap:2px;min-width:0"><b>${esc(d.name)}</b><span class="muted small">${I.doc} în ${esc(pathOf(d.location_id) || 'fără loc')}</span></span></a></div>`
      : `<button class="btn" data-act="t-doc" data-id="${iid}">${it.extra?.type === 'idee' ? 'Leagă o ofertă sau o factură' : 'Adaug factura'}</button>`; })() : ''}
    ${task ? `<div class="label">La mașina</div>${loc(it.extra?.car ?? it.location_id) ? locCard(loc(it.extra?.car ?? it.location_id)) : '<div class="muted">Mașina nu mai există</div>'}
      ${it.extra?.status === 'facut' ? '' : `<div class="grid2">${it.extra?.type !== 'idee' && it.extra?.status !== 'in_lucru' ? `<button class="btn" data-act="task-doing" data-id="${iid}">Încep</button>` : ''}<button class="btn pri" data-act="task-done" data-id="${iid}">Gata, am făcut-o</button></div>`}` : ''}
    ${sibs.length ? `<div class="label">Din același set: ${esc(it.set_name)}</div><div class="cards">${sibs.map(it => itemCard(it)).join('')}</div>` : ''}`;
}
// 1.5.9: on an act's page: its PDF, and the folder the AI says it belongs in
function actBlock(it) {
  const filed = isDocPlace(loc(it.location_id)), d = hasTo(it) ? toLine(it, filed ? '' : 'sort') : null;
  const go = d && !filed ? `<button class="chip" data-act="pg-go" data-id="${esc(it.id)}">${it.extra?.digital ? 'Pune-l acolo' : 'L-am pus acolo'}</button>` : '';
  return `${dupLine(it)}${mailBlock(it)}${it.file ? `<a class="btn" href="photos/${esc(it.file)}" target="_blank" rel="noopener">${I.doc}<span>Deschide PDF-ul</span></a>` : ''}${trBlock(it)}
    ${(it.file || it.photo) && !String(it.id).startsWith('tmp-') ? `<button class="btn" data-act="pr-act" data-id="${esc(it.id)}">${I.print}<span>Tipărește</span></button>` : ''}
    ${d ? `<div class="pg-mis"><div class="small">${d.html}</div><div class="row pg-acts">${go}${d.btns}</div></div>` : ''}`;
}
// „⋯ Mai mult” on the page of a thing
function itemMenu(it) {
  const iid = esc(it.id), f = fateOf(it), tracked = !NOT_TRACKED.has(it.kind) && realItem(it);
  return [it.trip_to ? mRow(I.truck, 'Scoate de pe lista de drum', `data-act="trip-rm" data-k="item" data-id="${iid}"`) : mRow(I.truck, 'Pe lista de drum', `data-act="i-trip" data-id="${iid}"`),
    tracked ? mRow(I.recycle, f && f !== 'pastrez' ? `${FATE[f]}: schimbă` : 'Nu-l mai folosesc: îl vând, îl dau, îl arunc', `data-act="i-fate" data-id="${iid}"`) : '',
    tracked ? mRow(I.clock, 'Când l-ai folosit ultima dată?', `data-act="i-when" data-id="${iid}"`) : '',
    tracked || STOCK_KINDS.has(it.kind) && realItem(it) ? mRow(I.copy, 'Am și în alt loc', `data-act="i-twin" data-id="${iid}"`) : '',
    tracked && !loanOf(it) ? mRow(I.swap, 'Îl împrumut cuiva', `data-act="i-lend" data-id="${iid}"`) : '',
    tracked && !loanOf(it) ? mRow(I.swap, 'E împrumutat de la cineva', `data-act="i-borrowed" data-id="${iid}"`) : '',
    it.kind === 'medicament' && realItem(it) ? mRow(I.layers, 'Unește cu alt medicament', `data-act="i-join" data-id="${iid}"`) : '',
    it.kind === 'act' && galList(it).length > 1 ? mRow(I.layers, 'Desparte în două acte', `data-act="pg-split" data-id="${iid}"`) : '',
    it.photo && !it.extra?.no_ai && !PLACEHOLDER.test(it.name) && !String(it.id).startsWith('tmp-') && !pagesHidden().has(String(it.id)) ? mRow(I.ai, galList(it).length > 1 ? 'AI-ul citește iar pozele' : 'AI-ul citește iar poza', `data-act="i-reread" data-id="${iid}"`) : '',
    mRow(I.trash, 'Șterge', `data-act="i-del" data-id="${iid}"`, 'danger')].join('');
}

// ---------------- 1.3: what is not used any more, what to sell or give away, what to move ----------------
// The app counts a thing as used when it is taken out or put back, when its way is opened („Cum ajungi”)
// or when „L-am folosit” is pressed. At the start it knows nothing: the person says it, on the thing's page.
const DAY = 86400;
const FATE = { vand: 'De vândut', dau: 'De dat', arunc: 'De aruncat sau reciclat', pastrez: 'Îl păstrez' };
// „de vândut” and „de aruncat” chosen as a condition before 1.3 count too
const fateOf = it => it.fate || (it.cond === 'de vândut' ? 'vand' : it.cond === 'de aruncat' ? 'arunc' : '');
const nowS = () => Date.now() / 1000;
function agoText(ts) {
  if (!ts) return '';
  const d = Math.floor((nowS() - ts) / DAY);
  if (d < 1) return 'azi'; if (d < 2) return 'ieri'; if (d < 31) return `acum ${nr(d, 'zi', 'zile')}`;
  const m = Math.round(d / 30.4); if (m < 12) return `acum ${nr(m, 'lună', 'luni')}`;
  const y = Math.floor(m / 12); return `acum ${nr(y, 'an', 'ani')}${m % 12 >= 6 ? ' și jumătate' : ''}`;
}
// which location is the house, the cellar, the hall and the garage: by their letter, or by their name
function siteRole(st) {
  if (!st) return '';
  const n = norm(st.name), c = (st.code || '').toUpperCase();
  return c === 'C' || /^(casa|acasa|home)/.test(n) ? 'casa' : c === 'K' || /keller|beci|pivnita/.test(n) ? 'keller'
    : c === 'H' || /hala|halle/.test(n) ? 'hala' : /garaj|garage/.test(n) ? 'garaj' : '';
}
const siteBy = role => sites().find(st => siteRole(st) === role);
const upOf = id => { const o = [], seen = new Set(); let l = loc(id); while (l && !seen.has(String(l.id))) { seen.add(String(l.id)); o.push(l); l = loc(l.parent_id); } return o; };
const inCar = id => upOf(id).some(l => l.kind === 'car');
const NOT_TRACKED = new Set(['act', 'lucrare', 'roti', 'material', 'feronerie', 'aliment']);   // papers, jobs for a car and wheel sets have their own pages; 1.5.8: a stock is not „used”
const STOCK_KINDS = new Set(['material', 'feronerie', 'aliment']), NO_EXPIRY = new Set(['material', 'feronerie', 'scula']);
const realItem = it => !String(it.id).startsWith('tmp-');
function unusedList(months) {
  const now = nowS(), lim = now - months * 30.4 * DAY;
  return S.items.filter(it => {
    if (!realItem(it) || NOT_TRACKED.has(it.kind) || it.out_note || inCar(it.location_id)) return false;
    const f = fateOf(it);
    if (f && f !== 'pastrez') return false;
    if (f === 'pastrez' && (it.fate_at || 0) > now - 365 * DAY) return false;   // "keep it": not asked again for a year
    const last = it.used || it.created || now;
    return last < (it.season ? Math.min(lim, now - 18 * 30.4 * DAY) : lim);    // seasonal things: a season may pass unused
  }).sort((a, b) => (a.used || a.created) - (b.used || b.created));
}
// what is worth moving between the house, the cellar and the hall, from how often things are used and from the seasons
function moveIdeas() {
  const now = nowS(), home = siteBy('casa'), cellar = siteBy('keller'), hall = siteBy('hala');
  if (!home) return [];
  const off = JSON.parse(localStorage.getItem('moveOff') || '{}');
  const free = (k, id) => !(off[k + ':' + id] > now - 90 * DAY);    // "Nu acum": not again for 90 days
  const out = [], taken = new Set();
  const add = (k, x, to, why) => { if (!to || taken.has(k + ':' + x.id) || !free(k, x.id) || x.trip_to) return; taken.add(k + ':' + x.id); out.push({ k, id: x.id, to: to.id, why }); };
  const at = id => siteOf(id);
  const boxes = S.locations.filter(l => l.kind === 'box' && !inCar(l.id));
  const itemsIn = b => { const ids = new Set([String(b.id), ...descOf(b.id).map(x => String(x.id))]); return S.items.filter(i => ids.has(String(i.location_id))); };
  // used often, but far away
  for (const b of boxes) {
    const st = at(b.id); if (!st || siteRole(st) === 'casa') continue;
    const n = itemsIn(b).reduce((s, i) => s + (i.uses || 0), 0);
    if (n >= 3) { add('loc', b, home, `Ai scos lucruri din ea de ${nr(n, 'dată', 'ori')} în ultimele 6 luni`); itemsIn(b).forEach(i => taken.add('item:' + i.id)); }
  }
  for (const it of S.items) {
    if (!realItem(it) || NOT_TRACKED.has(it.kind) || inCar(it.location_id) || (it.uses || 0) < 2) continue;
    const st = at(it.location_id); if (!st || siteRole(st) === 'casa') continue;
    add('item', it, home, `L-ai folosit de ${nr(it.uses, 'dată', 'ori')} în ultimele 6 luni`);
  }
  // the seasons: on → home, over → back
  const se = S.seasons || {};
  for (const [k, v] of Object.entries(se.now || {})) for (const b of boxes.filter(b => b.season === k)) if (siteRole(at(b.id)) !== 'casa') add('loc', b, home, `Vine sezonul: ${v.label}`);
  for (const [k, v] of Object.entries(se.ended || {})) for (const b of boxes.filter(b => b.season === k)) if (siteRole(at(b.id)) === 'casa') add('loc', b, hall || cellar, `S-a terminat sezonul: ${v.label}`);
  // at home, but not used for more than a year
  for (const it of S.items) {
    if (!realItem(it) || NOT_TRACKED.has(it.kind) || !it.used || it.used > now - 365 * DAY || fateOf(it) && fateOf(it) !== 'pastrez') continue;
    if (siteRole(at(it.location_id)) !== 'casa' || inCar(it.location_id)) continue;
    add('item', it, cellar || hall, `Folosit ultima dată ${agoText(it.used)}`);
  }
  return out;
}
const ideaOf = m => m.k === 'item' ? itemOf(m.id) : loc(m.id);
function ideaRow(m) {
  const x = ideaOf(m); if (!x) return '';
  const from = m.k === 'item' ? pathOf(x.location_id) : pathOf(x.parent_id), name = m.k === 'item' ? x.name : placeTitle(x);
  return `<div class="card idea" style="cursor:default;align-items:flex-start"><div class="col grow" style="gap:4px;min-width:0">
      <a href="#${m.k === 'item' ? 'item' : 'loc'}/${esc(x.id)}" style="color:inherit"><b>${m.k === 'loc' ? codeBadge(x) + ' ' : ''}${esc(name)}</b></a>
      <div class="small">${esc(from || 'fără loc')} → <b>${esc(pathOf(m.to))}</b></div>
      <div class="muted small">${m.src === 'ai' ? '<span class="pill">AI</span> ' : ''}${esc(m.why || '')}</div>
      <div class="row" style="gap:6px;flex-wrap:wrap"><button class="chip on" data-act="mv-trip" data-k="${m.k}" data-id="${esc(x.id)}" data-to="${esc(m.to)}">Pe lista de drum</button>
        <button class="chip" data-act="mv-off" data-k="${m.k}" data-id="${esc(x.id)}">Nu acum</button></div></div></div>`;
}
function vMoves() {
  const rules = moveIdeas(), seen = new Set(rules.map(m => m.k + ':' + m.id));
  const off = JSON.parse(localStorage.getItem('moveOff') || '{}');
  const ai = (S.reorg?.moves || []).filter(m => !seen.has(m.k + ':' + m.id) && !(off[m.k + ':' + m.id] > nowS() - 90 * DAY) && !ideaOf(m)?.trip_to).map(m => ({ ...m, src: 'ai' }));
  const r = S.reorg || {};
  return `<div class="row">${backBtn('#')}<h2 class="grow">Ce merită mutat</h2>${statusPill()}</div>
    <div class="muted small">Ce folosești des și stă departe vine acasă. Ce stă degeaba acasă de peste un an merge în Keller sau la hală. Cutiile de sezon vin când începe sezonul și pleacă după. Nimic nu se mută singur: pui pe lista de drum și muți când ajungi acolo.</div>
    ${rules.length || ai.length ? `<div class="cards">${[...rules, ...ai].map(ideaRow).join('')}</div>` : '<div class="muted">Acum nu e nimic de mutat. Propunerile apar pe măsură ce aplicația vede ce folosești.</div>'}
    ${r.loading ? spinner('AI-ul se uită la tot inventarul…') : `<button class="btn" data-act="mv-ai">${r.moves ? 'Întreabă AI-ul din nou' : 'Cere și AI-ului propuneri'}</button>`}
    ${r.error ? `<div class="muted small">${esc(r.error)}</div>` : ''}
    ${r.moves && !r.moves.length && !r.loading ? '<div class="muted small">AI-ul n-a găsit nimic de mutat.</div>' : ''}
    ${(r.tips || []).length ? `<div class="list">${r.tips.map(t => `<div class="small">${esc(t)}</div>`).join('')}</div>` : ''}`;
}
function vOrder() {
  const months = +(localStorage.getItem('unusedMonths') || 12);
  const by = f => S.items.filter(it => realItem(it) && fateOf(it) === f);
  const sell = by('vand'), give = by('dau'), toss = by('arunc'), un = unusedList(months);
  const line = (it, more) => `<div class="hist"><a class="col grow" style="gap:2px;min-width:0;color:inherit;text-decoration:none" href="#item/${esc(it.id)}"><b>${esc(it.name)}${it.qty > 1 ? ` <span class="muted">×${it.qty}</span>` : ''}</b>
      <span class="muted small">${esc(pathOf(it.location_id) || 'fără loc')}${more ? ' · ' + more : ''}</span></a>`;
  const sellRow = it => line(it, it.ad?.listed ? `anunț online din ${esc(new Date(it.ad.listed * 1000).toLocaleDateString('ro-RO'))}` : it.ad?.title ? 'anunț scris' : 'fără anunț')
    + `<a class="chip on" href="#anunt/${esc(it.id)}">Anunț</a></div>`;
  const goneRow = it => line(it, '') + `<button class="chip" data-act="o-gone" data-id="${esc(it.id)}">Nu-l mai am</button></div>`;
  const unRow = it => line(it, it.used ? 'folosit ultima dată ' + esc(agoText(it.used)) : 'nefolosit de când e în inventar, ' + esc(agoText(it.created)))
    + `<button class="chip" data-act="o-what" data-id="${esc(it.id)}">Ce fac?</button></div>`;
  const span = [[6, '6 luni'], [12, '1 an'], [24, '2 ani']];
  return `<div class="row">${backBtn('#')}<h2 class="grow">Ce nu mai folosești</h2>${statusPill()}</div>
    <div class="muted small">Aplicația ține minte când folosești un lucru: când îl scoți sau îl pui înapoi, când deschizi „Cum ajungi” la el sau apeși „L-am folosit”. La început nu știe nimic, așa că la lucrurile vechi îi spui tu, din pagina lor.</div>
    ${sell.length ? `<h2>De vândut</h2><div class="list">${sell.map(sellRow).join('')}</div>` : ''}
    ${give.length ? `<h2>De dat</h2><div class="list">${give.map(goneRow).join('')}</div>` : ''}
    ${toss.length ? `<h2>De aruncat sau reciclat</h2><div class="list">${toss.map(goneRow).join('')}</div>` : ''}
    <h2>Nefolosite de ${span.find(s => s[0] === months)?.[1] || months + ' luni'}</h2>
    <div class="seg" role="radiogroup" aria-label="De cât timp">${span.map(([m, t]) => `<button class="${m === months ? 'on' : ''}" data-act="o-span" data-id="${m}" role="radio" aria-checked="${m === months}">${t}</button>`).join('')}</div>
    ${un.length ? `<div class="list">${un.slice(0, 80).map(unRow).join('')}</div>${un.length > 80 ? `<div class="muted small">și încă ${un.length - 80}</div>` : ''}`
      : '<div class="muted">Nimic. Lucrurile apar aici când n-au mai fost folosite atâta timp.</div>'}
    <a class="btn" href="#mutari">Ce merită mutat între casă, Keller și hală</a>`;
}
// on the thing's page: when it was last used, and what happens to it
function useBlock(it) {
  if (NOT_TRACKED.has(it.kind) || !realItem(it)) return '';
  const f = fateOf(it), iid = esc(it.id);
  return `<div class="use-box"><div class="row"><div class="grow small">Folosit ultima dată: <b>${it.used ? esc(agoText(it.used)) : 'nu știu'}</b>${it.uses ? ` <span class="muted">· de ${nr(it.uses, 'dată', 'ori')} în ultimele 6 luni</span>` : ''}</div>
      <button class="chip" data-act="i-when" data-id="${iid}">Când?</button><button class="chip on" data-act="i-used" data-id="${iid}">L-am folosit</button></div>
    ${f && f !== 'pastrez' ? `<div class="row fate"><div class="grow"><b>${esc(FATE[f])}</b>${f === 'vand' ? ` · <a href="#anunt/${iid}">${it.ad?.title ? 'Anunțul pentru Kleinanzeigen' : 'Fă anunțul pentru Kleinanzeigen'}</a>` : ''}</div>
      <button class="chip" data-act="i-fate" data-id="${iid}">Schimbă</button></div>`
      : `<div class="row"><div class="grow small">Nu-l mai folosești?</div>${[['vand', 'Vând'], ['dau', 'Dau'], ['arunc', 'Arunc']].map(([v, t]) => `<button class="chip" data-act="i-fate-set" data-f="${v}" data-id="${iid}">${t}</button>`).join('')}</div>`}</div>`;
}
const WHEN = [['0', 'Azi'], ['15', 'Luna asta'], ['180', 'Anul ăsta'], ['550', 'Acum 1–2 ani'], ['1100', 'De peste 2 ani'], ['x', 'Nu știu']];
async function askWhen(it) {
  const c = await choose(`Când ai folosit ultima dată „${it.name}”?`, WHEN); if (c == null) return;
  await enqueue({ t: 'patch', id: it.id, data: { used: c === 'x' ? null : Math.round(nowS() - +c * DAY) } });
}
async function askFate(it) {
  const f = fateOf(it);
  const c = await choose(`Ce faci cu „${it.name}”?`, [['vand', 'Îl vând: fac anunț pe Kleinanzeigen'], ['dau', 'Îl dau cuiva'], ['arunc', 'Îl arunc sau îl reciclez'],
    ['pastrez', 'Îl păstrez (nu mai întreb un an)'], ...(f && f !== 'pastrez' ? [['', 'Îl folosesc în continuare']] : []), ['used', 'L-am folosit de curând']]);
  if (c == null) return;
  if (c === 'used') return enqueue({ t: 'patch', id: it.id, data: { used: Math.round(nowS()) } });
  await setFate(it, c);
}
async function setFate(it, c) {
  // a condition "de vândut" / "de aruncat" from before is replaced by the decision
  const data = { fate: c, ...(['de vândut', 'de aruncat'].includes(it.cond) ? { cond: '' } : {}) };
  await enqueue({ t: 'patch', id: it.id, data });
  if (c === 'vand') location.hash = '#anunt/' + it.id;
  else toast(c === 'pastrez' ? 'Bine, nu mai întreb un an' : c ? `${FATE[c]}: e în „Ce nu mai folosești”` : 'Bine');
}
// opening the way to a thing counts as using it (once a day)
function markUsed(id) {
  const it = itemOf(id); if (!it || !realItem(it) || NOT_TRACKED.has(it.kind) || (it.used && it.used > nowS() - DAY)) return;
  enqueue({ t: 'patch', id: it.id, data: { used: Math.round(nowS()) } }, () => {});
}

// ---- the ad for Kleinanzeigen ----
const ZUSTAND = ['Neu', 'Sehr Gut', 'Gut', 'In Ordnung', 'Defekt'], PTYPES = [['VB', 'VB (de negociat)'], ['Festpreis', 'Preț fix'], ['Zu verschenken', 'Gratis (Zu verschenken)']];
const adPhotos = it => [...(it.photo ? [it.photo] : []), ...(it.photos || []).map(p => p.file)].map(f => 'photos/' + f);
const kaSearch = q => 'https://www.kleinanzeigen.de/s-' + encodeURIComponent(norm(q).replace(/[^a-z0-9ß]+/g, '-').replace(/^-|-$/g, '')) + '/k0';
function vAd(id) {
  const it = itemOf(id); if (!it) return `<div class="row">${backBtn('#ordine')}<h2>Obiectul nu mai e în inventar</h2></div>`;
  const a = it.ad || {}, busy = S.adBusy === String(it.id), ph = adPhotos(it);
  return `<div class="row">${backBtn('#item/' + it.id)}<h2 class="grow">Anunț: ${esc(it.name)}</h2>${statusPill()}</div>
    ${ph.length ? `<div class="gal-row">${ph.map(u => `<img class="ad-ph" src="${esc(u)}" alt="">`).join('')}</div>` : '<div class="muted small">Nu are poze. Un anunț cu poze se vinde mult mai repede: adaugă din pagina lucrului.</div>'}
    ${busy ? spinner('AI-ul se uită la poze și scrie anunțul în germană…') : ''}
    ${!a.title ? (busy ? '' : `<div class="muted small">AI-ul se uită la poze și la ce știe aplicația despre el și scrie titlul și textul în germană, cu starea și un preț de pornire. Le poți schimba înainte să le copiezi.</div>
      <button class="btn pri" data-act="ad-gen" data-id="${esc(it.id)}">Scrie anunțul cu AI</button>`) : `
    <label class="f"><span>Titlu: <span id="ad-n">${a.title.length}</span> din cel mult 65 de caractere</span><input id="ad-title" maxlength="65" value="${esc(a.title)}"></label>
    <label class="f">Text<textarea id="ad-text" rows="12" maxlength="4000">${esc(a.text || '')}</textarea></label>
    <div class="row"><label class="f grow">Preț (€)<input id="ad-price" type="number" min="0" step="1" inputmode="numeric" value="${a.price ?? ''}"></label>
      <label class="f grow">Preț<select id="ad-ptype">${PTYPES.map(([v, t]) => `<option value="${v}" ${a.ptype === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <label class="f">Zustand (starea)<select id="ad-zustand"><option value="">—</option>${ZUSTAND.map(z => `<option ${a.zustand === z ? 'selected' : ''}>${z}</option>`).join('')}</select></label>
    ${a.category ? `<div class="small">Categoria pe Kleinanzeigen: <b>${esc(a.category)}</b></div>` : ''}
    ${a.note ? `<div class="hint">${esc(a.note)}</div>` : ''}
    <div class="grid2"><button class="btn" data-act="ad-copy" data-k="title" data-id="${esc(it.id)}">Copiază titlul</button><button class="btn" data-act="ad-copy" data-k="text" data-id="${esc(it.id)}">Copiază textul</button>
      ${ph.length ? `<button class="btn" data-act="ad-photos" data-id="${esc(it.id)}">${navigator.canShare ? 'Trimite pozele' : 'Salvează pozele'}</button>` : ''}
      ${a.search ? `<a class="btn" href="${esc(kaSearch(a.search))}" target="_blank" rel="noopener">Prețuri la anunțuri asemănătoare</a>` : ''}
      <a class="btn pri" href="https://www.kleinanzeigen.de/p-anzeige-aufgeben.html" target="_blank" rel="noopener" data-act="ad-open" data-id="${esc(it.id)}">Deschide Kleinanzeigen</a>
      <button class="btn" data-act="ad-gen" data-id="${esc(it.id)}" ${busy ? 'disabled' : ''}>Scrie-l din nou</button></div>
    <div class="muted small">Pe Kleinanzeigen alegi categoria, lipești titlul și textul, pui prețul și pozele. Pozele salvate pentru anunț le poți șterge după ce l-ai pus.</div>
    <div class="label">După ce l-ai pus</div>
    <div class="grid2"><button class="btn" data-act="ad-listed" data-id="${esc(it.id)}">${a.listed ? 'Online din ' + esc(new Date(a.listed * 1000).toLocaleDateString('ro-RO')) : 'L-am pus pe Kleinanzeigen'}</button>
      <button class="btn pri" data-act="ad-sold" data-id="${esc(it.id)}">Vândut</button></div>`}`;
}
// what is typed on the ad's page, kept with the thing (it is also seen on the PC)
async function saveAd(id, more = {}) {
  const it = itemOf(id); if (!it?.ad || !$('#ad-title')) return;
  const p = $('#ad-price').value.trim();
  const ad = { ...it.ad, title: $('#ad-title').value.trim(), text: $('#ad-text').value, price: p === '' ? null : Math.round(+p), ptype: $('#ad-ptype').value, zustand: $('#ad-zustand').value, ...more };
  if (JSON.stringify(ad) !== JSON.stringify(it.ad)) await enqueue({ t: 'patch', id: it.id, data: { ad } }, () => {});
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; }
  catch {   // not on https: the old way
    const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0'; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { } ta.remove(); return ok;
  }
}
async function sharePhotos(it) {
  const files = await Promise.all(adPhotos(it).map(async (u, i) => new File([await (await fetch(u)).blob()], `${norm(it.name).replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'poza'}-${i + 1}.jpg`, { type: 'image/jpeg' })));
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: it.ad?.title || it.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of files) { const u = URL.createObjectURL(f), a = document.createElement('a'); a.href = u; a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 10000); }
  toast(`Am salvat ${nr(files.length, 'poză', 'poze')} în Descărcări`);
}

// ---------------- cars: TÜV, oil, km, tires ----------------
function oilNext(x) {
  if (!x.oil_date && x.oil_km == null) return '';
  const km = x.oil_km != null ? fmtKm(+x.oil_km + (+x.oil_every_km || 15000)) : '';
  const d = x.oil_date ? fmtDate(addMonths(x.oil_date, +x.oil_every_months || 12)) : '';
  return [km && 'la ' + km, d && (km ? 'sau ' : '') + 'până pe ' + d].filter(Boolean).join(' ');
}
const tireSets = c => S.items.filter(i => i.kind === 'roti' && String(i.extra?.car) === String(c.id));
// how old the car is and how long it has been yours
function carAge(c) {
  const x = c.extra || {}, now = new Date(), out = [];
  if (x.year) { const a = now.getFullYear() - +x.year; out.push(['Vechime', a > 0 ? `${nr(a, 'an', 'ani')} <span class="muted">(din ${esc(x.year)})</span>` : `nouă <span class="muted">(${esc(x.year)})</span>`]); }
  if (x.bought) {
    const [y, m] = String(x.bought).split('-').map(Number);
    const mo = (now.getFullYear() - y) * 12 + now.getMonth() + 1 - (m || 1), yr = Math.floor(mo / 12);
    const t = m ? [yr && nr(yr, 'an', 'ani'), mo % 12 && nr(mo % 12, 'lună', 'luni')].filter(Boolean).join(' și ') || 'mai puțin de o lună'
      : now.getFullYear() > y ? 'cam ' + nr(now.getFullYear() - y, 'an', 'ani') : 'mai puțin de un an';
    out.push(['O ai de', `${t} <span class="muted">(din ${m ? fmtMonth(x.bought) : y})</span>`]);
  }
  return out;
}
// where it came from: previous owners, from whom, the price and the km then, and the km driven since
function carBuy(c) {
  const x = c.extra || {}, out = [];
  if (x.owners != null && x.owners !== '') out.push(['Proprietari', +x.owners === 0 ? 'ești primul proprietar' : `${nr(+x.owners, 'proprietar', 'proprietari')} înainte de tine`]);
  if (x.bought_from) out.push(['De unde', esc(x.bought_from)]);
  const then = [x.price != null && x.price !== '' && money(x.price), x.bought_km && 'la ' + fmtKm(x.bought_km)].filter(Boolean).join(' · ');
  if (then) out.push(['La cumpărare', then]);
  if (x.bought_km && x.km && +x.km > +x.bought_km) out.push(['Ai condus-o', fmtKm(+x.km - +x.bought_km)]);
  return out;
}
// the papers of a car: linked to it, or the invoice of something done to it; newest first
const docIdsOf = c => [...(c.extra?.log || []).map(e => e.doc), ...carTasks(c).map(t => t.extra?.doc)].filter(v => v != null && v !== '').map(String);
function carDocs(c) {
  const ids = new Set(docIdsOf(c));
  return S.items.filter(i => i.kind === 'act' && (String(i.extra?.car ?? '') === String(c.id) || ids.has(String(i.id)) || (i.client_id && ids.has('tmp-' + i.client_id))))
    .sort((a, b) => String(b.extra?.date || '').localeCompare(String(a.extra?.date || '')) || b.created - a.created);
}
// a paper in a list: what, when, how much, and in which folder it is
const docRow = it => `<a class="hist" href="#item/${esc(it.id)}"><span class="muted small" style="min-width:76px">${esc(it.extra?.date ? fmtDate(it.extra.date) : '')}</span>
  <span class="col grow" style="gap:2px;min-width:0"><b>${esc(it.name)}</b><span class="muted small">${I.doc} în ${esc(pathOf(it.location_id) || 'fără loc')}</span></span>
  <span class="muted small">${it.extra?.amount != null && it.extra.amount !== '' ? esc(money(it.extra.amount)) : ''}</span></a>`;
// what a paper is the invoice of: entries of a car's log and finished jobs
function docUses(it) {
  const same = v => v != null && (String(v) === String(it.id) || (it.client_id && String(v) === 'tmp-' + it.client_id));
  const out = [];
  cars().forEach(c => (c.extra?.log || []).forEach(e => { if (same(e.doc)) out.push({ c, what: e.what, date: e.date }); }));
  S.items.filter(t => t.kind === 'lucrare' && same(t.extra?.doc)).forEach(t => { const c = loc(t.extra?.car ?? t.location_id); if (c) out.push({ c, what: t.name, date: t.extra?.done || '', task: t.id }); });
  return out;
}
function carLines(c, links) {
  const x = c.extra || {}; const sets = tireSets(c);
  const on = sets.filter(s => String(s.location_id) === String(c.id)), off = sets.filter(s => String(s.location_id) !== String(c.id));
  const tire = s => links ? `<a href="#item/${esc(s.id)}" style="color:inherit">${esc(s.name)}</a>` : esc(s.name);  // no links inside a card link
  return [
    ...carAge(c), ...(links ? carBuy(c) : []),
    ['TÜV', x.tuv ? 'până la sfârșitul lui ' + fmtMonth(x.tuv) : '<span class="muted">necompletat</span>'],
    ['Ulei', oilNext(x) ? 'următorul ' + oilNext(x) : '<span class="muted">necompletat</span>'],
    ['Km', x.km ? fmtKm(x.km) + (x.km_date ? ` <span class="muted">(${fmtDate(x.km_date)})</span>` : '') : '<span class="muted">necompletat</span>'],
    ...(x.deadlines || []).map(d => [esc(d.name), 'până pe ' + fmtDate(d.due)]),
    ...(links ? [] : [['Roți', sets.length ? [on.length ? 'pe mașină: ' + on.map(tire).join(', ') : '', ...off.map(s => tire(s) + ` <span class="muted">în ${esc(pathOf(s.location_id) || 'fără loc')}</span>`)].filter(Boolean).join('<br>') : '<span class="muted">niciun set adăugat</span>']]),
  ].map(([k, v]) => `<span class="muted small">${k}</span><span class="small">${v}</span>`).join('');
}
function vCars() {
  const cs = cars();
  return `<div class="row">${backBtn()}<h2 class="grow">Mașini și roți</h2>${statusPill()}</div>
    ${cs.map(c => `<a class="card" href="#loc/${esc(c.id)}" style="text-decoration:none;align-items:flex-start">${placeIcon(c)}
      <div class="col grow" style="gap:4px"><b>${esc(carName(c))}</b><div class="kv">${carLines(c)}</div></div></a>`).join('') || '<div class="muted">Nicio mașină încă. Adaugi mașina, apoi termenele (TÜV, ulei) și seturile de roți.</div>'}
    <a class="btn pri" href="#car-edit/new">+ Mașină</a>`;
}
// periodic work besides the engine oil, with usual intervals (each car's service book has the real ones)
const SERVICE_PRESETS = [['Ulei cutie de viteze', 60000, 48], ['Filtru de aer', 30000, 24], ['Filtru habitaclu (polen)', 15000, 12],
  ['Filtru de combustibil', 60000, 48], ['Lichid de frână', '', 24], ['Bujii', 60000, 48], ['Distribuție (curea sau lanț)', 120000, 72],
  ['Lichid de răcire (antigel)', '', 60], ['Climă (verificare, igienizare)', '', 24], ['Frâne (plăcuțe, discuri)', 30000, 24], ['Ștergătoare', '', 12]];
function svcNext(sv) {
  const km = sv.last_km && sv.every_km ? fmtKm(+sv.last_km + +sv.every_km) : '';
  const d = sv.last_date && sv.every_months ? fmtDate(addMonths(sv.last_date, +sv.every_months)) : '';
  return [km && 'la ' + km, d && (km ? 'sau ' : '') + 'până pe ' + d].filter(Boolean).join(' ');
}
const kmOf = v => { const n = Math.round(+String(v).replace(/[.\s]/g, '').replace(',', '.')); return n > 0 ? n : null; };
// what to watch on a set of wheels: worn, old, not a winter tire by German rules, bolts missing
function tireWarn(t) {
  const x = t.extra || {}, out = [], cold = x.season === 'iarna' || x.season === 'all', tr = +x.tread;
  if (tr) { if (tr < 1.6) out.push(`profil ${String(tr).replace('.', ',')} mm, sub minimul legal de 1,6 mm`); else if (tr < (cold ? 4 : 3)) out.push(`profil ${String(tr).replace('.', ',')} mm; recomandat cel puțin ${cold ? 4 : 3} mm`); }
  const dot = String(x.dot || '').replace(/\D/g, ''); if (dot.length === 4) { const age = new Date().getFullYear() - 2000 - +dot.slice(2); if (age >= 6) out.push(`au ${age} ani (DOT ${dot}): verifică-le la vulcanizare`); }
  if (cold && !x.alpine) out.push('au fulgul de zăpadă (3PMSF)? În Germania, din octombrie 2024 contează ca anvelope de iarnă doar cele cu fulg');
  if (x.bolts === 'de_cumparat') out.push('trebuie cumpărate șuruburi sau piulițe potrivite');
  return out;
}
const carTasks = c => S.items.filter(i => i.kind === 'lucrare' && String(i.extra?.car ?? i.location_id) === String(c.id));
const PRIO = { urgent: 0, curand: 1, candva: 2 };
function taskCard(it) {
  const x = it.extra || {}, t = thumbSrc(it), kl = kindLine(it), d = it.description || '';
  return `<div class="card task ${x.prio === 'urgent' && x.type !== 'idee' && x.status !== 'facut' ? 'urgent' : ''}">
    <a class="row grow" href="#item/${esc(it.id)}" style="text-decoration:none;color:inherit;min-width:0">
      ${t ? `<img class="thumb" src="${esc(t)}" alt="" loading="lazy">` : `<div class="thumb">${x.type === 'idee' ? I.bulb : I.tool}</div>`}
      <div class="col grow" style="gap:3px;min-width:0"><b>${esc(it.name)}</b>${kl ? `<span class="small" style="color:var(--acc2)">${esc(kl)}</span>` : ''}${d ? `<span class="muted small">${esc(d.length > 90 ? d.slice(0, 88) + '…' : d)}</span>` : ''}${nPhotos(it) > 1 ? `<span class="muted small">${nPhotos(it)} poze</span>` : ''}</div></a>
    ${x.status === 'facut' ? '' : `<div class="col" style="gap:6px">${x.type !== 'idee' && x.status !== 'in_lucru' ? `<button class="chip" data-act="task-doing" data-id="${esc(it.id)}">Încep</button>` : ''}<button class="chip" data-act="task-done" data-id="${esc(it.id)}">Gata</button></div>`}</div>`;
}
// the car's service book: what was noted as done, and the jobs finished
function carHistory(c) {
  const log = (c.extra?.log || []).map((e, i) => ({ ...e, i }));
  const done = carTasks(c).filter(t => t.extra?.status === 'facut').map(t => ({ date: t.extra.done || '', what: t.name, km: t.extra.km, cost: t.extra.cost, task: t.id, doc: t.extra.doc }));
  return [...log, ...done].sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
// one line of the service book: tap it for its invoice, cost or to delete it; a finished job opens its page
function histRow(c, e) {
  const d = e.doc != null && e.doc !== '' ? itemOf(e.doc) : null;
  const meta = [e.km && fmtKm(e.km), e.cost != null && e.cost !== '' && money(e.cost)].filter(Boolean).join(' · ');
  const main = e.task != null ? `<a href="#item/${esc(e.task)}">${esc(e.what)}</a>` : `<button class="linkish" data-act="h-entry" data-id="${esc(c.id)}" data-i="${e.i}">${esc(e.what)}</button>`;
  return `<div class="hist"><span class="muted small" style="min-width:76px">${esc(fmtDate(e.date))}</span>
    <span class="col grow" style="gap:2px;min-width:0">${main}${d ? `<a class="small doclink" href="#item/${esc(d.id)}">${I.doc} ${esc(d.name)} <span class="muted">· în ${esc(pathOf(d.location_id) || 'fără loc')}</span></a>` : ''}</span>
    <span class="muted small">${esc(meta)}</span></div>`;
}
// 1.5: the car's own papers, each a photo or more of the paper itself, kept only in Home Assistant (no AI reads them)
const PAPERS = [['talon', 'Talon', 'față și verso'], ['carte', 'Cartea mașinii', 'partea a II-a'], ['asigurare', 'Asigurare', 'poliță, carte verde']];
const PAPER = {
  talon: { name: 'Talon', shots: ['Talonul: fotografiază fața', 'Acum verso: întoarce talonul'], where: 'Unde ții talonul?',
    hint: 'Talonul (partea I, Fahrzeugschein) trebuie să fie la tine când conduci.' },
  carte: { name: 'Cartea mașinii', shots: ['Cartea mașinii: fotografiază prima pagină'], where: 'Unde ții cartea mașinii?',
    hint: 'Cartea (partea a II-a, Fahrzeugbrief) nu se ține în mașină: dacă mașina e furată, cu ea poate fi vândută.' },
  asigurare: { name: 'Asigurare', shots: ['Asigurarea: fotografiază polița sau cartea verde'], where: 'Unde ții actele de asigurare?', hint: '' },
};
const paperOf = (c, t) => carDocs(c).find(d => d.extra?.doctype === t);
function paperSlots(c) {
  return `<div class="papers">${PAPERS.map(([t, label, hint]) => {
    const d = paperOf(c, t);
    if (!d) return `<button class="paper add" data-act="car-paper" data-id="${esc(c.id)}" data-k="${t}"><span class="pi">${I.plus}</span><b>${label}</b><span class="muted small">${hint}</span></button>`;
    const th = thumbSrc(d), n = nPhotos(d), x = d.extra || {}, late = false;   // 1.7.5: a paper is never „expired” (kept as proof)
    const ln = loanOf(d), sub = ln ? 'la ' + ln.to + (ln.due ? ' până pe ' + fmtDate(ln.due) : '')
      : t === 'asigurare' && (x.from || d.expires) ? [x.from, d.expires && 'valabilă până pe ' + fmtDate(d.expires)].filter(Boolean).join(' · ')
      : (n === 1 ? 'o poză' : n + ' poze') + (d.location_id ? '' : d.description?.startsWith('Îl ții la tine') ? ' · în portofel' : ' · fără loc încă');
    return `<a class="paper" href="#item/${esc(d.id)}">${th ? `<img src="${esc(th)}" alt="">` : `<span class="pi">${I.doc}</span>`}<b>${label}</b><span class="small ${late ? 'late' : 'muted'}">${esc(sub)}</span></a>`;
  }).join('')}</div>
  ${paperOf(c, 'talon') ? `<button class="chip" data-act="car-talon" data-id="${esc(c.id)}" style="align-self:flex-start">${I.ai} ${c.extra?.tech ? 'Citește din nou datele din talon' : 'Citește datele tehnice din talon'}</button>` : ''}
  ${c.extra?.tech ? `<div class="card kv" style="cursor:default">${techLines(c.extra.tech).map(([k, v]) => `<span class="muted small">${k}</span><span class="small">${esc(v)}</span>`).join('')}</div>` : ''}
  ${sosCard(c)}`;
}
// photos of the paper (the talon: front, then back), where it is kept, and nothing sent to the AI
async function carPaper(c, type) {
  const P = PAPER[type]; if (!P) return;
  const shots = [];
  for (let i = 0; i < 12; i++) {
    const b = await camera('photo', P.shots[i] || `${P.name}: încă o pagină`, i ? { skip: 'Gata, atât', hi: true } : { hi: true });
    if (!b || b === 'skip') { if (!shots.length) return; break; }
    shots.push(b);
    if (i + 1 >= P.shots.length && await choose(`${P.name}: ${shots.length === 1 ? 'o poză' : shots.length + ' poze'}. Mai faci una?`, [['done', 'Gata'], ['more', 'Încă o pagină']]) !== 'more') break;
  }
  const where = await choose(P.where, type === 'carte' ? [['folder', 'Într-un dosar'], ['bank', 'La bancă: mașina e finanțată'], ['later', 'Nu știu încă']]
    : [['car', 'În mașină'], ['me', 'La mine, în portofel'], ['folder', 'Într-un dosar'], ['later', 'Nu știu încă']], P.hint);
  if (!where) return;
  // 1.5.1: the book of a financed car stays at the bank until the last rate: noted like a loan, with a reminder to get it back
  let loan = null;
  if (where === 'bank') {
    const bank = await ask('La ce bancă e cartea mașinii?', 'Banca', { ok: 'Mai departe' }); if (bank === null) return;
    const due = await sheetAsk({ q: 'Când se termină finanțarea? Atunci îți ceri cartea înapoi.', date: true, value: '', ok: 'Salvează', no: 'Nu știu' });
    loan = { to: (bank || '').trim() || 'Banca', dir: 'out', since: Math.round(nowS()), ...(/^\d{4}-\d{2}-\d{2}$/.test(due || '') ? { due } : {}) };
  }
  const save = async lid => {
    const cid = uid(), [first, ...rest] = shots;
    const desc = where === 'me' ? 'Îl ții la tine, în portofel.' : where === 'later' ? 'Locul nu e ales încă: „Mută” când știi unde stă.' : '';
    await enqueue({ t: 'item', data: { client_id: cid, name: `${P.name} ${c.name}`, description: desc, qty: 1, tags: '',
      location_id: lid, kind: 'act', extra: { car: c.id, doctype: type, no_ai: true } }, blob: first, thumbUrl: await blobToDataUrl(await shrink(first, 480, 0.7)) }, () => {});
    for (const b of rest) await enqueue({ t: 'iphoto', id: 'tmp-' + cid, blob: b, thumbUrl: await blobToDataUrl(await shrink(b, 480, 0.7)) }, () => {});
    if (loan) await enqueue({ t: 'patch', id: 'tmp-' + cid, data: { loan, out_note: 'la ' + loan.to } }, () => {});
    location.hash = '#loc/' + c.id; render();
    toast(`${P.name}: ${shots.length === 1 ? 'o poză. Stă doar în Home Assistant, AI-ul n-o vede.' : shots.length + ' poze. Stau doar în Home Assistant, AI-ul nu le vede.'}`, 5000);
  };
  if (where === 'car') return save(c.id);
  if (where !== 'folder') return save(null);   // with me, at the bank, not decided yet
  const f0 = loc(c.extra?.folder), fs = S.locations.filter(l => l.kind === 'folder').map(l => String(l.id));
  const fx = f0 ? await choose('În ce dosar?', [[String(f0.id), pathOf(f0.id)], ['other', 'În alt dosar']]) : 'other'; if (!fx) return;
  if (fx !== 'other') return save(fx);
  openPicker({ back: '#loc/' + c.id, title: `În ce dosar e ${P.name === 'Talon' ? 'talonul' : P.name === 'Asigurare' ? 'asigurarea' : 'cartea mașinii'}?`, prefer: fs, onOk: lid => save(lid) });
}
// 1.5.1: the technical data read from the talon (after „Da”), the tyre sizes allowed, what to do after an accident
const TIRE_RE = /(\d{3})\s*\/\s*(\d{2})\s*Z?R\s*F?\s*(\d{2}(?:[.,]5)?)/i;
const tireSize = v => { const m = String(v || '').match(TIRE_RE); return m ? `${m[1]}/${m[2]} R${m[3].replace(',', '.')}` : ''; };
function techLines(t) {
  t = t || {};
  return [['Marca, modelul', [t.make, t.model].filter(Boolean).join(' ')], ['VIN', t.vin], ['Prima înmatriculare', t.first_reg && fmtDate(t.first_reg)],
    ['HSN / TSN', t.hsn && t.tsn ? t.hsn + ' / ' + t.tsn : t.hsn || ''], ['Putere', t.kw && `${t.kw} kW (${Math.round(t.kw * 1.35962)} CP)`],
    ['Cilindree', t.ccm && t.ccm + ' cm³'], ['Combustibil', t.fuel], ['Anvelope', (t.tyres || []).join(', ')], ['Culoare', t.color]].filter(([, v]) => v);
}
// a set whose size is not in the talon, and not allowed by the user yet
function tireMismatch(c, t) {
  const ok = (c.extra?.tech?.tyres || []); const sz = tireSize(t.size) || tireSize(t.name);
  return ok.length && sz && !ok.includes(sz) && !t.extra?.size_ok ? sz : '';
}
async function readTalon(c) {
  if (!S.online) return toast('Trebuie semnal: talonul îl citește AI-ul din Home Assistant.', 4000);
  if (!await sure('Citesc datele tehnice din talon?', 'Citește', { text: 'Pozele talonului trec o dată prin Google AI, doar pentru citire. Se iau doar datele mașinii: numele și adresa nu se copiază. Nimic nu se salvează până nu spui „Da”.' })) return;
  const t0 = toast('Citesc talonul…', 30000); let r;
  try { r = await api(`api/cars/${c.id}/talon`, { method: 'POST' }); } catch (e) { t0.remove(); return toast(e.message, 6000); }
  t0.remove();
  const lines = techLines(r.tech).map(([k, v]) => `${k}: ${v}`).join('\n');
  if (!await sure('Am citit din talon. Le pun pe pagina mașinii?', 'Da, le pun', { text: lines + '\n\nVerifică-le cu talonul: AI-ul poate greși o cifră.' })) return;
  const car = loc(c.id); await enqueue({ t: 'loc', data: { id: c.id, extra: { ...(car.extra || {}), tech: r.tech } } });
  toast('Pus pe pagina mașinii');
}
// 1.5.1: each set of wheels of a car, with where it is, „Modifică” and „Șterge” (into the bin, with „Anulează”)
function tireRows(c) {
  const sets = tireSets(c).sort((a, b) => (String(b.location_id) === String(c.id)) - (String(a.location_id) === String(c.id)));
  if (!sets.length) return '';
  return `<div class="row"><h2 class="grow">Seturi de roți <span class="muted small">${sets.length}</span></h2></div><div class="list tires">${sets.map(t => {
    const on = String(t.location_id) === String(c.id), kl = kindLine({ ...t, extra: { ...(t.extra || {}), car: null } });
    return `<div class="tire-row"><a href="#item/${esc(t.id)}" class="row grow" style="min-width:0;color:inherit;text-decoration:none;gap:10px">
        ${itemThumb(t)}
        <div class="col grow" style="gap:2px;min-width:0"><b>${esc(t.name)}</b>${kl ? `<span class="muted small">${esc(kl)}</span>` : ''}
          <span class="small ${on ? 'on-car' : 'muted'}">${on ? 'pe mașină' : 'în ' + esc(pathOf(t.location_id) || 'fără loc')}</span></div></a>
      <div class="col" style="gap:6px"><a class="chip" href="#item/${esc(t.id)}">${I.edit} Modifică</a><button class="chip" data-act="tire-del" data-id="${esc(t.id)}">${I.trash} Șterge</button></div></div>`;
  }).join('')}</div>`;
}
function sosCard(c) {
  const ins = paperOf(c, 'asigurare'), x = ins?.extra || {}, t = c.extra?.tech || {}, tel = v => String(v).replace(/[^\d+]/g, '');
  const info = [['Număr', c.extra?.plate], ['Asigurare', [x.from, x.ref && 'polița ' + x.ref].filter(Boolean).join(', ')], ['VIN', t.vin],
    ['HSN / TSN', t.hsn && t.tsn && t.hsn + ' / ' + t.tsn]].filter(([, v]) => v);
  return `<details class="card sos"><summary><b>În caz de accident sau pană</b></summary>
    <div class="chips"><a class="chip danger" href="tel:112">Urgență 112</a><a class="chip" href="tel:110">Poliția 110</a>
      ${x.phone ? `<a class="chip pri" href="tel:${esc(tel(x.phone))}">Asistență: ${esc(x.phone)}</a>` : ''}</div>
    ${info.length ? `<div class="kv">${info.map(([k, v]) => `<span class="muted small">${k}</span><span class="small">${esc(v)}</span>`).join('')}</div>` : ''}
    <div class="small muted">Luminile de avarie, vesta, triunghiul. Poze la mașini, la locul accidentului și la numerele celorlalți. Fără răniți, se poate completa constatarea amiabilă (Europäischer Unfallbericht).${x.phone ? '' : ' Pune telefonul de asistență la asigurare („Asigurare” mai sus).'}</div>
  </details>`;
}
function vCar(c) {
  const items = S.items.filter(i => String(i.location_id) === String(c.id) && i.kind !== 'roti' && i.kind !== 'lucrare' && i.kind !== 'act');
  const rs = (S.reminders || []).filter(r => r.link === '#loc/' + c.id);
  const x = c.extra || {}, tasks = carTasks(c).filter(t => t.extra?.status !== 'facut').sort((a, b) => (PRIO[a.extra?.prio] ?? 1) - (PRIO[b.extra?.prio] ?? 1));
  const probs = tasks.filter(t => t.extra?.type !== 'idee'), ideas = tasks.filter(t => t.extra?.type === 'idee');
  const hist = carHistory(c), year = String(new Date().getFullYear()), spent = hist.filter(e => String(e.date).startsWith(year) && e.cost).reduce((a, e) => a + +e.cost, 0);
  const slot = new Set(PAPERS.map(([t]) => paperOf(c, t)?.id).filter(Boolean));
  const total = hist.filter(e => e.cost).reduce((a, e) => a + +e.cost, 0), docs = carDocs(c).filter(d => !slot.has(d.id));
  const warns = tireSets(c).flatMap(t => tireWarn(t).map(w => `<div class="warnline"><b>${esc(t.name)}</b>: ${esc(w)}</div>`)).join('')
    + tireSets(c).map(t => { const sz = tireMismatch(c, t); return sz ? `<div class="warnline"><b>${esc(t.name)}</b>: au ${esc(sz)}, în talon scrie ${esc(c.extra.tech.tyres.join(' sau '))}. Pot fi permise și altele (CoC, ABE la jante). <button class="chip" data-act="tire-ok" data-id="${esc(t.id)}">Sunt permise</button></div>` : ''; }).join('');
  const svcs = x.services || [];
  const ph = c._photo || (c.photo ? 'photos/' + c.photo : '');
  const cid = esc(c.id);
  // each section shows when it has something; the empty ones are only a chip in „Adaugă la mașină”
  const add = { prob: `<a class="chip" href="#task/${cid}/problema">${I.plus} Problemă</a>`, idea: `<a class="chip" href="#task/${cid}/idee">${I.plus} Idee</a>`,
    log: `<button class="chip" data-act="car-log" data-id="${cid}">${I.plus} Lucrare făcută</button>`, doc: `<button class="chip" data-act="car-doc" data-id="${cid}">${I.plus} Act sau factură</button>`,
    doclink: `<button class="chip" data-act="car-doclink" data-id="${cid}">Leagă un act</button>`, thing: `<button class="chip" data-act="l-add" data-id="${cid}">${I.plus} În mașină, cu poză</button>`,
    voice: `<button class="chip" data-act="l-voice" data-id="${cid}">${I.plus} În mașină, vocal</button>`, svc: `<a class="chip" href="#car-edit/${cid}">${I.plus} Întreținere (filtre, lichide…)</a>` };
  const empty = [!probs.length && add.prob, !ideas.length && add.idea, !hist.length && add.log, !svcs.length && add.svc, !docs.length && add.doc + add.doclink, !items.length && add.thing + add.voice].filter(Boolean);
  return `<div class="row">${backBtn('#cars')}<div class="grow"></div>${statusPill()}</div>
    ${ph ? `<div class="car-hero"><img src="${esc(ph)}" alt=""><button class="chip" data-act="l-photo" data-id="${esc(c.id)}">${I.cam} Altă poză</button></div>` : ''}
    <div class="row">${ph ? `<div class="thumb">${I.car}</div>` : `<button class="thumb" data-act="l-photo" data-id="${esc(c.id)}" aria-label="Poza mașinii">${I.car}</button>`}<div class="col grow" style="gap:2px"><h1 style="font-size:22px">${esc(c.name)}</h1>
      <span class="muted small">${esc(x.plate || 'Mașină')}</span></div>
      ${ph ? '' : `<button class="chip" data-act="l-photo" data-id="${esc(c.id)}">${I.cam} Poza mașinii</button>`}</div>
    ${rs.map(r => remCard({ ...r, title: r.title.replace(' · ' + carName(c), '') })).join('')}
    <div class="card kv" style="cursor:default">${carLines(c, true)}</div>
    ${warns}
    <div class="adds">
      <button class="btn pri" data-act="car-km" data-id="${cid}">Km acum</button>
      <button class="btn" data-act="car-oil" data-id="${cid}">Ulei schimbat</button>
      <button class="btn" data-act="car-tuv" data-id="${cid}">TÜV făcut</button>
      <button class="btn" data-act="car-swap" data-id="${cid}">Roți schimbate</button>
      <button class="btn" data-act="car-tires" data-id="${cid}">${I.plus}<span>Set de roți</span></button>
      <a class="btn" href="#car-edit/${cid}">${I.edit}<span>Editează</span></a>
    </div>
    ${tireRows(c)}
    <h2>Actele mașinii</h2>${paperSlots(c)}
    ${svcs.length ? `<h2>Întreținere</h2><div class="list">${svcs.map((sv, i) => `<div><div class="col grow" style="gap:2px"><b>${esc(sv.name)}</b>
        <span class="muted small">${esc([svcNext(sv) && 'următoarea ' + svcNext(sv), sv.last_date && 'ultima ' + fmtDate(sv.last_date) + (sv.last_km ? ', ' + fmtKm(sv.last_km) : '')].filter(Boolean).join(' · ') || 'completează la „Editează” ultima dată')}</span></div>
        <button class="chip" data-act="svc-done" data-id="${cid}" data-i="${i}">Făcut</button></div>`).join('')}</div>` : ''}
    ${probs.length ? `<div class="row"><h2 class="grow">De rezolvat</h2>${add.prob}</div>${probs.map(taskCard).join('')}` : ''}
    ${ideas.length ? `<div class="row"><h2 class="grow">Idei pe viitor</h2>${add.idea}</div>${ideas.map(taskCard).join('')}` : ''}
    ${hist.length ? `<div class="row"><h2 class="grow">Istoric</h2>${add.log}</div><div class="list">${hist.slice(0, S.allHist ? 200 : 6).map(e => histRow(c, e)).join('')}</div>
      ${hist.length > 6 && !S.allHist ? `<button class="chip" data-act="all-hist" style="align-self:flex-start">Tot istoricul (${hist.length})</button>` : ''}
      ${spent || total ? `<div class="muted small">${[spent && `Cheltuit în ${year}: ${money(spent)}`, total && total !== spent && `în total: ${money(total)}`].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
      <div class="muted small">Atinge o lucrare ca să-i adaugi factura sau costul.</div>` : ''}
    ${docs.length ? `<div class="row" style="flex-wrap:wrap"><h2 class="grow">Alte acte și facturi <span class="muted small">${docs.length}</span></h2>${add.doc}${add.doclink}</div>
      <div class="list">${docs.slice(0, S.allDocs ? 300 : 5).map(docRow).join('')}</div>${docs.length > 5 && !S.allDocs ? `<button class="chip" data-act="all-docs" style="align-self:flex-start">Toate actele (${docs.length})</button>` : ''}` : ''}
    ${items.length ? `<div class="row" style="flex-wrap:wrap"><h2 class="grow">În mașină</h2>${add.thing}${add.voice}</div><div class="cards">${items.map(it => itemCard(it, '', { here: true })).join('')}</div>` : ''}
    ${empty.length ? `<div class="label">Adaugă la mașină</div><div class="chips">${empty.join('')}</div>` : ''}`;
}
// a problem to fix or an idea for later, with text and photos
function vTask(carId, type) {
  const c = loc(carId); if (!c) return `<div class="row">${backBtn('#cars')}<h2>Mașina nu există</h2></div>`;
  if (!S.task || S.task.car !== String(c.id) || S.task.type !== type) S.task = { car: String(c.id), type, name: '', desc: '', prio: 'curand', parts: '', cost: '', due: '', photos: [] };
  const t = S.task, idea = type === 'idee';
  return `<div class="row">${backBtn('#loc/' + c.id)}<div class="col grow" style="gap:0"><h2>${idea ? 'Idee pe viitor' : 'Problemă de rezolvat'}</h2><span class="muted small">${esc(carName(c))}</span></div></div>
    <label class="f">${idea ? 'Ce ai vrea să faci' : 'Ce trebuie făcut'}<input id="tk-name" value="${esc(t.name)}" placeholder="${idea ? 'ex. Lumini LED în habitaclu' : 'ex. Refac iluminatul din spate'}" autocomplete="off"></label>
    <label class="f">Detalii<span class="row" style="gap:6px"><textarea id="tk-desc" rows="3" class="grow" placeholder="${idea ? 'linkuri, ce piese, cât costă' : 'ce ai observat, ce ai încercat, ce a zis service-ul'}">${esc(t.desc)}</textarea>${SR ? `<button class="back" data-act="dictate" data-for="tk-desc" aria-label="Spune detaliile">${I.mic}</button>` : ''}</span></label>
    ${idea ? '' : `<div class="f"><span class="label">Cât de urgent</span><div class="seg">${[['urgent', 'Urgent'], ['curand', 'Curând'], ['candva', 'Când am timp']].map(([v, l]) => `<button class="${t.prio === v ? 'on' : ''}" data-act="tk-prio" data-id="${v}">${l}</button>`).join('')}</div></div>`}
    <label class="f">Piese, materiale<input id="tk-parts" value="${esc(t.parts)}" placeholder="ex. becuri H7, siguranțe, cablu" autocomplete="off"></label>
    <div class="kf"><label class="f">Cost ${idea ? 'estimat ' : ''}(€)<input id="tk-cost" type="number" step="1" min="0" inputmode="decimal" value="${esc(t.cost)}"></label><label class="f">Până când (opțional)<input id="tk-due" type="date" value="${esc(t.due)}"></label></div>
    <div class="label">Poze (câte vrei)</div>
    <div class="shots">${t.photos.map((p, i) => `<span class="shot"><img src="${esc(p.thumbUrl)}" alt=""><button class="x" data-act="tk-rmphoto" data-i="${i}" aria-label="Scoate poza">×</button></span>`).join('')}<button class="shot add" data-act="tk-photo" aria-label="Adaugă o poză">${I.cam}</button></div>
    <button class="btn pri" data-act="tk-save">Salvează</button>`;
}
async function saveTask() {
  const t = S.task; if (!t) return;
  const name = t.name.trim(); if (!name) return toast('Scrie pe scurt ce e de făcut');
  const cid = uid(), [first, ...rest] = t.photos, idea = t.type === 'idee';
  const extra = { car: t.car, type: idea ? 'idee' : 'problema', prio: idea ? 'candva' : t.prio, status: 'de_facut' };
  if (t.parts.trim()) extra.parts = t.parts.trim(); if (t.cost !== '') extra.cost = +t.cost; if (t.due) extra.due = t.due;
  await enqueue({ t: 'item', data: { client_id: cid, name, description: t.desc.trim(), qty: 1, tags: '', location_id: t.car, kind: 'lucrare', extra }, blob: first?.blob, thumbUrl: first?.thumbUrl }, () => {});
  for (const p of rest) await enqueue({ t: 'iphoto', id: 'tmp-' + cid, blob: p.blob, thumbUrl: p.thumbUrl }, () => {});
  S.task = null; location.hash = '#loc/' + t.car; render();
  toast(idea ? 'Ideea e notată' : 'Notat la „De rezolvat”');
}
async function taskSet(id, status) {
  const it = itemOf(id); if (!it) return;
  const extra = { ...(it.extra || {}), status };
  if (status === 'facut') {
    const v = await ask(`Gata: „${it.name}”. Cât a costat? (€, gol dacă nu contează)`, extra.cost ?? '', { num: true }); if (v === null) return;
    if (String(v).trim()) extra.cost = +String(v).replace(',', '.');
    extra.done = todayIso(); const car = loc(extra.car); if (car?.extra?.km && !extra.km) extra.km = car.extra.km;
  }
  await enqueue({ t: 'patch', id: it.id, data: { kind: 'lucrare', extra } });
  const car = loc(extra.car ?? it.location_id);
  if (status === 'facut' && car && !extra.doc) toastAction('Bravo! E acum în istoric.', 'Adaug factura', () => attachDoc(car, { task: it.id, what: it.name, cost: extra.cost }));
  else toast(status === 'facut' ? 'Bravo! E acum în istoric.' : 'În lucru');
}
// the invoice of a job (or any paper of the car): a photo now, filed in a folder and read by the AI, or a paper already in the app
async function attachDoc(c, tg = {}) {
  const how = await choose(tg.what ? `Factura pentru „${tg.what}”` : `Act pentru ${carName(c)}`, [['photo', 'Fac poză acum'], ['pick', 'Aleg un act pus deja']]); if (!how) return;
  if (how === 'pick') { S.docLink = { car: String(c.id), ...tg, q: '' }; location.hash = '#doclink'; return; }
  const blob = await camera('photo', tg.what ? 'Fotografiază factura' : 'Fotografiază actul', { hi: true }); if (!blob || blob === 'skip') return;
  const file = async lid => {
    const cid = uid(), thumbUrl = await blobToDataUrl(await shrink(blob, 480, 0.7));
    const extra = { car: c.id, ...(tg.what ? { doctype: 'factura' } : {}) };
    if (tg.cost != null && tg.cost !== '') extra.amount = +tg.cost;
    await enqueue({ t: 'item', data: { client_id: cid, name: tg.what ? 'Factură: ' + tg.what : 'Act nou, de citit', description: '', qty: 1, tags: '', location_id: lid, kind: 'act', extra, auto: true }, blob, thumbUrl }, () => {});
    await linkDoc(c, tg, 'tmp-' + cid);
    const car = loc(c.id);
    if (String(car?.extra?.folder ?? '') !== String(lid)) await enqueue({ t: 'loc', data: { id: c.id, extra: { ...(car.extra || {}), folder: lid } } }, () => {});
    location.hash = '#loc/' + c.id; render();
    toast(`Pusă în ${pathOf(lid)}. ${S.online ? 'AI-ul o citește acum.' : 'AI-ul o citește când revine semnalul.'}`, 5000);
  };
  const f0 = loc(c.extra?.folder), fs = S.locations.filter(l => l.kind === 'folder').map(l => String(l.id));
  const where = f0 ? await choose('În ce dosar o pui?', [[String(f0.id), pathOf(f0.id)], ['other', 'În alt loc']]) : 'other'; if (!where) return;
  if (where !== 'other') return file(where);
  openPicker({ back: '#loc/' + c.id, title: 'În ce dosar o pui?', prefer: fs, onOk: lid => file(lid) });
}
// a paper becomes the invoice of a log entry or of a finished job, and a paper of that car
async function linkDoc(c, tg, docId) {
  if (tg.task != null) { const t = itemOf(tg.task); if (t) await enqueue({ t: 'patch', id: t.id, data: { kind: 'lucrare', extra: { ...(t.extra || {}), doc: docId } } }, () => {}); }
  else if (tg.log != null) await enqueue({ t: 'loc', data: { id: c.id, extra: { ...(c.extra || {}), log: (c.extra?.log || []).map((e, j) => j === +tg.log ? { ...e, doc: docId } : e) } } }, () => {});
  const d = itemOf(docId);
  if (d && (d.extra?.car == null || d.extra.car === '')) await enqueue({ t: 'patch', id: d.id, data: { kind: 'act', extra: { ...(d.extra || {}), car: c.id } } }, () => {});
}
// one entry of the service book: its invoice, its cost, or away with it
async function logEntry(c, i) {
  const e = c.extra?.log?.[+i]; if (!e) return;
  const d = e.doc != null && e.doc !== '' && itemOf(e.doc);
  const a = await choose(`${e.what}, ${fmtDate(e.date)}`, [['doc', d ? 'Altă factură' : 'Adaug factura'], ...(d ? [['undoc', 'Scot legătura cu factura']] : []), ['cost', e.cost != null ? 'Schimb costul' : 'Adaug costul'], ['del', 'Șterg din istoric']]);
  if (!a) return;
  if (a === 'doc') return attachDoc(c, { log: +i, what: e.what, cost: e.cost });
  const x = { ...(c.extra || {}), log: (c.extra?.log || []).map(v => ({ ...v })) };
  if (a === 'undoc') delete x.log[+i].doc;
  if (a === 'cost') { const v = await ask(`${e.what}: cât a costat? (€)`, e.cost ?? '', { num: true }); if (v === null) return; if (String(v).trim()) x.log[+i].cost = +String(v).replace(',', '.'); else delete x.log[+i].cost; }
  if (a === 'del') { if (!await sure(`Ștergi „${e.what}” din istoric?`, 'Șterge', { danger: true })) return; x.log.splice(+i, 1); }
  await enqueue({ t: 'loc', data: { id: c.id, extra: x } });
}
// choose a paper that is already in the app
function vDocLink() {
  const s = S.docLink, c = s && loc(s.car); if (!c) { location.hash = '#cars'; return ''; }
  const q = norm(s.q || '').trim(), mine = d => String(d.extra?.car ?? '') === String(c.id);
  const list = S.items.filter(i => i.kind === 'act' && (!q || norm([i.name, i.description, i.tags, i.extra?.from, i.extra?.ref, i.extra?.date, i.extra?.amount].join(' ')).includes(q)))
    .sort((a, b) => mine(b) - mine(a) || String(b.extra?.date || '').localeCompare(String(a.extra?.date || '')) || b.created - a.created).slice(0, 80);
  return `<div class="row">${backBtn('#loc/' + c.id)}<div class="col grow" style="gap:0"><h2>Alege actul</h2><span class="muted small">${esc(s.what ? `factura pentru „${s.what}”` : carName(c))}</span></div></div>
    <div class="search">${I.search}<input id="dl-q" type="search" placeholder="Caută: service, ATU, număr, sumă" value="${esc(s.q || '')}" autocomplete="off" aria-label="Caută actul"></div>
    ${list.length ? `<div class="list">${list.map(it => `<button class="hist pick" data-act="dl-pick" data-id="${esc(it.id)}"><span class="muted small" style="min-width:76px">${esc(it.extra?.date ? fmtDate(it.extra.date) : '')}</span>
      <span class="col grow" style="gap:2px;min-width:0;text-align:left"><b>${esc(it.name)}</b><span class="muted small">${esc([mine(it) && 'al mașinii', 'în ' + (pathOf(it.location_id) || 'fără loc')].filter(Boolean).join(' · '))}</span></span>
      <span class="muted small">${it.extra?.amount != null && it.extra.amount !== '' ? esc(money(it.extra.amount)) : ''}</span></button>`).join('')}</div>`
      : `<div class="muted">${q ? 'Nimic găsit.' : 'Niciun act în aplicație încă. Înapoi și „Fac poză acum”.'}</div>`}`;
}
async function carLog(c) {
  const what = await ask('Ce ai făcut la mașină? (ex. plăcuțe de frână față)', ''); if (!what?.trim()) return;
  const kmIn = await ask('La câți km? (gol dacă nu știi)', c.extra?.km ?? '', { num: true }); if (kmIn === null) return;
  const cost = await ask('Cât a costat? (€, gol dacă nu contează)', '', { num: true }); if (cost === null) return;
  const km = kmOf(kmIn); let x = km && km > (+c.extra?.km || 0) ? await carKm(c, km) : { ...(c.extra || {}) };
  const e = { date: todayIso(), what: what.trim() }; if (km) e.km = km; if (String(cost).trim()) e.cost = +String(cost).replace(',', '.');
  x.log = [...(x.log || []), e];
  await enqueue({ t: 'loc', data: { id: c.id, extra: x } });
  toastAction('Notat în istoric', 'Adaug factura', () => attachDoc(loc(c.id), { log: x.log.length - 1, what: e.what, cost: e.cost }));
}
async function serviceDone(c, i) {
  const x0 = c.extra || {}, sv = (x0.services || [])[+i]; if (!sv) return;
  const kmIn = await ask(`${sv.name}: făcut azi. La câți km?`, x0.km ?? '', { num: true }); if (kmIn === null) return;
  const km = kmOf(kmIn); const x = km && km >= (+x0.km || 0) ? await carKm(c, km) : { ...x0 };
  x.services = (x.services || []).map((v, j) => j === +i ? { ...v, last_date: todayIso(), ...(km ? { last_km: km } : {}) } : v);
  x.log = [...(x.log || []), { date: todayIso(), what: sv.name, ...(km ? { km } : {}) }];
  await enqueue({ t: 'loc', data: { id: c.id, extra: x } });
  const nx = svcNext(x.services[+i]);
  toastAction(nx ? 'Următoarea dată: ' + nx : 'Notat în istoric', 'Adaug factura', () => attachDoc(loc(c.id), { log: x.log.length - 1, what: sv.name }));
}
function vCarEdit(id) {
  const c = id === 'new' ? null : loc(id);
  if (!S.carDraft || S.carDraft.id !== id) S.carDraft = { id, name: c?.name || '', extra: JSON.parse(JSON.stringify(c?.extra || {})) };
  const d = S.carDraft, x = d.extra;
  const shown = k => k === 'bought' && /^\d{4}-\d{2}$/.test(x[k] || '') ? x[k].slice(5) + '.' + x[k].slice(0, 4) : x[k] ?? '';
  const inp = (k, label, type = 'text', ph = '', extra = '') => `<label class="f">${label}<input data-car="${k}" type="${type}" value="${esc(shown(k))}" placeholder="${esc(ph)}" ${extra}></label>`;
  return `<div class="row">${backBtn(c ? '#loc/' + c.id : '#cars')}<h2 class="grow">${c ? 'Editează mașina' : 'Mașină nouă'}</h2></div>
    <label class="f">Nume<input id="car-name" value="${esc(d.name)}" placeholder="ex. Dacia Duster"></label>
    <div class="kf">${inp('plate', 'Număr de înmatriculare', 'text', 'ERH-AB 123')}${inp('tuv', 'TÜV valabil până în', 'month')}</div>
    <div class="label">Despre mașină</div>
    <div class="kf">${inp('year', 'Anul fabricației', 'number', 'ex. 2014', 'inputmode="numeric" min="1950" max="2100"')}${inp('bought', 'Cumpărată în (luna și anul)', 'text', 'ex. 05.2019', 'inputmode="decimal" autocomplete="off"')}</div>
    <div class="kf">${inp('owners', 'Proprietari înainte de tine', 'number', '0 = era nouă', 'inputmode="numeric" min="0" max="30"')}${inp('bought_km', 'Km la cumpărare', 'number', '', 'inputmode="numeric"')}</div>
    <div class="kf">${inp('bought_from', 'De unde e cumpărată', 'text', 'ex. dealer, persoană, oraș, site')}${inp('price', 'Preț de cumpărare (€)', 'number', '', 'inputmode="decimal" step="0.01" min="0"')}</div>
    <div class="muted small">Anul îl găsești în talon, la data primei înmatriculări (B). Vechimea și de cât timp o ai le calculează aplicația.</div>
    <div class="label">Ultimul schimb de ulei</div>
    <div class="kf">${inp('oil_date', 'Data', 'date')}${inp('oil_km', 'La km', 'number', '', 'inputmode="numeric"')}</div>
    <div class="kf">${inp('oil_every_km', 'Din câți în câți km', 'number', '15000', 'inputmode="numeric"')}${inp('oil_every_months', 'Sau din câte în câte luni', 'number', '12', 'inputmode="numeric"')}</div>
    <div class="kf">${inp('km', 'Km acum', 'number', '', 'inputmode="numeric"')}<div class="muted small" style="align-self:end;padding-bottom:12px">Cu km notați din când în când, aplicația estimează când vine schimbul de ulei.</div></div>
    <div class="label">Alte termene (asigurare, rovinietă, ITP, revizie)</div>
    ${(x.deadlines || []).map((dl, i) => `<div class="row"><input class="grow dl" data-dl="${i}" data-f="name" value="${esc(dl.name)}" placeholder="ex. Rovinietă" aria-label="Termen"><input class="dl" type="date" data-dl="${i}" data-f="due" value="${esc(dl.due)}" aria-label="Până pe"><button class="chip" data-act="car-dl-rm" data-i="${i}">Șterge</button></div>`).join('')}
    <button class="chip" data-act="car-dl-add" style="align-self:flex-start">+ Termen</button>
    <div class="label">Întreținere periodică (pe lângă uleiul de motor)</div>
    ${(x.services || []).map((sv, i) => `<div class="svc-row"><div class="row"><input class="grow" data-sv="${i}" data-f="name" value="${esc(sv.name || '')}" placeholder="ex. Ulei cutie de viteze" aria-label="Ce se face"><button class="chip" data-act="car-sv-rm" data-i="${i}">Șterge</button></div>
      <div class="kf"><label class="f">Din câți în câți km<input data-sv="${i}" data-f="every_km" type="number" inputmode="numeric" value="${esc(sv.every_km ?? '')}" placeholder="gol: doar după timp"></label><label class="f">Sau din câte în câte luni<input data-sv="${i}" data-f="every_months" type="number" inputmode="numeric" value="${esc(sv.every_months ?? '')}"></label></div>
      <div class="kf"><label class="f">Ultima dată<input data-sv="${i}" data-f="last_date" type="date" value="${esc(sv.last_date ?? '')}"></label><label class="f">La km<input data-sv="${i}" data-f="last_km" type="number" inputmode="numeric" value="${esc(sv.last_km ?? '')}"></label></div></div>`).join('')}
    <div class="chips">${SERVICE_PRESETS.filter(([n]) => !(x.services || []).some(v => v.name === n)).map(([n]) => `<button class="chip" data-act="car-sv-add" data-id="${esc(n)}">+ ${esc(n)}</button>`).join('')}<button class="chip" data-act="car-sv-add" data-id="">+ Altceva</button></div>
    <div class="muted small">Intervalele puse sunt orientative: verifică-le în carnetul de service al mașinii tale.</div>
    <button class="btn pri" data-act="car-save">Salvează</button>
    ${c ? `<button class="btn danger" data-act="car-del" data-id="${esc(c.id)}">Șterge mașina</button>` : ''}`;
}
function readCarForm() {
  const d = S.carDraft; if (!d) return;
  d.name = $('#car-name')?.value.trim() ?? d.name;
  document.querySelectorAll('[data-car]').forEach(el => { const k = el.dataset.car; if (el.value === '') delete d.extra[k]; else d.extra[k] = el.type === 'number' ? +el.value : el.value.trim(); });
  if (d.extra.bought) d.extra.bought = parseMonth(d.extra.bought) || d.extra.bought;
  document.querySelectorAll('[data-dl]').forEach(el => { (d.extra.deadlines[+el.dataset.dl] ||= {})[el.dataset.f] = el.value; });
  document.querySelectorAll('[data-sv]').forEach(el => { const v = ((d.extra.services ||= [])[+el.dataset.sv] ||= {}), f = el.dataset.f; if (el.value === '') delete v[f]; else v[f] = el.type === 'number' ? +el.value : el.value; });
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
  const on = sets.filter(t => String(t.location_id) === String(c.id)), off = sets.filter(t => String(t.location_id) !== String(c.id));
  if (!sets.length) return toast('Adaugă întâi seturile de roți („+ Set de roți”)', 4000);
  if (!off.length && on.length > 1) {   // 1.4.1: all the sets show as mounted (added before with the car as their place): put it right first
    const keep = await choose(`La ${c.name} toate seturile apar pe mașină. Care sunt montate acum?`, on.map(t => [String(t.id), t.name])); if (!keep) return;
    const rest = on.filter(t => String(t.id) !== keep);
    return openPicker({ back: '#loc/' + c.id, title: `Unde stau ${setNames(rest)}?`, allowSite: true, exclude: [c.id], onOk: async lid => {
      for (const t of rest) await enqueue({ t: 'patch', id: t.id, data: { location_id: lid } }, () => {});
      location.hash = '#loc/' + c.id; render();
      toast(`Pe mașină: ${itemOf(keep)?.name}. ${rest.map(t => t.name).join(', ')} → ${pathOf(lid)}. Când le schimbi, apeși „Roți schimbate”.`, 7000);
    } });
  }
  if (!off.length) return toast('Nu e niciun set depozitat pentru mașina asta: adaugă-l cu „+ Set de roți”', 4000);
  const m = new Date().getMonth() + 1; const want = m >= 8 || m <= 2 ? 'iarna' : 'vara';
  const put = off.find(t => t.extra?.season === want) || off.find(t => t.extra?.season === 'all') || off[0];
  const store = put.location_id, x0 = c.extra || {};
  const kmIn = await ask('Câți km are mașina acum? (ca să știi câți km ai făcut cu fiecare set; gol dacă nu știi)', x0.km ?? '', { num: true }); if (kmIn === null) return;
  const km = kmOf(kmIn);
  for (const t of on) {
    const v = await ask(`Ce profil au „${t.name}”, pe care le dai jos? (mm; gol dacă nu știi)`, t.extra?.tread ?? '', { num: true }); if (v === null) return;
    const extra = { ...(t.extra || {}) }; if (String(v).trim()) extra.tread = +String(v).replace(',', '.');
    if (km && x0.swap_km != null && km >= x0.swap_km) extra.km_total = Math.round((+extra.km_total || 0) + km - x0.swap_km);
    await enqueue({ t: 'patch', id: t.id, data: { location_id: store, kind: 'roti', extra } });
  }
  await enqueue({ t: 'patch', id: put.id, data: { location_id: c.id } });
  const x = km && km >= (+x0.km || 0) ? await carKm(c, km) : { ...x0 };
  if (km) x.swap_km = km;
  x.log = [...(x.log || []), { date: todayIso(), what: 'Schimb roți: ' + put.name, ...(km ? { km } : {}) }];
  await enqueue({ t: 'loc', data: { id: c.id, extra: x } });
  toast(`Pe mașină: ${put.name}.${on.length ? ' ' + on.map(t => t.name).join(', ') + ' → ' + (pathOf(store) || 'fără loc') : ''}`, 5000);
  // what to remember while mounting them
  const p = put.extra || {}, tips = [];
  if (p.bolts === 'proprii') tips.push('Ia șuruburile (piulițele) setului: stau cu roțile.');
  if (p.bolts === 'de_cumparat') tips.push('Pentru setul ăsta trebuie cumpărate șuruburi potrivite: la jante de aliaj și de oțel sunt de obicei diferite.');
  if (p.lock) tips.push('Antifurtul: ' + p.lock + '.');
  tips.push(p.torque ? `Strânge la ${p.torque} Nm, în cruce.` : 'Strânge cu cheia dinamometrică, în cruce, la cât scrie în cartea mașinii.');
  tips.push('Verifică strângerea din nou după 50–100 km.');
  if (p.pressure) tips.push('Presiunea: ' + p.pressure + ' bar.');
  if (p.tpms) tips.push('Au senzori de presiune: unele mașini trebuie să-i învețe după montaj.');
  tireWarn(put).forEach(w => tips.push(cap(w) + '.'));
  await info('Pe mașină: ' + put.name, tips.map(t => '• ' + t).join('\n'));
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

// ---------------- 1.5.15: „Las un lucru”: someone leaves a thing in one of a few spots, the one who puts things away is told ----------------
// Whoever does not want to look for a thing's place reads the label with the phone's camera: this screen opens, they
// photograph the thing and tap where they left it.
const DROP_DEFAULT = ['Bucătărie', 'Birou', 'Hol'];
const dropOf = id => { const d = S.drop?.items?.[String(id)], it = itemOf(id); return d && it && String(it.location_id) === String(d.spot) ? d : null; };
const dropWaiting = () => Object.keys(S.drop?.items || {}).map(itemOf).filter(it => it && dropOf(it.id)).sort((a, b) => dropOf(b.id).at - dropOf(a.id).at);
const dropSpotName = id => placeTitle(loc(id)) || S.drop?.spots.find(s => String(s.id) === String(id))?.name || '';
function atText(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000), t = d.toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ts * 1000).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? 'azi la ' + t : days === 1 ? 'ieri la ' + t : d.toLocaleDateString('ro-RO', { day: 'numeric', month: 'numeric' }) + ', ' + t;
}
// a thing left: where it is now, where it may go, and a button for each place
// 1.5.16: best first: where that very thing is, where more of the same is kept (the same batteries, in two places), then
// the places the AI proposes; each with the thing of the same kind found there
const dropAlts = (it, d = dropOf(it.id)) => (d?.alts?.length ? d.alts : d?.sugg ? [{ to: d.sugg, like: null, how: 'apart', why: d.why || '' }] : []).filter(a => loc(a.to));
const likeAt = a => { const x = a?.like && itemOf(a.like); return x && String(x.location_id) === String(a.to) && !dropOf(x.id) ? x : null; };
const placeShort = l => (l.code ? l.code + ' ' : '') + placeTitle(l);
function dropInfo(it, alts) {
  const top = alts[0];
  if (!top) return PLACEHOLDER.test(it.name) && S.ai ? '<span class="muted small">AI-ul se uită la poză…</span>' : '';
  const x = likeAt(top), l = loc(top.to), where = `<b>${esc(placeShort(l))}</b>`, also = alts.slice(1).map(a => [a, likeAt(a)]).filter(([, y]) => y);
  return (x && top.how === 'back' ? `<span class="small">Pare chiar „${esc(x.name)}” din ${where}.</span>`
    : x ? `<span class="small">Locul propus: ${where}, unde ai deja „${esc(x.name)}”${x.qty > 1 ? ' ×' + esc(x.qty) : ''}.</span>`
    : `<span class="small">Locul propus: ${where}${pathOf(l.parent_id) ? ` <span class="muted">· ${esc(pathOf(l.parent_id))}</span>` : ''}</span>`)
    + (also.length ? `<span class="small">La fel ai și în: ${also.map(([a, y]) => esc(placeShort(loc(a.to))) + (y.qty > 1 ? ' (×' + esc(y.qty) + ')' : '')).join(', ')}.</span>` : '');
}
const altBtns = (it, alts, cls) => alts.map((a, i) => { const l = loc(a.to);
  return `<button class="${cls} ${i ? '' : 'pri'}" data-act="dr-to" data-id="${esc(it.id)}" data-i="${i}">${i ? '' : I.check + ' '}${i ? '' : 'Pus în '}${esc(l.code || placeTitle(l))}</button>`; }).join('')
  + `<button class="${cls}" data-act="dr-other" data-id="${esc(it.id)}">${I.move} ${alts.length ? 'Alt loc' : 'Aleg locul'}</button>`;
function dropRow(it) {
  const d = dropOf(it.id), iid = esc(it.id), alts = dropAlts(it, d), n = +it.qty || 1;
  const many = n > 1 || alts.some(a => (+likeAt(a)?.qty || 0) > 1);   // pieces: only for what is counted (not a drill)
  return `<div class="card drop-row" style="cursor:default;align-items:flex-start">
    <a href="#item/${iid}" aria-label="${esc(it.name)}">${itemThumb(it)}</a>
    <div class="col grow" style="gap:4px;min-width:0">
      <a href="#item/${iid}" style="color:inherit;text-decoration:none"><b>${esc(it.name)}</b>${n > 1 ? ` <span class="muted">×${n}</span>` : ''}</a>
      <span class="muted small">${esc(d.by || 'Cineva')} l-a lăsat ${esc(atText(d.at))} · ${esc(dropSpotName(d.spot))}</span>
      ${d.note ? `<span class="small">„${esc(d.note)}”</span>` : ''}
      ${dropInfo(it, alts)}
      <div class="row" style="gap:6px;flex-wrap:wrap">${altBtns(it, alts, 'chip')}
        ${many ? `<span class="drop-qty" aria-label="Câte bucăți"><button class="chip" data-act="dr-qty" data-id="${iid}" data-i="-1" ${n > 1 ? '' : 'disabled'} aria-label="Una mai puțin">−</button><span class="small">${n} buc.</span><button class="chip" data-act="dr-qty" data-id="${iid}" data-i="1" aria-label="Una în plus">+</button></span>` : ''}</div>
    </div></div>`;
}
// on the first page: for the one who puts things away, what waits; for the others, the button that opens the screen to leave one
function dropBlock() {
  const dr = S.drop; if (!dr?.spots?.length) return '';
  if (!dr.recv_me) return `<button class="btn pri drop-home" data-act="dr-try">${I.cam}<span>Las un lucru${dr.recv_name ? `, îi spun lui ${esc(dr.recv_name)}` : ''}</span></button>`;
  const list = dropWaiting(); if (!list.length) return '';
  return `<h2>De pus la loc (${list.length})</h2>${list.map(dropRow).join('')}`;
}
// on the page of a thing left
function dropBanner(it) {
  const d = dropOf(it.id); if (!d) return '';
  const alts = dropAlts(it, d), top = alts[0];
  return `<div class="sugg"><div class="label" style="color:var(--acc)">De pus la loc</div>
    <div class="small">${esc(d.by || 'Cineva')} l-a lăsat ${esc(atText(d.at))}${d.note ? `: „${esc(d.note)}”` : ''}.</div>
    <div class="col" style="gap:2px">${dropInfo(it, alts)}${top?.why && !likeAt(top) ? `<span class="muted small">${esc(top.why)}</span>` : ''}</div>
    <div class="drop-btns">${altBtns(it, alts, 'btn')}</div></div>`;
}
/* 1.5.16: put where it goes. Where the same kind of thing already is, one question: more of it (the count adds up), it
   came from there (the count stays), or its own row. A medicine, a jar, a set of wheels, a paper or another expiry date
   keep their own row. */
const JOIN_NOT = ['medicament', 'act', 'roti', 'aliment', 'lucrare'];
const joinable = (a, b) => ![a, b].some(x => JOIN_NOT.includes(x.kind) || (x.extra?.packs || []).length) && (a.expires || '') === (b.expires || '');
async function dropPlace(it, lid, a) {
  const l = loc(lid); if (!l || !itemOf(it.id)) return;
  const n = +it.qty || 1;
  const x = likeAt(a && String(a.to) === String(lid) ? a : null)
    || (!PLACEHOLDER.test(it.name) && S.items.find(y => y !== it && String(y.location_id) === String(lid) && !dropOf(y.id) && norm(y.name) === norm(it.name)));
  let how = 'apart';
  if (x) {
    const had = +x.qty || 0, join = joinable(it, x), one = a?.same && had === 1 && n === 1;
    how = await choose(`În ${placeShort(l)} ai deja „${x.name}”${had > 1 ? ' ×' + had : ''}.`,
      one ? [['back', 'E același lucru: rămâne un rând'], ['apart', 'E alt lucru: rând separat']]
        : [...(join ? [['add', `Adun: ×${had + n} în total`]] : []), ['back', `Erau de acolo: rămân ×${had}`], ['apart', 'Rând separat']],
      one || join ? '' : 'Nu le adun: au alte date de expirare, sau fiecare își ține cutiile ori data.');
    if (how == null) return;
  }
  await dropApply(it, l, how, x);
}
async function dropApply(it, l, how, x) {
  const where = placeTitle(l), onPage = location.hash === '#item/' + it.id;
  if (how === 'apart' || !x) { await enqueue({ t: 'patch', id: it.id, data: { location_id: l.id, out_note: '' } }); toast(`Pus în ${where}`); return; }
  const had = +x.qty || 0, n = +it.qty || 1, copy = JSON.parse(JSON.stringify(it)), out = x.out_note || '', key = binKey();
  if (how === 'add') {
    await enqueue({ t: 'patch', id: x.id, data: { qty: had + n } }, () => {});
    await enqueue({ t: 'del', id: it.id, why: 'merge' }, () => {});
  } else {   // that very thing, back: only its row stays; the one made for it goes into the bin
    if (out) await enqueue({ t: 'patch', id: x.id, data: { out_note: '' } }, () => {});
    await enqueue({ t: 'del', id: it.id, key }, () => {});
  }
  if (onPage) location.hash = '#item/' + x.id; else render();
  toastAction(how === 'add' ? `Adunat: ×${had + n} în ${where}` : `Rămâne doar „${x.name}”, în ${where}`, 'Anulează', async () => {
    if (how === 'add') { await enqueue({ t: 'patch', id: x.id, data: { qty: had } }, () => {}); await enqueue({ t: 'unmerge', id: it.id, copy }); }
    else { if (out) await enqueue({ t: 'patch', id: x.id, data: { out_note: out } }, () => {}); await enqueue({ t: 'undo', key, copy }); }
    toast('E din nou la „De pus la loc”');
  });
}
// the screen of the one who leaves it: the photo, then one big button for each spot
function vDrop() {
  const dr = S.drop, t = (S.dropTake ||= {});
  const head = `<div class="row">${backBtn('#')}<h2 class="grow">Las un lucru</h2></div>`;
  if (!dr) return head + (S.online ? spinner('Încarc…') : '<div class="muted">Fără semnal acum. Încearcă din nou când ai net.</div>');
  if (!dr.spots.length) return head + `<div class="sugg"><b>Încă nu sunt alese locurile.</b><div class="small">${dr.recv_name ? esc(dr.recv_name) + ' le alege' : 'Le alegi'} la Setări › „Lucruri lăsate de alții”.</div></div>
    <a class="btn" href="#predare">Aleg locurile</a>`;
  if (t.done) return head + `<div class="drop-ok" role="status">${I.check}<b>Gata!</b><span>${dr.recv_name && !dr.recv_me ? `I-am spus lui ${esc(dr.recv_name)}.` : 'E notat: îl găsești la „De pus la loc”.'}</span>${t.done.spot ? `<span class="muted">L-ai lăsat: ${esc(t.done.spot)}</span>` : ''}</div>
    <div class="grid2"><button class="btn pri" data-act="dr-again">${I.cam} Încă un lucru</button><a class="btn" href="#">Închide</a></div>`;
  if (!t.url) {
    if (!t.asked) { t.asked = true; setTimeout(dropShoot, 60); }
    return head + `<div class="muted">Fă o poză lucrului, apoi apeși unde l-ai lăsat. Atât.</div>
      <button class="btn pri drop-big" data-act="dr-shoot">${I.cam} Fă poza</button>`;
  }
  return head + `<img class="drop-photo" src="${esc(t.url)}" alt="Poza lucrului">
    <div class="row"><h2 class="grow" style="margin:0">Unde îl lași?</h2><button class="chip" data-act="dr-shoot">${I.cam} Altă poză</button></div>
    ${t.sending ? spinner('Trimit…') : `<div class="drop-spots">${dr.spots.map(s => `<button class="btn drop-spot" data-act="dr-spot" data-id="${esc(s.id)}">${I.pin}<span class="col" style="gap:0;align-items:flex-start;text-align:left"><b>${esc(s.name)}</b>${s.where ? `<span class="muted small">${esc(s.where)}</span>` : ''}</span></button>`).join('')}</div>`}
    <label class="f">Notă, dacă vrei<input id="dr-note" value="${esc(t.note || '')}" placeholder="ex. e de dus la reparat" autocomplete="off" maxlength="200"></label>
    ${t.err ? `<div class="sugg warn small" role="alert">${esc(t.err)}</div>` : ''}`;
}
async function dropShoot() {
  if (location.hash !== '#las') return;
  const f = await camera('photo', 'Fotografiază lucrul pe care îl lași');
  if (!f || f === 'skip' || location.hash !== '#las') { render(); return; }
  const t = (S.dropTake ||= {});
  if (t.url) URL.revokeObjectURL(t.url);
  t.blob = await shrink(f, 1600); t.url = URL.createObjectURL(t.blob); t.cid = uid(); t.err = ''; t.asked = true; render();
}
async function dropSend(spot) {
  const t = S.dropTake, dr = S.drop; if (!t?.blob || t.sending || !dr) return;
  t.note = ($('#dr-note')?.value || '').trim(); t.sending = true; t.err = ''; render();
  try {
    const fd = new FormData(); fd.append('data', JSON.stringify({ spot: +spot, note: t.note, client_id: t.cid })); fd.append('photo', t.blob, 'p.jpg');
    await api('api/drop/item', { method: 'POST', body: fd });
    URL.revokeObjectURL(t.url);
    S.dropTake = { asked: true, done: { spot: dr.spots.find(s => String(s.id) === String(spot))?.name || '' } };
    render(); loadSnapshot().then(bgRender);
  } catch (e) {
    t.sending = false; t.err = e.status ? e.message : 'Nu am semnal acum. Apasă din nou pe loc când ai net: poza rămâne aici.'; render();
  }
}
function openDrop() { if (S.dropTake?.url) URL.revokeObjectURL(S.dropTake.url); S.dropTake = {}; if (location.hash === '#las') render(); else location.hash = '#las'; }
// the settings of the one who puts things away: the spots, who is told, the label to print
function vDropSet() {
  const dr = S.drop, head = `<div class="row">${backBtn('#settings')}<h2 class="grow">Lucruri lăsate de alții</h2>${statusPill()}</div>`;
  if (!dr) return head + spinner('Încarc…');
  if (!S.qrAsked && S.online) { S.qrAsked = true; api('api/qr').then(r => { S.qr = r; if (location.hash === '#predare') render(); }).catch(() => { S.qrAsked = false; }); }
  const n = S.notify; if (!n && S.online && dr.recv_me) loadNotify();
  const casa = siteBy('casa') || sites()[0], list = dropWaiting();
  const mine = n?.available ? n.phones.filter(p => n.targets.length ? n.targets.includes(p.service) : p.user_id && p.user_id === S.meProfile) : [];
  const phone = !dr.recv_me || !n ? '' : !n.available ? '<div class="muted small">Home Assistant nu-mi spune ce telefoane sunt: notificarea nu poate pleca acum.</div>'
    : mine.length ? `<a href="#notify" class="muted small" style="text-decoration:none">Vine pe: ${esc(mine.map(p => p.label).join(', '))} · schimbă</a>`
      : '<a href="#notify" class="small" style="color:var(--acc);font-weight:600">Alege telefonul pe care vine (Mementouri pe telefon)</a>';
  return head + `<div class="muted small">Cine nu vrea să caute locul unui lucru scanează eticheta „Las un lucru” cu camera telefonului, face o poză și apasă unde l-a lăsat.
      ${dr.recv_me || !dr.recv_name ? 'Tu primești' : esc(dr.recv_name) + ' primește'} pe telefon poza și locul propus de AI, și îl pune la loc când are timp. Până atunci, căutarea și Jarvis îl găsesc unde a fost lăsat.</div>
    <div class="label">Unde se lasă (cel mult 4)</div>
    ${dr.spots.map(s => `<div class="card" style="cursor:default">${I.pin}<div class="col grow" style="gap:0"><b>${esc(s.name)}</b>${s.where ? `<span class="muted small">${esc(s.where)}</span>` : ''}</div><button class="chip" data-act="dr-rm" data-id="${esc(s.id)}" aria-label="Scoate ${esc(s.name)}">Scoate</button></div>`).join('')}
    ${!dr.spots.length && casa ? `<button class="btn pri" data-act="dr-make" data-id="${esc(casa.id)}">${I.plus} Fă-le în ${esc(casa.name)}: ${DROP_DEFAULT.join(', ')}</button>` : ''}
    ${dr.spots.length < 4 ? `<button class="btn" data-act="dr-add">${I.plus} ${dr.spots.length ? 'Adaugă un loc' : 'Aleg eu locurile'}</button>` : ''}
    <div class="label">Cine primește</div>
    <div class="row"><div class="grow small">${dr.recv_name ? (dr.recv_me ? '<b>Tu</b>' : '<b>' + esc(dr.recv_name) + '</b>') : 'Nimeni încă: cine alege locurile primește.'}</div>${dr.recv_me || !dr.spots.length ? '' : '<button class="chip" data-act="dr-me">Le primesc eu</button>'}</div>
    ${phone}
    <div class="label">Eticheta</div>
    <button class="btn" data-act="dr-print">${I.print} Tipărește eticheta „Las un lucru”</button>
    ${S.qr?.mode === 'code' ? '<div class="sugg warn small">Codul QR e pus pe „Doar codul”: camera telefonului nu-l deschide. La Setări › „Codul QR de pe etichete” alege „Camera telefonului”, apoi tipărește eticheta.</div>' : ''}
    <div class="muted small">O lipești unde se lasă lucrurile (pe frigider, lângă ușa de la intrare). Cine o scanează are nevoie de contul lui în Home Assistant și de aplicația Home Assistant pe telefon. Prima dată, telefonul cere „Afișare peste alte aplicații”: apasă „Permite”.</div>
    <button class="btn" data-act="dr-try">${I.cam} Încearcă tu</button>
    ${list.length ? `<h2>De pus la loc (${list.length})</h2>${list.map(dropRow).join('')}` : ''}`;
}
async function dropSave(spots, more = {}) {
  try {
    const r = await api('api/drop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spots: spots.map(Number), ...more }) });
    useSnapshot(r.snapshot); await idb.set('snapshot', r.snapshot); await reapplyQueue(); render(); return true;
  } catch (e) { toast(e.status ? e.message : 'Fără semnal acum. Locurile se aleg cu net.'); return false; }
}

// the places of each location as a tree: the first level shown, the rest opened with the arrow (remembered)
const treeOpen = new Set(JSON.parse(localStorage.getItem('treeOpen') || '[]'));
function vPlaces() {
  const kidsSorted = l => { const st = stackOf(l); return [...st, ...kidsOf(l.id).filter(k => !st.includes(k) && k.kind !== 'car')]; };
  const row = (l, depth) => {
    const ks = kidsSorted(l), open = treeOpen.has(String(l.id));
    return `<div class="t-row" style="--d:${depth}">${ks.length ? `<button class="t-tog ${open ? 'on' : ''}" data-act="tree" data-id="${esc(l.id)}" aria-expanded="${open}" aria-label="${open ? 'Ascunde' : 'Arată'} ce e în ${esc(placeTitle(l))}">${I.caret}<span>${ks.length}</span></button>` : '<span class="t-tog"></span>'}${locCard(l, null, { path: false })}</div>${open ? ks.map(k => row(k, depth + 1)).join('') : ''}`;
  };
  const anyKids = S.locations.some(l => l.kind !== 'site' && l.kind !== 'car' && kidsOf(l.id).length);
  return `<div class="row">${backBtn()}<h2 class="grow">Locuri și cutii</h2>${anyKids ? `<button class="chip" data-act="tree-all">${treeOpen.size ? 'Închide tot' : 'Deschide tot'}</button>` : ''}</div>
    ${holoOn() ? Holo.ring() : ''}
    <button class="btn pri" data-act="add-menu">${I.plus}<span>Adaugă: cutie, dosar, dulap, raft, obiect…</span></button>
    ${sites().map(st => { const top = kidsOf(st.id).filter(k => k.kind !== 'car'); return `<div class="row site-h"><div class="col grow" style="gap:0"><h2><a href="#loc/${esc(st.id)}">${esc(st.name)}</a></h2>${st.conditions ? `<span class="muted small">${esc(st.conditions)}</span>` : ''}</div><a class="chip" href="#view3d/${esc(st.id)}" style="text-decoration:none" aria-label="Vedere 3D: ${esc(st.name)}">${I.cube} 3D</a><button class="chip" data-act="l-child" data-id="${st.id}">${I.plus} Adaugă</button></div>
      <div class="tree">${top.map(k => row(k, 0)).join('') || (kidsOf(st.id).length ? `<div class="muted small">Doar ${kidsOf(st.id).length > 1 ? 'mașinile' : 'mașina'}, mai jos.</div>` : '<div class="muted small">Gol.</div>')}</div>`; }).join('')}
    <div class="row site-h"><h2 class="grow">Mașini</h2><a class="chip" href="#car-edit/new" style="text-decoration:none">${I.plus} Mașină</a></div>
    ${cars().length ? `<div class="cards">${cars().map(c => locCard(c)).join('')}</div>` : '<div class="muted small">Nicio mașină.</div>'}
    <button class="btn" data-act="newsite">${I.plus} Locație nouă (ex. garaj)</button>`;
}

function vTrip() {
  const es = tripEntries();
  const head = `<div class="row">${backBtn()}<h2 class="grow">Listă de drum</h2>${statusPill()}</div>`;
  if (!es.length) return head + '<div class="muted">Nimic pe listă. În pagina unei cutii sau a unui obiect: ⋯ Mai mult › „Pe lista de drum”.</div>';
  const groups = {};
  es.forEach(e => { const fs = siteOf(e.from), ts = siteOf(e.to); const k = (fs?.id ?? '-') + '>' + (ts?.id ?? '-'); (groups[k] ||= { fs, ts, list: [] }).list.push(e); });
  const here = g => String(g.fs?.id) === String(S.site);
  const ordered = Object.values(groups).sort((a, b) => here(b) - here(a));
  return head + `<div class="muted small">Bifezi ce ai luat: se mută singur la destinație, și fără semnal.</div>` + ordered.map(g =>
    `<h2>${esc(g.fs?.name || 'Fără loc')} → ${esc(g.ts?.name || '?')}</h2>` + g.list.map(e => `<div class="card" style="cursor:default">
      <input type="checkbox" data-act="trip-done" data-k="${e.k}" data-id="${esc(e.id)}" aria-label="Luat" style="width:26px;height:26px;accent-color:var(--acc);flex-shrink:0">
      ${e.k === 'loc' ? (loc(e.id) ? placeIcon(loc(e.id)) : `<div class="thumb">${I.box}</div>`) : e.thumb ? `<img class="thumb" src="${esc(e.thumb)}" alt="">` : itemOf(e.id) ? itemThumb(itemOf(e.id)) : `<div class="thumb">${I.box}</div>`}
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
     <img src="api/qr.svg?d=${encodeURIComponent(p.url)}&v=2" alt="Cod QR cu adresa" style="width:220px;height:220px;align-self:center;background:#fff;border-radius:12px">
     <span class="muted small">Pe PC adresa se deschide doar dacă și PC-ul are Tailscale pornit. Pe PC folosește aplicația din Home Assistant, ca până acum.</span>
     <span class="muted small">În Chrome: meniul ⋮ › „Instalează aplicația”. De atunci merge și fără semnal, iar ce adaugi offline se trimite singur când revine netul.</span>`);
  if (p.state === 'error' && p.error) html += `<div class="muted small">Eroare: ${esc(p.error)}</div>`;
  return html;
}

// ---------------- a place: box, shelf, cupboard, room, location (one form for new and edit) ----------------
const SEASONS = [['', 'după nume'], ['craciun', 'Crăciun'], ['paste', 'Paște'], ['iarna', 'iarnă'], ['vara', 'vară'], ['gradina', 'grădină'], ['camping', 'camping'], ['scoala', 'școală'], ['halloween', 'Halloween'], ['petrecere', 'petrecere']];
// what the form offers; a bag is a box with another shape
const PLACE_KINDS = [['box', 'Cutie'], ['bag', 'Plasă / sac'], ['case', 'Husă / geantă'], ['folder', 'Dosar'], ['drawer', 'Sertar'], ['shelf', 'Raft'], ['cupboard', 'Dulap'], ['door', 'Ușă'], ['vitrine', 'Vitrină'], ['zone', 'Zonă'], ['room', 'Cameră']];
// where a place can stand: anywhere but in a car (a small box in a big one too)
const containers = () => S.locations.filter(l => l.kind !== 'car');
const draftOf = l => ({ id: l.id, kind: l.kind, form: l.extra?.form || '', name: l.kind === 'box' ? (l.theme || l.name) : l.name, code: l.code || '', size: l.size || 'M', parent_id: l.parent_id,
  profile: l.profile || '', seasonal: l.seasonal || '', conditions: l.conditions || '', level: l.level || '', pos: l.pos || '', spot: l.extra?.spot || '', order: l.extra?.order || '', nshelves: '', ndrawers: '', nbays: '', rack: l.extra?.rack || '', dir: l.extra?.dir || '',
  dims: { ...(l.extra?.dims || {}) } });
const DIMS_KINDS = ['cupboard', 'shelf', 'box'];   // 1.6.0: a size in cm, for the 3D views at scale
// „Raftul 3”, „Sertarul 2”, „Nivelul 1”: the name a new shelf, drawer or level gets
const autoName = (unit, kind, n) => `${kind === 'drawer' ? 'Sertarul' : shelfy(unit) ? 'Raftul' : 'Nivelul'} ${n}`;
const AUTO_NAME = /^(Raftul|Sertarul|Nivelul) \d+$/;   // a name the app gave: it follows the number when that changes
const levelWord = (unit, kind) => kind === 'drawer' ? 'sertar' : shelfy(unit) ? 'raft' : 'nivel';
const LEVEL_PL = { raft: 'rafturi', sertar: 'sertare', nivel: 'niveluri' };
// the other shelves (or the other drawers) of the same cupboard or rack
const levelSibs = (unit, kind, except) => levelKids(unit).filter(k => (k.kind === 'drawer') === (kind === 'drawer') && String(k.id) !== String(except));
const endLevel = (unit, kind, except) => 1 + Math.max(0, ...levelSibs(unit, kind, except).map(k => +k.level || 0));
// numbers missing in between: 3, after „Raftul 3” was deleted
const freeLevels = (unit, kind, except) => { const used = new Set(levelSibs(unit, kind, except).map(k => +k.level)); return Array.from({ length: endLevel(unit, kind, except) - 1 }, (_, i) => i + 1).filter(n => !used.has(n)); };
// a new one fills the first gap, else it comes after the last one
const nextLevel = (unit, kind, except) => freeLevels(unit, kind, except)[0] || endLevel(unit, kind, except);
function newPlace(parentId, presetTheme, after, back, kind = 'box') {
  const p = loc(parentId) ? parentId : (S.site || sites()[0]?.id || null);
  S.placeDraft = { id: null, kind, form: '', name: presetTheme || '', code: kind === 'box' ? nextCode(p) : '', autoCode: kind === 'box', size: 'M', parent_id: p, profile: '', seasonal: '', conditions: '',
    level: '', pos: '', spot: '', order: '', nshelves: '', ndrawers: '', nbays: '', rack: null, dir: '', after, back: back || location.hash || '#places' };
  if (location.hash === '#place/new') render(); else location.hash = '#place/new';
}
function vPlace(id) {
  if (id !== 'new' && (!S.placeDraft || String(S.placeDraft.id) !== String(id))) { const l = loc(id); if (!l) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`; S.placeDraft = draftOf(l); }
  const d = S.placeDraft; if (!d) { location.hash = '#places'; return ''; }
  const k = d.kind, isNew = !d.id, fm = k === 'box' && BOX_FORMS[d.form], par = loc(d.parent_id);
  const levelKid = LEVEL_KINDS.includes(k) && UNIT_KINDS.includes(par?.kind);          // a shelf or drawer of a cupboard, a level of a rack
  const unit = UNIT_KINDS.includes(k) && !levelKid;                                    // a cupboard or a rack: has shelves/levels of its own
  const bayEdit = isBay(loc(d.id)), rackForm = unit && k === 'shelf' && !bayEdit;      // 1.5.8: a rack has a letter; a bay of one does not
  const oldRack = k === 'box' && par?.kind === 'shelf' && !isLevel(par) && !levelKids(par).length;   // boxes straight on a rack
  const onShelf = k === 'box' && par?.kind === 'shelf';
  const word = k === 'drawer' ? 'sertar' : shelfy(par) ? 'raft' : 'nivel';
  const opts = containers().filter(c => String(c.id) !== String(d.id) && !pathIds(c.id).includes(String(d.id)))
    .sort((a, b) => pathOf(a.id).localeCompare(pathOf(b.id)))
    .map(c => `<option value="${esc(c.id)}" ${String(c.id) === String(d.parent_id) ? 'selected' : ''}>${esc(pathOf(c.id))}${posText(c) ? ' (' + esc(posText(c)) + ')' : ''}</option>`).join('');
  const ph = { box: fm ? fm.ph : 'ex. Unelte electrice', folder: 'ex. Mașina, asigurări', shelf: levelKid ? autoName(par, k, nextLevel(par, k, d.id)) : 'ex. Raftul metalic', drawer: levelKid ? autoName(par, k, nextLevel(par, k, d.id)) : 'ex. Sertarul de sus',
    cupboard: 'ex. Dulapul din living', door: 'ex. Ușa din stânga', vitrine: 'ex. Vitrina', zone: 'ex. Lângă ușă', room: 'ex. Dormitor', site: 'ex. Garaj' }[k];
  const kindOn = v => BOX_FORMS[v] ? k === 'box' && d.form === v : v === k && !(v === 'box' && fm);
  const ord = d.order || (SHELFY.includes(k) ? 'top' : 'bottom');
  const cur = loc(d.id), moving = !isNew && d.moving && cur && String(d.parent_id) !== String(cur.parent_id);
  const inIt = FEM.has(k) ? 'ea' : 'el';
  const spotField = k === 'site' || k === 'car' || levelKid ? '' : `<label class="f">Unde exact ${k === 'box' ? 'stă' : 'este'} acolo (opțional)<input id="pf-spot" value="${esc(d.spot || '')}" maxlength="80" placeholder="${k === 'cupboard' || k === 'shelf' ? 'ex. în spate, lângă ușa mare' : 'ex. sub banc, în stânga'}" autocomplete="off"></label>`;
  const moveNote = moving ? (() => { const n = countIn(cur.id), sub = descOf(cur.id).length, what = [sub && nr(sub, 'loc', 'locuri'), n && nr(n, 'obiect', 'obiecte')].filter(Boolean).join(' și '); return `<div class="hint">Muți ${esc(kindArt(cur))} „${esc(placeTitle(cur))}” din <b>${esc(pathOf(cur.parent_id) || 'fără loc')}</b> în <b>${esc(pathOf(d.parent_id))}</b>, cu tot ce e în ${inIt}${what ? ` (${what})` : ''}. Poți să-i dai acum alt nume și să scrii unde exact stă acolo.${cur.code ? ` Codul ${esc(cur.code)} rămâne, e pe etichetă.` : ''}</div>`; })() : '';
  // 1.5.5: „Cutie, loc” on a drawer's page makes a new place inside it, which is easy to take for naming the drawer itself
  const inNote = isNew && par && ['drawer', 'shelf', 'door', 'vitrine', 'cupboard'].includes(par.kind) && k !== 'site' && k !== 'car'
    ? `<div class="hint">Faci un loc nou <b>în „${esc(placeTitle(par))}”</b>, de exemplu o cutie care stă acolo. Dacă vrei doar să-i schimbi numele sau codul, apasă „Editează ${esc(kindArt(par))}”.
      <div class="chips" style="margin-top:6px"><a class="chip" href="#place/${esc(par.id)}">Editează ${esc(kindArt(par))}</a></div></div>` : '';
  const orderSeg = `<div class="f"><span class="label">${SHELFY.includes(k) ? 'Rafturile și sertarele' : 'Nivelurile'} le număr</span><div class="seg">${[['top', 'de sus în jos'], ['bottom', 'de jos în sus']].map(([v, t]) => `<button class="${ord === v ? 'on' : ''}" data-act="pf-order" data-id="${v}">${t}</button>`).join('')}</div></div>`;
  return `<div class="row">${backBtn(d.back || (isNew ? '#places' : '#loc/' + d.id))}<h2 class="grow">${isNew ? (k === 'site' ? 'Locație nouă' : 'Loc nou') : (moving ? 'Mută: ' : 'Editează: ') + esc((fm ? fm.Name : KIND[k] || 'loc').toLowerCase())}</h2></div>
    ${moveNote}${inNote}
    ${k === 'site' || k === 'car' ? '' : isNew || d.showKinds ? `<div class="chips" role="radiogroup" aria-label="Ce fel de loc">${PLACE_KINDS.map(([v, t]) => `<button class="chip ${kindOn(v) ? 'on' : ''}" data-act="pf-kind" data-id="${v}" role="radio" aria-checked="${kindOn(v)}">${t}</button>`).join('')}</div>`
      : `<div class="row"><span class="muted small">Fel:</span><b class="grow">${esc(fm ? fm.Name : KIND[k] || 'loc')}</b><button class="chip" data-act="pf-kinds">Schimbă felul</button></div>`}
    <label class="f">${k === 'box' ? `Ce pui în ea (tema ${fm ? fm.word.replace(/a$/, 'ei') : 'cutiei'})` : k === 'folder' ? 'Ce acte țin în el (tema dosarului)' : k === 'site' ? 'Numele locației' : 'Nume'}<input id="pf-name" value="${esc(d.name)}" placeholder="${esc(ph)}" autocomplete="off"></label>
    ${k === 'site' ? `<label class="f">Litera pentru coduri${isNew ? '' : ' (nu se mai schimbă: e pe etichete)'}<input id="pf-code" maxlength="3" value="${esc(d.code)}" placeholder="ex. G" ${isNew ? '' : 'disabled'} style="text-transform:uppercase"></label>
      <label class="f">Condiții (opțional)<input id="pf-cond" value="${esc(d.conditions)}" placeholder="ex. neîncălzit iarna, umed"></label>`
    : `<label class="f">Unde ${k === 'box' ? 'stă' : 'este'}<select id="pf-parent">${opts}</select></label>
      ${k === 'box' ? `<div class="row" style="align-items:flex-end;flex-wrap:wrap"><label class="f grow">Codul de pe etichetă<input id="pf-code" value="${esc(d.code)}" style="text-transform:uppercase" autocomplete="off"></label>
        <div class="f"><span class="label">Mărime</span><div class="seg">${['S', 'M', 'L', 'XL'].map(z => `<button class="${d.size === z ? 'on' : ''}" data-act="pf-size" data-id="${z}">${z}</button>`).join('')}</div></div></div>`
      : `<label class="f">Cod (opțional)<input id="pf-code" value="${esc(d.code)}" placeholder="${k === 'folder' ? 'pentru eticheta de pe cotor' : 'ex. o etichetă pe interiorul ușii'}" style="text-transform:uppercase" autocomplete="off"></label>`}
      ${levelKid ? `<label class="f">Al câtelea ${word} e, numărat ${orderOf(par) === 'top' ? 'de sus' : 'de jos'}<input id="pf-level" type="number" min="1" max="20" inputmode="numeric" value="${esc(d.level)}" placeholder="${nextLevel(par, k, d.id)}"></label>` : ''}
      ${oldRack ? `<div class="kf"><label class="f">Pe ce nivel (de jos)<input id="pf-level" type="number" min="1" max="20" inputmode="numeric" value="${esc(d.level)}" placeholder="1 = jos"></label><label class="f">Al câtelea de la stânga<input id="pf-pos" type="number" min="1" max="30" inputmode="numeric" value="${esc(d.pos)}" placeholder="1 = primul"></label></div><div class="muted small">Pentru vederea 3D a raftului. Se poate lăsa gol.</div>`
        : onShelf ? `<label class="f">Al câtelea de la stânga (opțional)<input id="pf-pos" type="number" min="1" max="30" inputmode="numeric" value="${esc(d.pos)}" placeholder="1 = primul"></label>` : ''}
      ${spotField}
      ${k === 'cupboard' && isNew ? `<div class="f"><span class="label">Cum arată din față</span><div class="seg"><button class="${d.front ? '' : 'on'}" data-act="pf-front" data-id="">Rafturi și sertare</button><button class="${d.front ? 'on' : ''}" data-act="pf-front" data-id="1">Uși, sertare, vitrină</button></div>
        ${d.front ? '<span class="muted small">După ce îl creezi, îl desenezi din față, pe coloane: ușile (cu ce e în spatele lor), sertarele, vitrina.</span>' : ''}</div>` : ''}
      ${unit && isNew && !d.front ? `<div class="kf">${SHELFY.includes(k) ? `<label class="f">Câte rafturi are<input id="pf-nshelves" type="number" min="0" max="20" inputmode="numeric" value="${esc(d.nshelves)}" placeholder="ex. 4"></label><label class="f">Câte sertare are<input id="pf-ndrawers" type="number" min="0" max="20" inputmode="numeric" value="${esc(d.ndrawers)}" placeholder="0"></label>`
          : `<label class="f">Câte deschideri are<input id="pf-nbays" type="number" min="1" max="30" inputmode="numeric" value="${esc(d.nbays)}" placeholder="1"></label>
            <label class="f">Niveluri (în fiecare)<input id="pf-nshelves" type="number" min="0" max="20" inputmode="numeric" value="${esc(d.nshelves)}" placeholder="ex. 4"></label>
            <label class="f">Sertare (opțional)<input id="pf-ndrawers" type="number" min="0" max="20" inputmode="numeric" value="${esc(d.ndrawers)}" placeholder="0"></label>`}</div>
        ${orderSeg}<div class="muted small">Le fac acum: ${SHELFY.includes(k) ? 'Raftul 1, Raftul 2…, Sertarul 1…' : 'Nivelul 1, Nivelul 2… (în fiecare deschidere)'} Poți adăuga sau șterge oricând.</div>`
        : unit && !bayEdit && (levelKids(loc(d.id)).length || baysOf(loc(d.id)).length) ? orderSeg : ''}
      ${rackForm ? `<div class="kf"><label class="f">Litera raftului<input id="pf-rack" maxlength="2" value="${esc(d.rack ?? nextRackLetter(d.parent_id))}" placeholder="fără literă" style="text-transform:uppercase" autocomplete="off"></label>
        <div class="f"><span class="label">Deschiderea 1 e în</span><div class="seg">${[['', 'stânga'], ['right', 'dreapta']].map(([v, t]) => `<button class="${(d.dir || '') === v ? 'on' : ''}" data-act="pf-dir" data-id="${v}">${t}</button>`).join('')}</div></div></div>
        <div class="muted small">Cu literă, fiecare nivel are o adresă scurtă, ca în depozite: A-2-3 = raftul A, deschiderea 2, nivelul 3. Deschiderea 1: de obicei cea de lângă intrare, cum stai cu fața la raft.</div>` : ''}
      ${DIMS_KINDS.includes(k) && !levelKid && !bayEdit ? `<div class="f"><span class="label">Mărime în cm (opțional, pentru 3D la scară)</span><div class="kf dims">${[['w', 'Lățime'], ['h', 'Înălțime'], ['d', 'Adâncime']].map(([x, t]) => `<label class="f">${t}<input id="pf-${x}" type="number" min="1" max="3000" inputmode="numeric" value="${esc(d.dims?.[x] || '')}" placeholder="cm"></label>`).join('')}</div></div>` : ''}
      ${k === 'box' ? `<label class="f">De sezon<select id="pf-season">${SEASONS.map(([v, t]) => `<option value="${v}" ${d.seasonal === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`
      : `<label class="f">Condiții (opțional)<input id="pf-cond" value="${esc(d.conditions)}" placeholder="ex. rece, umed"></label>`}
      ${S.profiles.length ? `<div class="f"><span class="label">Al cui</span><div class="chips">${[['', 'Comun'], ...S.profiles.map(p => [p.id, p.name])].map(([v, t]) => `<button class="chip ${d.profile === v ? 'on' : ''}" data-act="pf-owner" data-id="${esc(v)}">${v ? I.lock + ' ' : ''}${esc(t)}</button>`).join('')}</div>
        <span class="muted small">Comun: îl vede toată familia. Personal: doar al cui e (și familia, dacă el alege asta în Setări).</span></div>` : ''}`}
    <button class="btn pri" data-act="pf-save">${isNew ? (k === 'box' ? 'Creează ' + (fm ? fm.word : 'cutia') : 'Creează') : moving ? 'Mută aici' : 'Salvează'}</button>
    ${isNew || k === 'car' ? '' : `<button class="btn danger" data-act="l-del" data-id="${esc(d.id)}">Șterge ${esc(kindArt(loc(d.id)))}</button>`}`;
}
function pathIds(id) { const out = []; const seen = new Set(); let l = loc(id); while (l && !seen.has(l.id)) { seen.add(l.id); out.push(String(l.id)); l = loc(l.parent_id); } return out; }
function readPlaceForm() {
  const d = S.placeDraft; if (!d) return;
  const v = id => document.getElementById(id);
  if (v('pf-name')) d.name = v('pf-name').value;
  if (v('pf-code') && !v('pf-code').disabled) d.code = v('pf-code').value.trim().toUpperCase();
  if (v('pf-parent')) { const np = v('pf-parent').value; if (String(np) !== String(d.parent_id) && d.autoCode && d.kind === 'box') d.code = nextCode(np); d.parent_id = np; }
  if (v('pf-level')) d.level = v('pf-level').value; if (v('pf-pos')) d.pos = v('pf-pos').value;
  if (v('pf-nshelves')) d.nshelves = v('pf-nshelves').value; if (v('pf-ndrawers')) d.ndrawers = v('pf-ndrawers').value;
  if (v('pf-nbays')) d.nbays = v('pf-nbays').value; if (v('pf-rack')) d.rack = v('pf-rack').value.trim().toUpperCase();
  if (v('pf-season')) d.seasonal = v('pf-season').value; if (v('pf-cond')) d.conditions = v('pf-cond').value;
  if (v('pf-spot')) d.spot = v('pf-spot').value;
  if (v('pf-w')) d.dims = Object.fromEntries(['w', 'h', 'd'].map(x => [x, Math.round(+v('pf-' + x).value) || '']));
}
async function savePlace() {
  readPlaceForm(); const d = S.placeDraft, k = d.kind, par = loc(d.parent_id);
  const levelKid = LEVEL_KINDS.includes(k) && UNIT_KINDS.includes(par?.kind), unit = UNIT_KINDS.includes(k) && !levelKid;
  const level = d.level ? +d.level : levelKid ? nextLevel(par, k, d.id) : null;
  const rackForm = unit && k === 'shelf' && !isBay(loc(d.id)), L = rackForm ? String(d.rack ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) : '';
  const typed = d.name.trim(), name = levelKid && (!typed || AUTO_NAME.test(typed)) ? autoName(par, k, level) : typed || (L ? 'Raftul ' + L : '');
  if (!name) return toast(k === 'box' ? `Scrie ce pui în ${BOX_FORMS[d.form] ? BOX_FORMS[d.form].Name.toLowerCase() : 'cutie'}` : 'Scrie un nume');
  if (L) {   // 1.5.8: two racks of one location with the same letter would have the same addresses
    const st = siteOf(d.parent_id)?.id, twin = S.locations.find(x => x.kind === 'shelf' && rackLetter(x) === L && String(x.id) !== String(d.id) && String(siteOf(x.id)?.id) === String(st));
    if (twin) return toast(`Litera ${L} o are deja „${placeTitle(twin)}”. Alege alta.`);
  }
  const moves = levelKid ? await levelClash(par, k, d.id, level) : [];   // the number is taken: renumber the others, or swap
  if (!moves) return;
  const data = { kind: k, name };
  if (k === 'site') { data.conditions = d.conditions.trim(); if (!d.id) data.code = (d.code || name[0]).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'X'; }
  else {
    data.code = d.code.trim().toUpperCase(); data.parent_id = d.parent_id || null; data.profile = d.profile || '';
    data.extra = { spot: levelKid ? '' : String(d.spot || '').trim().slice(0, 80) };
    if (k === 'box') { data.theme = name; data.size = d.size || 'M'; data.seasonal = d.seasonal || ''; data.extra.form = BOX_FORMS[d.form] ? d.form : ''; } else data.conditions = d.conditions.trim();
    if (['box', 'shelf', 'drawer'].includes(k)) { data.level = level; data.pos = d.pos ? +d.pos : null; }
    if (unit && !isBay(loc(d.id))) data.extra.order = d.order || (SHELFY.includes(k) ? 'top' : 'bottom');
    if (rackForm) { data.extra.rack = L; data.extra.dir = d.dir || ''; }
    if (document.getElementById('pf-w')) data.extra.dims = Object.fromEntries(Object.entries(d.dims || {}).filter(([, n]) => n > 0 && n <= 3000));
    const was = d.id && loc(d.id);
    if (was && was.trip_to && String(was.parent_id) !== String(d.parent_id)) data.trip_to = null;   // it got there: off the trip list
    if (was && d.moving && was.parent_id && String(was.parent_id) !== String(d.parent_id)) { data.extra.was_in = was.parent_id; data.extra.moved_on = todayIso(); }   // 1.5.9: the old place says where it went
  }
  const clash = data.code && k !== 'site' && S.locations.find(x => (x.code || '').toUpperCase() === data.code && String(x.id) !== String(d.id));
  if (clash) return toast(`Codul ${data.code} e deja la ${placeTitle(clash)}`);
  let id = d.id; if (id) data.id = id; else { id = 'tmp-' + uid(); data.tmp_id = id; }
  const after = d.after; S.placeDraft = null;
  await enqueue({ t: 'loc', data }, () => {});
  // a new cupboard or rack gets its shelves, drawers or levels at once
  if (!d.id && unit) {
    const u = { kind: k }, mk = async (pid, kind, n) => { for (let i = 1; i <= Math.min(+n || 0, 20); i++) await enqueue({ t: 'loc', data: { tmp_id: 'tmp-' + uid(), kind, name: autoName(u, kind, i), parent_id: pid, level: i } }, () => {}); };
    const nb = rackForm ? Math.max(1, Math.min(+d.nbays || 1, 30)) : 1;
    if (nb > 1) for (let b = 1; b <= nb; b++) {   // 1.5.8: a long rack: its bays, each with the same levels and drawers
      const bid = 'tmp-' + uid();
      await enqueue({ t: 'loc', data: { tmp_id: bid, kind: 'shelf', name: `Deschiderea ${b}`, parent_id: id, extra: { bay: b } } }, () => {});
      await mk(bid, 'shelf', d.nshelves); await mk(bid, 'drawer', d.ndrawers);
    }
    else { await mk(id, 'shelf', d.nshelves); await mk(id, 'drawer', d.ndrawers); }
  }
  for (const [x, n] of moves) await enqueue({ t: 'loc', data: { id: x.id, level: n, ...(AUTO_NAME.test(x.name || '') ? { name: autoName(par, x.kind, n) } : {}) } }, () => {});
  if (after) after(id); else if (!d.id && d.front && k === 'cupboard') location.hash = '#front/' + id; else if (location.hash !== '#loc/' + id) location.hash = '#loc/' + id;
  render();
  if (moves.length) toast(`Gata. ${cap(nr(moves.length, levelWord(par, k), LEVEL_PL[levelWord(par, k)]))} ${moves.length === 1 ? 'are' : 'au'} acum alt număr`);
  if (d.moving && d.id && String(d.moved_from) !== String(d.parent_id)) toast(`Mutat în ${pathOf(d.parent_id)}, cu tot ce e în ${FEM.has(k) ? 'ea' : 'el'}`);
  if (!d.id && data.code && k === 'box') toastAction(`${cap(BOX_FORMS[d.form]?.word || 'cutia')} ${data.code} e gata`, 'Tipărește eticheta', () => printPlaces([id]));
  if (!d.id && k === 'folder' && !after) toastAction(`Dosarul „${name}” e gata`, 'Tipărește eticheta', () => placeLabel(id), 15000);
}
// one more shelf or drawer, without a form. When one is missing in between (deleted), it asks: that one, or a new one after the last
async function addLevel(uid_, kind) {
  const u = loc(uid_); if (!u) return;
  const free = freeLevels(u, kind), end = endLevel(u, kind), side = orderOf(u) === 'top' ? 'de sus' : 'de jos', word = levelWord(u, kind);
  let n = end;
  if (free.length) {
    const names = free.map(f => autoName(u, kind, f)), last = autoName(u, kind, end - 1);
    n = await choose(`Ce ${word} adaugi?`, [
      ...free.slice(0, 4).map(f => [f, `${autoName(u, kind, f)}, la locul lui (${ordM(f)} ${side})`]),
      [end, `${autoName(u, kind, end)}, unul nou ${side === 'de sus' ? 'sub ' + last : 'deasupra ' + last.replace(/ul (\d+)$/, 'ului $1')}`]],
      `${names.length > 1 ? names.slice(0, -1).join(', ') + ' și ' + names.at(-1) + ' lipsesc' : names[0] + ' lipsește'}.`);
    if (!n) return;
  }
  const name = autoName(u, kind, n), id = 'tmp-' + uid();
  await enqueue({ t: 'loc', data: { tmp_id: id, kind, name, parent_id: u.id, level: n } });
  toast(`Am adăugat ${name} (${ordM(n)} ${word} ${side})`);
  return id;
}
// 1.5.8: one more bay, like the last one (the same levels and drawers). A rack whose levels are its own: they become bay 1
async function addBay(rid) {
  const r = loc(rid); if (!r) return;
  const bays = baysOf(r), own = levelKids(r), used = new Set(bays.map(b => +b.extra.bay));
  const like = levelKids(bays.at(-1) || r).map(k => [k.kind, +k.level]);
  let n = 1; while (used.has(n)) n++;
  if (!bays.length && own.length) {
    const one = own.length === 1, nS = own.filter(k => k.kind !== 'drawer').length, nD = own.length - nS;
    const what = one ? (nS ? 'Nivelul' : 'Sertarul') : [nS && nr(nS, 'nivel', 'niveluri'), nD && nr(nD, 'sertar', 'sertare')].filter(Boolean).join(' și ');
    if (!await sure(`Faci din „${placeTitle(r)}” un raft cu deschideri?`, 'Da', { text: `${what} de acum ${one ? 'devine' : 'devin'} Deschiderea 1, cu tot ce e pe ${one ? 'el' : 'ele'}. Deschiderea 2 va avea la fel.` })) return;
    const b1 = 'tmp-' + uid();
    await enqueue({ t: 'loc', data: { tmp_id: b1, kind: 'shelf', name: 'Deschiderea 1', parent_id: r.id, extra: { bay: 1 } } }, () => {});
    for (const k of own) await enqueue({ t: 'loc', data: { id: k.id, parent_id: b1 } }, () => {});
    n = 2;
  }
  const bid = 'tmp-' + uid();
  await enqueue({ t: 'loc', data: { tmp_id: bid, kind: 'shelf', name: `Deschiderea ${n}`, parent_id: r.id, extra: { bay: n } } }, () => {});
  for (const [kind, lv] of like) await enqueue({ t: 'loc', data: { tmp_id: 'tmp-' + uid(), kind, name: autoName(r, kind, lv), parent_id: bid, level: lv } }, () => {});
  render(); toast(`Am adăugat Deschiderea ${n}${like.length ? ', cu ' + nr(like.length, 'nivel', 'niveluri') : ''}`);
}
// 1.5.8: „Copiază”: one more rack like this one, with the next free letter: across the aisle (bay 1 at the same end of the aisle), or elsewhere
async function copyRack(rid) {
  const r = loc(rid); if (!r) return;
  const c = await choose('Unde e raftul nou?', [['opp', 'Vizavi, pe partea cealaltă a culoarului'], ['next', 'Alături sau în altă parte']], 'Îl fac la fel: aceleași deschideri, niveluri și sertare, cu litera următoare.');
  if (!c) return;
  const L = nextRackLetter(r.parent_id || r.id), id = 'tmp-' + uid(), bays = baysOf(r);
  const dir = c === 'opp' ? (r.extra?.dir === 'right' ? '' : 'right') : r.extra?.dir || '';
  const lv = async (from, pid) => { for (const k of levelKids(from)) await enqueue({ t: 'loc', data: { tmp_id: 'tmp-' + uid(), kind: k.kind, name: autoName(r, k.kind, +k.level), parent_id: pid, level: +k.level } }, () => {}); };
  await enqueue({ t: 'loc', data: { tmp_id: id, kind: 'shelf', name: L ? `Raftul ${L}` : `${placeTitle(r)} 2`, parent_id: r.parent_id || null, profile: r.profile || '', extra: { rack: L, dir, order: orderOf(r) } } }, () => {});
  for (const b of bays) { const bid = 'tmp-' + uid(); await enqueue({ t: 'loc', data: { tmp_id: bid, kind: 'shelf', name: `Deschiderea ${b.extra.bay}`, parent_id: id, extra: { bay: +b.extra.bay } } }, () => {}); await lv(b, bid); }
  if (!bays.length) await lv(r, id);
  location.hash = '#loc/' + id; render();
  toast(`Gata: ${L ? 'Raftul ' + L : 'raftul nou'}${c === 'opp' && bays.length ? '. Deschiderea 1 e la același capăt al culoarului' : ''}`, 4000);
}
// 1.5.8: a label for each level and drawer of a rack: its address big, its code for scanning
async function rackLabels(rid) {
  const r = loc(rid); if (!r) return;
  const ls = rackCols(r).flatMap(c => c.cells).sort((a, b) => addrOf(a).localeCompare(addrOf(b), 'ro', { numeric: true }));
  if (!ls.length) return toast('Raftul nu are încă niveluri');
  const fresh = ls.filter(l => !l.code);
  for (const l of fresh) await enqueue({ t: 'loc', data: { id: l.id, code: nextCode(l.id) } }, () => {});
  render();
  if (fresh.length) toast(`${cap(nr(fresh.length, 'cod nou', 'coduri noi'))}. Lipește fiecare etichetă pe nivelul ei.`, 4000);
  printPlaces(ls.map(l => l.id));
}
// A shelf gets a number another shelf of the same cupboard already has. Renumber: the others next to it move one
// number towards the free one (a new shelf as 3: 3, 4, 5, 6 become 4, 5, 6, 7; shelf 2 moved to 5: 5, 4, 3 become 4, 3, 2).
// Swap: the other one takes this one's old number. Returns the [shelf, new number] changes, or null when called off.
async function levelClash(par, k, id, level) {
  const cur = id && loc(id), old = cur && String(cur.parent_id) === String(par?.id) && isLevel(cur) ? +cur.level : null;
  const at = new Map(levelSibs(par, k, id).map(x => [+x.level, x])), other = at.get(level);
  if (!other || old === level) return [];
  const step = old && old < level ? -1 : 1, shift = [];
  for (let n = level; at.has(n); n += step) shift.push([at.get(n), n + step]);
  const word = levelWord(par, k), title = x => AUTO_NAME.test(x.name || '') ? x.name : `„${placeTitle(x)}”`;
  const swap = !old ? null : AUTO_NAME.test(other.name || '') ? `${other.name} devine ${autoName(par, other.kind, old)}` : `„${placeTitle(other)}” ia numărul ${old}`;
  const c = await choose(`${title(other)} e deja ${ordM(level)} ${word} ${orderOf(par) === 'top' ? 'de sus' : 'de jos'}. Ce fac?`, [
    ['shift', `Le renumerotez: ${shift.slice(0, 5).map(([x, n]) => `${x.level} → ${n}`).join(', ')}${shift.length > 5 ? '…' : ''}`],
    ...(swap ? [['swap', `Le schimb între ele: ${swap}`]] : [])]);
  return c === 'shift' ? shift : c === 'swap' ? [[other, old]] : null;
}
// a place and what is in it go away: what was inside moves one level up, or goes too
async function deletePlace(id) {
  if (!S.online) return toast('Ștergerea merge doar cu semnal');
  const l = loc(id); if (!l) return;
  const desc = descOf(l.id), ids = new Set([l.id, ...desc.map(x => x.id)].map(String));
  const nItems = S.items.filter(i => ids.has(String(i.location_id))).length;
  const direct = kidsOf(l.id).length + S.items.filter(i => String(i.location_id) === String(l.id)).length;
  const what = `${kindArt(l)} „${placeTitle(l)}”`, inIt = FEM.has(l.kind) ? 'ea' : 'el';
  const par = loc(l.parent_id);
  let contents = 'none';
  const bin = `${cap(kindArt(l))} stă 30 de zile în coșul de gunoi${direct ? ', cu tot ce era în ' + inIt : ''}: ${FEM.has(l.kind) ? 'o' : 'îl'} poți pune la loc.`;
  if (!direct) { if (!await sure(`Ștergi ${what}?`, 'Șterge', { danger: true, text: bin })) return; }
  else {
    const all = `Șterg și tot ce e în ${inIt}: ${nItems} ${nItems === 1 ? 'obiect' : 'obiecte'}${desc.length ? `, ${desc.length} ${desc.length === 1 ? 'loc' : 'locuri'}` : ''}`;
    const c = await choose(`Ce fac cu ce e în ${what}?`, [...(par ? [['up', `Le mut în ${placeTitle(par)}`]] : []), ['all', all]], bin); if (!c) return;
    contents = c;
  }
  try {
    const key = binKey();
    await api(`api/locations/${l.id}?contents=${contents}&key=${key}`, { method: 'DELETE' });
    S.placeDraft = null; S.sel = null; await loadSnapshot();
    goTo(par ? '#loc/' + par.id : '#places');
    toastAction(contents === 'up' ? `Șters. Ce era în ${inIt} e acum în ${placeTitle(par)}` : 'Șters. E în coșul de gunoi', 'Anulează', () => putBack(key, '#loc/' + l.id));
  } catch (err) { toast(err.message); }
}
// to a screen, drawn again also when it is the one shown (setting the same address changes nothing)
const goTo = h => { if (location.hash === h || (!location.hash && h === '#')) render(); else location.hash = h; };
// „Anulează” after deleting a place (or a car): everything as it was, and back on its page
async function putBack(key, to) {
  try { await api(`api/trash/${encodeURIComponent(key)}/restore`, { method: 'POST' }); await loadSnapshot(); location.hash = to; render(); toast('Pus la loc'); }
  catch (e) { toast(e.status === 404 ? 'Nu mai e în coș' : 'Fără semnal: îl pui la loc din „Coș de gunoi”, mai târziu'); }
}

// ---------------- labels on the label printer (print.js) ----------------
const DOC_WORDS = { factura: 'facturi', bon: 'bonuri', contract: 'contracte', asigurare: 'asigurări', talon: 'talon', carte: 'cartea mașinii', scrisoare: 'scrisori',
  banca: 'bancă', taxe: 'taxe', salariu: 'salariu', medical: 'acte medicale', oficial: 'acte oficiale', garantie: 'garanții' };
// 1.5.1: a folder's label says what is in it (its sections, or the kinds of papers) and where it belongs (most precise first)
function folderInside(l) {
  const kids = kidsOf(l.id).map(placeTitle);
  if (kids.length) return kids.slice(0, 4).join(', ') + (kids.length > 4 ? '…' : '');
  const ids = new Set([String(l.id), ...descOf(l.id).map(x => String(x.id))]), its = S.items.filter(i => ids.has(String(i.location_id)));
  const w = [...new Set(its.map(i => DOC_WORDS[i.extra?.doctype]).filter(Boolean))];
  return w.length ? w.slice(0, 4).join(', ') : its.slice(0, 3).map(i => i.name).join(', ');
}
function homeOf(l) {
  const up = []; let p = loc(l.parent_id), site = '';
  while (p) { if (p.kind === 'site') { site = p.name; break; } up.push(placeTitle(p)); p = loc(p.parent_id); }
  return [...up, site].filter(Boolean).join(' · ');
}
// 1.5.5: a drawer, a shelf, a door or a vitrine says whose it is („Dulapul din hol · Casă”); a box only its site, since boxes move
// 1.5.8: a level or a bay of a lettered rack: its address big („A-2-3”), the rack and the location under it
const AUTO_BAY = /^Deschiderea \d+$/;
const rackLabel = l => { const A = !isRack(l) && addrOf(l), r = A && rackAt(l).rack;
  return A ? { code: l.code, title: AUTO_NAME.test(l.name || '') || AUTO_BAY.test(l.name || '') ? A : `${A} ${placeTitle(l)}`, sub: [placeTitle(r), siteOf(r.id)?.name].filter(Boolean).join(' · ') } : null; };
const labelOf = l => rackLabel(l) || (l.kind === 'folder' ? { code: l.code, title: [placeTitle(l), folderInside(l)].filter(Boolean).join(': '), sub: homeOf(l) }
  : { code: l.code, title: placeTitle(l), sub: frontStep(l.id) || ['drawer', 'shelf', 'door', 'vitrine'].includes(l.kind) ? homeOf(l) : siteOf(l.id)?.name || '' });
// 1.5: a drawer, a shelf or a door gets its own code, for a small label inside it; 1.5.14: a folder too, for its spine.
// A place made a moment ago may have its real id by now (the toast still has the temporary one).
async function placeLabel(id) {
  let l = loc(id);
  if (!l && String(id).startsWith('tmp-')) l = loc(((await idb.get('idmap')) || {})[id]);
  if (!l) return toast('Locul nu mai există');
  if (l.code) return printPlaces([l.id]);
  const code = nextCode(l.id); await enqueue({ t: 'loc', data: { id: l.id, code } }, () => {});
  render(); toast(`Cod nou: ${code}. ${l.kind === 'folder' ? 'Lipește eticheta pe cotorul dosarului.' : 'Lipește eticheta pe dinăuntru.'}`, 4000); printPlaces([l.id]);
}
function printPlaces(ids) {
  const ls = ids.map(loc).filter(l => l && l.code); if (!ls.length) return toast('Locul nu are cod');
  InvPrint.open(ls.map(labelOf), { sheet: () => pageUrl('labels', { ids: ls.map(l => l.id).filter(x => !String(x).startsWith('tmp-')).join(',') }) });
}
// fresh codes for boxes still to come: never used, and not printed before (they may be waiting in a drawer)
function blankLabels(siteId, n) {
  const st = loc(siteId); if (!st?.code) return [];
  const used = new Set(S.locations.map(l => (l.code || '').toUpperCase()));
  // 1.5.6: after the highest number ever given or printed, on any phone: a number never comes back
  const from = Math.max(+(localStorage.getItem('printed-' + st.code) || 0), (S.nextCodes?.[st.code.toUpperCase()] || 1) - 1);
  const out = [];
  for (let i = from + 1; out.length < n && i < 10000; i++) { const c = `${st.code}-${String(i).padStart(2, '0')}`; if (!used.has(c)) out.push({ code: c, title: '', sub: st.name }); }
  return out;
}
function printBlank() {
  const ss = sites().filter(x => x.code); if (!ss.length) return toast('Adaugă întâi o locație');
  const done = ls => {
    ls.forEach(l => { const [p, n] = l.code.split('-'); if (+n > +(localStorage.getItem('printed-' + p) || 0)) localStorage.setItem('printed-' + p, String(+n)); });
    if (ls.length) enqueue({ t: 'codes', data: { codes: ls.map(l => l.code) } }, () => {});   // the other phones skip them too
  };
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
      await enqueue({ t: 'iphoto', id: it.id, read: 1, blob: big, thumbUrl }); paint();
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
  const med = medCode(raw);
  if (med) { S.med = med; goHash('#product/' + med.code); return; }
  S.med = null;
  const digits = raw.replace(/\s+/g, '');
  if (/^\d{8,14}$/.test(digits)) { goHash('#product/' + codeKey(digits)); return; }
  const l = await scanCode(null, raw); if (l) location.hash = '#loc/' + l.id;
}
async function loadProduct(code) {
  S.product = { code, loading: S.online, data: null, name: null };
  if (code.startsWith('PZN') || pznOf(code)) { S.product.loading = false; if (location.hash === '#product/' + code) render(); return; }   // a German medicine number: in no product database
  if (S.online) {
    try { S.product.data = await api('api/barcode/' + code); }
    catch (e) { S.product.error = e.status ? e.message : 'Fără semnal: nu pot afla acum ce produs e. Îl poți adăuga cu numele tău.'; if (!e.status) setOnline(false); }
  } else S.product.error = 'Fără semnal: nu pot afla acum ce produs e. Îl poți adăuga cu numele tău.';
  S.product.loading = false;
  if (location.hash === '#product/' + code) render();
}
// 1.5: the product found by its code is shown with a question („E acesta?”): name, description and picture are added
// only after „Da”, and can be corrected before. The picture comes through the app (the phone talks only to Home Assistant).
const productImg = (code, pr) => pr?.image ? `api/barcode/${encodeURIComponent(code)}/image` : '';
const productDesc = pr => [pr?.brand, pr?.info].filter(Boolean).join(' · ');
function vProduct(code) {
  if (!S.product || S.product.code !== code) { S.product = { code, loading: true }; setTimeout(() => loadProduct(code)); }
  const p = S.product, pr = p.no ? null : p.data?.product;   // „Nu e acesta”: as if nothing was found
  // 1.5.2: a medicine (by its square code, its German number or its name) gets its leaflet on the internet, big
  const pzn = pznOf(code), med = S.med && sameCode(S.med.code, code) ? S.med : pzn ? { code, pzn, exp: '', lot: '' } : null;
  const isMed = !!med || looksMed(pr);
  const head = `<div class="row">${backBtn('#')}<h2 class="grow">${isMed ? 'Medicament' : 'Cod de bare'}</h2>${statusPill()}</div>` + (med && (med.exp || med.lot) ? medCard(med) : '');
  const medPhoto = med && !(med.exp || med.lot) ? `<button class="btn pri" data-act="med-photo">${I.cam} Fă o poză la cutie: AI-ul citește numele și pentru ce e</button>` : '';
  const mine = S.items.filter(i => i.ean && sameCode(i.ean, code));
  const extra = (p.data?.have || []).filter(h => !mine.some(i => String(i.id) === String(h.id)));
  const leaflet = isMed ? `<a class="btn" href="${esc(googleUrl(pzn ? 'PZN ' + pzn + (pr?.name ? ' ' + pr.name : '') : pr?.name ? pr.name + ' prospect' : codeKey(code)))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">${I.search}<span>Prospect și detalii pe internet ↗</span></a>` : '';
  const web = isMed && !pr ? leaflet : `${leaflet}<a class="${pr ? 'chip' : 'btn'}" href="${esc(googleUrl(codeKey(code) || code))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;align-self:${pr ? 'flex-start' : 'stretch'}">${I.search}${pr ? 'Caută codul ' + esc(codeText(code)) + ' pe internet ↗' : 'Nu-l găsesc în baze: caută codul pe internet ↗'}</a>`;
  const have = mine.length || extra.length ? `<h2>Ai deja</h2>${mine.map(it => itemCard(it)).join('')}${extra.map(h => `<a class="card" href="#item/${esc(h.id)}" style="text-decoration:none"><b>${esc(h.name)}</b><span class="muted small">${esc(h.path || '')}</span></a>`).join('')}`
    : p.loading ? '' : '<div class="muted">Nu e încă în inventar.</div>';
  if (pr) {
    const img = productImg(code, pr);
    return head + `<div class="sugg found"><div class="label" style="color:var(--acc)">Am găsit după cod</div>
      <div class="card" style="cursor:default;align-items:flex-start">${img ? `<img class="thumb prod" src="${esc(img)}" alt="" onerror="this.style.visibility='hidden'">` : `<div class="thumb">${I.box}</div>`}
        <div class="col grow" style="gap:2px;min-width:0"><b>${esc(pr.name)}</b>${productDesc(pr) ? `<span class="small">${esc(productDesc(pr))}</span>` : ''}
        <span class="muted small">${esc(codeText(code))}${pr.source ? ' · după ' + esc(pr.source) : ''}</span>
        ${pr.link ? `<a class="chip prod-link" href="${esc(pr.link)}" target="_blank" rel="noopener noreferrer" style="align-self:flex-start;text-decoration:none">Vezi produsul ↗</a>` : ''}</div></div>
      ${isMed ? leaflet : ''}
      <b class="ask-q">E acesta?</b>
      <label class="f">Nume în inventar<input id="pr-name" value="${esc(p.name ?? pr.name)}" autocomplete="off"></label>
      <label class="f">Descriere<input id="pr-desc" value="${esc(p.desc ?? productDesc(pr))}" autocomplete="off"></label>
      ${img ? `<label class="row small" style="gap:8px"><input type="checkbox" id="pr-photo" ${p.photo === false ? '' : 'checked'}> Pune și poza produsului</label>` : ''}
      <div class="grid2"><button class="btn" data-act="pr-no">Nu e acesta</button><button class="btn pri" data-act="pr-add">${mine.length ? 'Da, mai adaug unul' : 'Da, îl adaug'}</button></div></div>
      ${have}${isMed ? web.replace(leaflet, '') : web}`;
  }
  return head + `<div class="card" style="cursor:default"><div class="thumb">${I.box}</div>
      <div class="col grow" style="gap:2px"><b>${p.loading ? 'Caut produsul…' : pzn ? 'Medicament din Germania' : 'Produs necunoscut'}</b><span class="muted small">${esc(codeText(code))}${pzn ? ' · numărul lui din farmacie' : ''}</span></div></div>
    ${p.loading ? spinner('Caut în bazele de produse…') : ''}${p.error ? `<div class="muted small">${esc(p.error)}</div>` : ''}
    ${p.loading ? '' : web}${medPhoto}
    ${have}
    <label class="f">Nume în inventar<input id="pr-name" value="${esc(p.name ?? '')}" placeholder="ex. Șurubelniță cu acumulator" autocomplete="off"></label>
    <div class="grid2"><button class="btn" data-act="pr-search">Caută în inventar</button><button class="btn pri" data-act="pr-add">${mine.length ? 'Mai adaug unul' : 'Adaugă în inventar'}</button></div>`;
}
function addProduct() {
  const p = S.product; if (!p) return;
  const pr = p.no ? null : p.data?.product;
  const name = ($('#pr-name')?.value || '').trim() || pr?.name; if (!name) return toast('Scrie numele produsului');
  const description = pr ? ($('#pr-desc')?.value ?? productDesc(pr)).trim() : '';
  const photo = !!pr?.image && ($('#pr-photo') ? $('#pr-photo').checked : true);
  Object.assign(p, { name, desc: description, photo });
  const med = S.med && sameCode(S.med.code, p.code) ? S.med : null, isMed = !!med || !!pznOf(p.code) || looksMed(pr);
  if (isMed) {   // 1.5.3: a medicine opens its short form: the boxes, with the pills in each and when it expires
    S.pending = { blob: null, thumbUrl: '', name, description, qty: 1, target: null, loading: false, suggestions: [], kind: 'medicament', expires: med?.exp || '', ean: p.code,
      extra: med?.lot ? { lot: med.lot } : {}, ...(med?.sn ? { sn: med.sn } : {}), product_photo: photo, manual: true };
    offlineSuggest(); S.product = null; location.hash = '#new'; render(); return;
  }
  openPicker({ back: '#product/' + p.code, title: `Unde pui ${name}?`, allowSite: true, onOk: async lid => {
    const cid = uid();
    await enqueue({ t: 'item', data: { client_id: cid, name, qty: 1, tags: '', description, ean: p.code, location_id: lid, product_photo: photo } });
    touchRecent(lid); S.product = null; location.hash = '#loc/' + lid;
    toast(`Am pus ${name} în ${loc(lid)?.code || loc(lid)?.name || ''}${photo ? ', cu poza produsului' : ''}`); followUp([cid]);
  } });
}
// a medicine's square code: the date and batch read from it, and a photo of the box for the rest (name, what it is for)
function medCard(m) {
  const facts = [m.exp && `Expiră pe <b>${esc(fmtDate(m.exp))}</b>`, m.lot && 'lot ' + esc(m.lot), m.pzn && 'PZN ' + esc(m.pzn)].filter(Boolean).join(' · ');
  return `<div class="sugg found"><div class="label" style="color:var(--acc)">${m.exp || m.lot ? 'Din codul pătrat de pe cutie' : 'Medicament'}</div>
    ${facts ? `<div class="small">${facts}</div>` : ''}
    <button class="btn pri" data-act="med-photo">${I.cam} Fă o poză la cutie: AI-ul citește numele și pentru ce e</button></div>`;
}
// the barcode of something already in the inventory: the product it is, after „Da”, fills in what is missing
async function eanScan(id) {
  const c = await camera('code', 'Îndreaptă camera spre codul de bare de pe produs sau cutia lui'); if (!c) return;
  const med = medCode(c);
  if (med) {
    $('#i-ean').value = med.code; dirty = location.hash;
    const ex = document.querySelector('[data-cf="expires"][data-scope="i"]'), lot = document.querySelector('[data-xk="lot"][data-scope="i"]');
    if (ex && med.exp) ex.value = med.exp; if (lot && med.lot) lot.value = med.lot;
    if (ex?.closest('details')) ex.closest('details').open = true;
    return toast(`Din codul pătrat: ${[med.exp && 'expiră pe ' + fmtDate(med.exp), med.lot && 'lot ' + med.lot].filter(Boolean).join(', ')}. Apasă „Salvează”.`, 6000);
  }
  const dg = codeKey(c.replace(/\s+/g, '')); if (!/^\d{8,14}$/.test(dg)) return toast('Nu e un cod de bare de produs');
  $('#i-ean').value = dg; dirty = location.hash;
  let pr = null;
  if (S.online && !pznOf(dg)) { try { pr = (await api('api/barcode/' + dg)).product; } catch { } }
  if (!pr) return toast(`Cod citit: ${dg}${S.online ? '. Nu-l găsesc în bazele de produse' : ''}. Apasă „Salvează”.`);
  const add = productDesc(pr);
  const ch = await sheetAsk({ q: `Am găsit: ${pr.name}. E acesta?`, text: [add, pr.source && 'după ' + pr.source].filter(Boolean).join(' · '), img: productImg(dg, pr),
    link: pr.link ? [pr.link, 'Vezi produsul ↗'] : [googleUrl(looksMed(pr) ? pr.name + ' prospect' : dg), looksMed(pr) ? 'Prospect și detalii ↗' : 'Caută pe internet ↗'],
    choices: [['fill', pr.image ? 'Da: completează descrierea și pune poza' : 'Da: completează descrierea'], ['code', 'Nu e acesta: păstrez doar codul']] });
  if (ch !== 'fill') return toast('Cod citit. Apasă „Salvează”.');
  const di = $('#i-desc');
  if (add && di && !norm(di.value).includes(norm(add))) di.value = di.value.trim() ? di.value.trim() + ' · ' + add : add;
  await saveItemForm(id);
  const it = itemOf(id);
  if (pr.image && it && realItem(it)) {
    try { await api(`api/items/${it.id}/product`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: dg, photo: true }) }); await loadSnapshot(); render(); }
    catch (e) { return toast(e.message); }
  }
  toast(pr.image ? 'Gata: descrierea și poza produsului' : 'Gata: descrierea produsului');
}

// ---------------- 3D: a place with its shelves and boxes; turn it with a finger ----------------
const DIM = { S: [64, 42, 48], M: [84, 54, 62], L: [104, 68, 76], XL: [124, 82, 90] };   // width, height, depth in px
// boxes, bags, cases and folders are drawn as 3D boxes; anything else (zones, rooms) is looked into
const boxish = x => x.kind === 'box' || x.kind === 'folder';
function descBoxes(id) { const out = []; kidsOf(id).forEach(x => { if (boxish(x)) out.push(x); else if (x.kind !== 'car' && !isLevel(x)) out.push(...descBoxes(x.id)); }); return out; }
function shelfRows(boxes) {
  const byCode = (a, b) => (a.pos || 99) - (b.pos || 99) || String(a.code || a.name).localeCompare(String(b.code || b.name), 'ro', { numeric: true });
  const placed = boxes.filter(b => b.level), free = boxes.filter(b => !b.level).sort(byCode);
  const rows = {}; placed.forEach(b => (rows[b.level] ||= []).push(b));
  let lv = placed.length ? Math.max(...placed.map(b => +b.level)) + 1 : 1;
  for (let i = 0; i < free.length; i += 4) rows[lv++] = free.slice(i, i + 4);
  return Object.entries(rows).sort((a, b) => b[0] - a[0]).map(([level, bs]) => ({ level: +level, boxes: bs.sort(byCode) }));
}
const looseOf = pid => S.items.filter(i => String(i.location_id) === String(pid) && i.kind !== 'lucrare');
const countIn = id => [id, ...descOf(id).map(x => x.id)].reduce((a, x) => a + looseOf(x).length, 0);
function v3d(id) {
  const root = loc(id); if (!root) return `<div class="row">${backBtn()}<h2>Locul nu există</h2></div>`;
  const kids = kidsOf(root.id).filter(x => x.kind !== 'car' && !isBay(x)).flatMap(x => baysOf(x).length ? rackCols(x).map(c => c.b) : [x]);
  if (baysOf(root).length) kids.unshift(...rackCols(root).map(c => c.b));   // 1.5.8: a long rack: its bays side by side
  const q = norm(S.q3d || '').trim();
  const hitItems = q ? new Set(S.items.filter(it => norm([it.name, it.tags, it.description, it.cond, it.cond_note].join(' ')).includes(q)).map(it => String(it.id))) : null;
  const hitLocs = q ? new Set(S.items.filter(it => hitItems.has(String(it.id))).flatMap(it => pathIds(it.location_id))) : null;
  S.locations.forEach(l => { if (q && norm([l.code, l.theme, l.name].join(' ')).includes(q)) hitLocs.add(String(l.id)); });
  const cube = b => {
    const [w, h, d] = b.kind === 'folder' ? [26, 64, 58] : formOf(b) === 'case' ? [118, 30, 34] : DIM[b.size] || DIM.M;
    const its = S.items.filter(i => String(i.location_id) === String(b.id)), hit = hitLocs?.has(String(b.id));
    return `<a class="b3 k-${esc(siteOf(b.id)?.code || '')} ${b.kind === 'folder' ? 'folder' : formOf(b)} ${hit ? 'hit' : hitLocs ? 'dim' : ''} ${b.full ? 'full' : ''}" href="#loc/${esc(b.id)}" style="--w:${w}px;--h:${h}px;--d:${d}px" aria-label="${esc((b.code || '') + ' ' + placeTitle(b) + ', ' + its.length + ' obiecte')}">
      <span class="fc bk"></span><span class="fc lf"></span><span class="fc rt"></span>
      <span class="in">${its.filter(thumbSrc).slice(0, 3).map(i => `<img src="${esc(thumbSrc(i))}" alt="" loading="lazy">`).join('')}</span>
      <span class="fc fr">${b.code ? `<b>${esc(b.code)}</b>` : ''}<small>${esc(placeTitle(b))}</small><i>${its.length}</i></span><span class="fc tp"></span></a>`;
  };
  // a thing without a box: its photo, standing like a card on the shelf
  const tile = it => { const t = thumbSrc(it), hit = hitItems?.has(String(it.id));
    return `<a class="t3 ${hit ? 'hit' : hitItems ? 'dim' : ''}" href="#item/${esc(it.id)}" aria-label="${esc(it.name)}">${t ? `<img src="${esc(t)}" alt="" loading="lazy" draggable="false"><small>${esc(it.name)}</small>` : `<span>${esc(it.name)}</span>`}</a>`; };
  const tiles = its => its.slice(0, 8).map(tile).join('') + (its.length > 8 ? `<span class="t3 more">+${its.length - 8}</span>` : '');
  const board = (inner, label, href, hit) => `<div class="lvl ${hit ? 'hit' : ''}"><div class="row3d">${inner}</div>${href ? `<a class="plank" href="${href}"><span>${esc(label)}</span></a>` : `<div class="plank"><span>${esc(label)}</span></div>`}</div>`;
  const level = k => k.kind === 'drawer'
    ? `<a class="drw3 ${hitLocs?.has(String(k.id)) ? 'hit' : ''}" href="#loc/${esc(k.id)}"><span class="knob"></span><b>${esc(placeTitle(k))}</b><small>${countIn(k.id)} obiecte</small></a>`
    : board(descBoxes(k.id).map(cube).join('') + tiles(looseOf(k.id)), addrOf(k) || k.level || '', '#loc/' + k.id, hitLocs?.has(String(k.id)));
  const unitOf = u => {
    const st = stackOf(u);
    if (st.length) { const own = kidsOf(u.id).filter(boxish), lo = looseOf(u.id); return { u, html: st.map(level).join('') + (own.length || lo.length ? board(own.map(cube).join('') + tiles(lo), '') : '') }; }
    const rows = shelfRows(descBoxes(u.id)), loose = looseOf(u.id);
    if (!rows.length && !loose.length) return null;
    return { u, html: rows.map(r => board(r.boxes.map(cube).join(''), r.level)).join('') + (loose.length ? board(tiles(loose), '') : '') };
  };
  const direct = kids.filter(boxish), dl = looseOf(root.id);
  const units = stackOf(root).length ? [unitOf(root), ...kids.filter(x => !isLevel(x) && !boxish(x)).map(unitOf).filter(Boolean)] : [...kids.filter(x => !boxish(x)).map(unitOf).filter(Boolean),
    ...(direct.length || dl.length ? [{ u: root.kind === 'site' ? null : root, html: shelfRows(direct).map(r => board(r.boxes.map(cube).join(''), r.level)).join('') + (dl.length ? board(tiles(dl), '') : '') }] : [])];
  const kindWord = u => boxish(u) || norm(u.name).includes(norm(KIND[u.kind] || '-')) ? '' : ` <span>${esc(kindName(u).toLowerCase())}</span>`;
  const unit = g => `<div class="unit ${g.u?.kind || ''}"><a class="u-name" href="#loc/${esc(g.u?.id || root.id)}">${g.u ? (isBay(g.u) ? esc([addrOf(g.u), g.u.name].filter(Boolean).join(' · ')) : esc(g.u.name) + kindWord(g.u)) : 'Direct în ' + esc(root.name)}</a>${g.html}<div class="u-foot"></div></div>`;
  const rot = S.rot3d ?? -18;
  return `<div class="row">${backBtn('#loc/' + root.id)}<div class="col grow" style="gap:0"><h2>${esc(root.name)} în 3D</h2><span class="muted small">${matchMedia('(pointer: fine)').matches ? 'Trage cu mouse-ul ca să rotești. Un clic pe o cutie sau un lucru îl deschide' : 'Trage cu degetul ca să rotești. Atinge o cutie sau un lucru ca să-l deschizi'}.</span></div></div>
    <div class="search">${I.search}<input id="q3d" type="search" placeholder="Ce cauți? Locul se aprinde" value="${esc(S.q3d || '')}" autocomplete="off" aria-label="Caută în 3D"></div>
    ${units.length ? `<div class="scene" data-scene><div class="rig" style="--ry:${rot}deg">${units.map(unit).join('')}</div></div>
    <div class="row" style="justify-content:center"><button class="chip" data-act="r3d" data-id="-20" aria-label="Rotește la stânga">‹ Rotește</button><button class="chip" data-act="r3d" data-id="0" aria-label="Din față">Din față</button><button class="chip" data-act="r3d" data-id="20" aria-label="Rotește la dreapta">Rotește ›</button></div>
    ${hitItems ? `<div class="muted small" style="text-align:center">${hitItems.size || hitLocs.size ? 'S-a aprins unde e.' : 'Nu e aici.'}</div>` : ''}`
    : '<div class="muted">Încă nu e nimic aici. Pune cutii, dulapuri sau lucruri în locul ăsta și apar aici.</div>'}`;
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
// 1.6.0: Neon, Matrix and Jarvis are dark, 3D and on every screen; their 3D views are in holo.js
const LOOKS = [['3d', 'Modern 3D'], ['flat', 'Clasic'], ['neon', 'Neon'], ['matrix', 'Matrix'], ['jarvis', 'Jarvis']], DARK_LOOKS = ['neon', 'matrix', 'jarvis'];
const curLook = () => { const l = localStorage.getItem('look') || '3d'; return LOOKS.some(([v]) => v === l) ? l : '3d'; };
const holoOn = () => typeof Holo !== 'undefined' && Holo.on();
function applyLook() {
  const h = document.documentElement, look = curLook(), theme = localStorage.getItem('theme') || 'auto', fixed = DARK_LOOKS.includes(look);
  h.classList.toggle('look-3d', look !== 'flat'); DARK_LOOKS.forEach(x => h.classList.toggle('look-' + x, look === x));
  h.dataset.theme = fixed ? 'dark' : theme;
  const dark = fixed || theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', { neon: '#07060F', matrix: '#000000', jarvis: '#020A12' }[look] || (dark ? '#0E1215' : '#0F6E61'));
  if (typeof Holo !== 'undefined') Holo.look(look);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyLook);
function vSettings() {
  const look = curLook(), theme = localStorage.getItem('theme') || 'auto', pc = InvPrint.cfg();
  const mine = S.ingress ? S.meProfile : S.profile, me = S.profiles.find(p => p.id === mine);
  const seg = (act, cur, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, t]) => `<button class="${cur === v ? 'on' : ''}" data-act="${act}" data-id="${v}" role="radio" aria-checked="${cur === v}">${t}</button>`).join('')}</div>`;
  return `<div class="row">${backBtn()}<h2 class="grow">Setări</h2>${statusPill()}</div>
    <div class="label">Aspect</div><div class="chips" role="radiogroup" aria-label="Aspect">${LOOKS.map(([v, t]) => `<button class="chip ${look === v ? 'on' : ''}" data-act="look" data-id="${v}" role="radio" aria-checked="${look === v}">${t}</button>`).join('')}</div>
    ${DARK_LOOKS.includes(look) ? `<div class="muted small">${look === 'jarvis' ? 'Jarvis: albastru, ca un ecran holografic.' : look === 'neon' ? 'Neon: lumini cyan și roz pe întuneric.' : 'Matrix: verde pe negru, cu codul care cade.'} Mereu întunecat; la „Locuri și cutii” locurile sunt dosare 3D, iar dulapurile se văd în 3D.</div>`
      : `<div class="label">Culori</div>${seg('theme', theme, [['auto', 'Ca telefonul'], ['light', 'Luminos'], ['dark', 'Întunecat']])}`}
    <div class="label">Cine ești</div>
    ${S.ingress ? `<div class="small">Ești ${me ? '<b>' + esc(me.name) + '</b>' : 'conectat'} în Home Assistant: vezi ce e comun și locurile tale.</div>`
      : `<div class="chips">${S.profiles.map(p => `<button class="chip ${S.profile === p.id ? 'on' : ''}" data-act="who" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')}<button class="chip ${!S.profile ? 'on' : ''}" data-act="who" data-id="">Doar ce e comun</button></div>
        ${S.profiles.length ? '' : '<div class="muted small">Profilurile apar după ce fiecare deschide aplicația o dată din Home Assistant, cu contul lui.</div>'}`}
    ${me ? `<label class="chk"><input type="checkbox" data-act="share" ${me.share ? 'checked' : ''}><span>Familia vede și locurile mele</span></label>` : ''}
    ${me?.share && S.profiles.length > 1 ? `<div class="small">Cine NU le vede (atinge ca să schimbi):</div><div class="chips">${S.profiles.filter(p => p.id !== me.id).map(p => `<button class="chip ${(me.hide_from || []).includes(p.id) ? 'on' : ''}" data-act="share-hide" data-id="${esc(p.id)}">${(me.hide_from || []).includes(p.id) ? I.lock + ' ' : ''}${esc(p.name)}</button>`).join('')}</div>
      ${(me.hide_from || []).length ? '<div class="small muted">Cât timp le ascunzi de cineva, nici Jarvis nu le spune: îl poate întreba oricine din casă.</div>' : ''}` : ''}
    ${prAuto() ? `<div class="small">Tipărire directă la „${esc(prAuto().name)}”: ${nCopies(prAuto().copies || 1)}, ${prAuto().sides && prAuto().sides !== 'one-sided' ? 'pe ambele fețe' : 'pe o față'}. <button class="chip" data-act="print-auto-off">Oprește</button></div>` : ''}
    <div class="label">Imprimanta de etichete</div>
    <div class="small">${pc.method ? esc(InvPrint.METHODS[pc.method]) + (pc.method !== 'a4' ? ' · ' + esc(InvPrint.SIZES[pc.size]?.name || '') : '') : 'Nealeasă încă: o alegi la prima etichetă.'}</div>
    <div class="grid2"><button class="btn" data-act="print-test">${I.print} Etichetă de probă</button><button class="btn" data-act="print-blank">Etichete noi, goale</button></div>
    <div class="label">Liste</div>
    <div class="grid2"><a class="btn" href="${esc(pageUrl('labels'))}" target="_blank">Etichete pe foi A4</a><a class="btn" href="${esc(pageUrl('insurance'))}" target="_blank">Listă pentru asigurare</a>
      <a class="btn" href="${esc(pageUrl('export.csv'))}" download>Tabel pentru Excel</a><a class="btn" href="#notify">Mementouri pe telefon</a></div>
    <a class="btn" href="#predare">${I.pin} Lucruri lăsate de alții${dropWaiting().length ? ` (${dropWaiting().length} de pus la loc)` : ''}</a>
    <a class="btn" href="#mail">${I.mail} Acte din mail${(S.mail || []).length ? ` (${nr(S.mail.length, 'adresă', 'adrese')})` : ''}</a>
    ${qrSettings(seg)}
    ${standalone() || onTailnet() ? '' : '<a class="btn" href="#phone">Pe telefon, și fără semnal</a>'}
    <div class="muted small" style="text-align:center">Inventar${S.ver ? ' ' + esc(S.ver) : ''}</div>`;
}
// 1.5: what the QR on new labels holds. Labels printed before keep working with „Scanează”.
const QR_HELP = {
  tag: 'Deschizi camera telefonului și apeși pe link: aplicația Home Assistant se deschide exact la locul de pe etichetă. Prima dată îți cere permisiunea „Afișare peste alte aplicații”.',
  ha: 'Linkul duce la adresa ta de Home Assistant: se deschide în browser, pe orice telefon sau PC cu cont în Home Assistant, cu sau fără aplicație.',
  code: 'Doar codul, ca INV:C-01: îl citește numai „Scanează” din Inventar. Codul QR iese cel mai mic.' };
function qrSettings(seg) {
  if (!S.qrAsked && S.online) { S.qrAsked = true; api('api/qr').then(r => { S.qr = r; if (location.hash === '#settings') render(); }).catch(() => { S.qrAsked = false; }); }
  const q = S.qr; if (!q) return '';
  return `<div class="label">Codul QR de pe etichete</div>
    ${seg('qr-mode', q.mode, [['tag', 'Camera telefonului'], ['ha', 'Adresa HA'], ['code', 'Doar codul']])}
    <div class="muted small">${esc(QR_HELP[q.mode] || '')}</div>
    ${q.mode === 'ha' ? `<div class="row"><input id="qr-base" class="grow" value="${esc(q.base || q.suggest || '')}" placeholder="https://….ui.nabu.casa" autocomplete="off" aria-label="Adresa ta de Home Assistant"><button class="chip" data-act="qr-save">Salvează</button></div>` : ''}
    <div class="muted small">Se schimbă doar etichetele tipărite de acum încolo. Cele vechi merg mai departe cu „Scanează”.</div>`;
}
async function saveQr(mode) {
  const base = mode === 'ha' ? ($('#qr-base')?.value || '').trim() : '';
  if (mode === 'ha' && !base) { S.qr = { ...S.qr, mode }; render(); return; }
  try {
    S.qr = await api('api/qr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, base }) });
    await loadSnapshot(); render(); toast('Salvat. Etichetele tipărite de acum au codul ăsta.');
  } catch (e) { toast(e.message); }
}

// A form with unsaved changes is not redrawn by updates from the background (sync, signal coming and going):
// they would put back the saved values over what was just typed or chosen. The next own action redraws it.
let dirty = null;
const FORM_VIEW = /^#(item\/|new$|car-edit\/|notify$|place\/|product\/|task\/|mail$)/;
['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
  if (e.target.matches?.('input,select,textarea') && e.target.closest('#view') && FORM_VIEW.test(location.hash)) dirty = location.hash;
}, true));
// nor while typing in a list (a condition, a name): the next own action redraws it
function bgRender() { if (dirty !== location.hash && !document.activeElement?.matches?.('#view input:not([type=checkbox]), #view textarea')) render(); }
let shownHash = null;
function render() {
  dirty = null;
  const h = location.hash; let html;
  if (h === '#phone' && !phoneTimer) phoneTimer = setInterval(() => { if (location.hash === '#phone') loadPhone(); else { clearInterval(phoneTimer); phoneTimer = null; } }, 4000);
  if (h === '#mail' && !mailTimer) { loadMail(); mailTimer = setInterval(() => { if (location.hash === '#mail') loadMail(); else { clearInterval(mailTimer); mailTimer = null; } }, 6000); }
  if (h.startsWith('#cod/')) { const c = decodeURIComponent(h.slice(5)); history.replaceState(history.state, '', '#'); routeSeen = ''; openRoute('/cod/' + c); html = vHome(); }
  else if (h.startsWith('#loc/')) html = vLoc(decodeURIComponent(h.slice(5)));
  else if (h.startsWith('#item/')) html = vItem(decodeURIComponent(h.slice(6)));
  else if (h.startsWith('#mailul/')) html = vMailMsg(decodeURIComponent(h.slice(8)));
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
  else if (h === '#las') html = vDrop();
  else if (h === '#predare') html = vDropSet();
  else if (h === '#settings') html = vSettings();
  else if (h.startsWith('#place/')) html = vPlace(decodeURIComponent(h.slice(7)));
  else if (h.startsWith('#product/')) html = vProduct(decodeURIComponent(h.slice(9)));
  else if (h.startsWith('#view3d/')) html = v3d(decodeURIComponent(h.slice(8)));
  else if (h.startsWith('#route/')) { const rid = decodeURIComponent(h.slice(7)); markUsed(rid); html = vRoute(rid); }
  else if (h.startsWith('#marks/')) html = vMarks(decodeURIComponent(h.slice(7)));
  else if (h.startsWith('#front/')) html = vFront(decodeURIComponent(h.slice(7)));
  else if (h.startsWith('#task/')) { const [c, t] = h.slice(6).split('/'); html = vTask(decodeURIComponent(c), t === 'idee' ? 'idee' : 'problema'); }
  else if (h === '#acte' || h === '#acte/vechi') html = vDocs('');   // 1.7.5: no list of papers „to throw away” any more
  else if (h === '#acte/mail') html = vReview();
  else if (h === '#acte/dubluri' || h.startsWith('#acte/dubluri/')) html = vDupes(decodeURIComponent(h.slice(14)));
  else if (h === '#mail') html = vMail();
  else if (h.startsWith('#pagini/')) html = vPages(decodeURIComponent(h.slice(8)));
  else if (h === '#stari') html = vStates();
  else if (h === '#doclink') html = vDocLink();
  else if (h === '#ordine') html = vOrder();
  else if (h === '#mutari') html = vMoves();
  else if (h.startsWith('#anunt/')) html = vAd(decodeURIComponent(h.slice(7)));
  else if (h === '#cos') html = vTrash();
  else if (h === '#imprumut') html = vLoans();
  else if (h === '#toate') html = vAll();
  else html = vHome();
  const focus = document.activeElement; const fid = focus?.id || null; const fact = focus?.dataset?.act; const fi = focus?.dataset?.i; const fb = focus?.dataset?.b;
  const pos = focus?.selectionStart;
  // a folded part opened or closed by hand stays so when the same screen is redrawn (a sync, the signal coming back)
  const fkey = d => d.dataset.d || d.querySelector('summary')?.textContent || '';
  const folds = h === shownHash ? new Map([...document.querySelectorAll('#view details')].map(d => [fkey(d), d.open])) : null;
  $('#view').innerHTML = html;
  if (folds) document.querySelectorAll('#view details').forEach(d => { if (folds.has(fkey(d))) d.open = folds.get(fkey(d)); });
  shownHash = h;
  document.body.classList.toggle('wide', /^(#?$|#places$|#cars$|#trip$|#pick$|#loc\/|#view3d\/|#acte|#stari$|#doclink$|#ordine$|#mutari$|#cos$|#imprumut$|#toate$)/.test(h));   // lists: two columns on a PC
  $('#bar').style.display = ['#new', '#pick', '#scanres', '#triage', '#plan', '#las'].includes(h) || h.startsWith('#car-edit/') || h.startsWith('#place/') || h.startsWith('#task/') ? 'none' : '';
  // keep the cursor where it was while typing
  let el = null;
  if (fid) el = document.getElementById(fid);
  else if (fact) el = document.querySelector(`[data-act="${fact}"][data-i="${fi}"]${fb != null ? `[data-b="${fb}"]` : ''}`);
  if (el && el.tagName === 'INPUT' && el.type !== 'checkbox') { el.focus(); try { el.setSelectionRange(pos, pos); } catch { } }
}
// a new screen slides in (only when the screen changes, not on every redraw)
let enterT = null;
/* 1.7.7: how many screens of the app are behind this one. Each screen remembers its number (history.state), so going
   back finds it again; a new screen has none yet: it gets the next one */
let navDepth = 0;
try { if (history.state?.inv != null) navDepth = +history.state.inv || 0; else history.replaceState({ ...(history.state || {}), inv: 0 }, ''); } catch { }
window.addEventListener('hashchange', () => {
  try {
    const st = history.state;
    if (st?.inv != null) navDepth = +st.inv || 0;
    else { navDepth += 1; history.replaceState({ ...(st || {}), inv: navDepth }, ''); }
  } catch { }
  // Home Assistant has a newer version of the app: load it now, between two screens, not in the middle of a form
  if (S.reloadFor && !S.queue && !/^#(new|place\/|car-edit\/|anunt\/|pick$)/.test(location.hash)) {
    sessionStorage.setItem('reloadFor', S.reloadFor); location.reload(); return;
  }
  if (S.placeDraft && !/^#(place\/|pick$)/.test(location.hash)) S.placeDraft = null;
  document.body.classList.add('enter'); clearTimeout(enterT); enterT = setTimeout(() => document.body.classList.remove('enter'), 600);
  render(); scrollTo(0, 0);
});

/* 1.5: Home Assistant opens the app at /app/<slug>/cod/C-01 (a label read with the phone's camera) or /app/<slug>/loc/12
   (a reminder). The page is a frame of Home Assistant's page: it asks it for the rest of the address
   (home-assistant/subscribe-properties) and shows that screen. Afterwards it sets Home Assistant's address back to the
   app's own, so the same label read again opens it again. */
let routeSeen = '', routeAt = 0, readyOk;
const ready = new Promise(r => { readyOk = r; });   // the first snapshot is in: codes can be looked up
async function openRoute(path, base) {
  const p = String(path || '').replace(/\/+$/, '');
  if (!p || p === '/') return;
  if (p === routeSeen && Date.now() - routeAt < 10000) return;
  routeSeen = p; routeAt = Date.now();
  if (base) try { window.parent.postMessage({ type: 'home-assistant/navigate', path: base, options: { replace: true } }, '*'); } catch { }
  const m = p.match(/^\/(cod|loc|item|route)\/([A-Za-z0-9_-]{1,40})$/);
  if (!m) return;
  if (m[1] !== 'cod') { location.hash = `#${m[1]}/${m[2]}`; return; }
  await ready;
  const l = await scanCode(null, m[2]); if (l) location.hash = '#loc/' + l.id;
}
function haRoute() {
  if (window.parent === window) return;
  addEventListener('message', e => {
    if (e.source !== window.parent || e.data?.type !== 'home-assistant/properties') return;
    const r = e.data.route || {};
    openRoute(r.path, r.prefix);
  });
  try { window.parent.postMessage({ type: 'home-assistant/subscribe-properties' }, '*'); } catch { }
}
haRoute();
// a label read with the camera that Home Assistant could not open by itself (no „Display over other apps”): the page shows it
async function cameraScan() {
  if (!S.online) return;
  try { const r = await api('api/scan'); if (r.scan?.code) openRoute('/cod/' + r.scan.code); } catch { }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) cameraScan(); });

// ---------------- flows ----------------
const online = () => S.online && S.ai;
async function startAdd(target, preset) {
  const tires = preset?.kind === 'roti', paper = isDocPlace(loc(target));
  const blob = await camera('photo', tires ? 'Fotografiază o roată, cu flancul (dimensiunea și DOT) la vedere' : paper ? 'Fotografiază actul' : preset?.kind === 'aliment' ? 'Fotografiază borcanul' : 'Fotografiază obiectul', { skip: tires ? 'Fără poză: scriu eu datele' : 'Fără poză: scriu eu', hi: paper });
  if (!blob) return;
  if (blob === 'skip') {   // typed by hand; a photo can still be added on the form
    S.pending = { blob: null, thumbUrl: '', name: '', qty: 1, target: target || null, loading: false, suggestions: [], kind: '', extra: {}, ...(preset || {}), manual: true };
    if (tires) S.pending.suggestions = tireSuggest(loc(preset.extra?.car)); else offlineSuggest();
    location.hash = '#new'; render(); return;
  }
  const thumbUrl = await blobToDataUrl(await shrink(blob, 480, 0.7));
  S.pending = { blob, thumbUrl, name: '', qty: 1, target: target || null, loading: online(), suggestions: [], kind: '', extra: {}, ...(preset || {}) };
  if (!online()) offlineSuggest();
  location.hash = '#new'; render();
  if (online()) {
    try {
      const r = await aiIdentify(blob), lf = aiFactsFrom(r);
      if (preset?.extra && (!r.kind || r.kind === preset.kind)) r.extra = { ...(r.extra || {}), ...preset.extra };
      if (preset?.kind && !r.kind) r.kind = preset.kind;
      for (const k of ['expires', 'ean']) if (preset?.[k]) r[k] = preset[k];   // read from a code: exact
      if (!(r.qty > 1) || ['medicament', 'roti', 'act'].includes(r.kind)) delete r.qty;   // 1.5.16: the pieces in the photo (3 batteries)
      Object.assign(S.pending, r); S.pending.labelFacts = lf; S.pending.byAi = Object.fromEntries(AI_TEXT.filter(k => r[k]).map(k => [k, r[k]]));
      if (r.qty) S.pending.byAi.qty = r.qty;
      S.pending.factsByAi = Object.fromEntries(lf.map(f => [norm(f.k), f.v]));
      S.pending.ai_top = r.suggestions?.[0]?.location_id || null; directPlace(S.pending);
    }
    catch (e) { aiFailed(S.pending, e); offlineSuggest(); }
    S.pending.loading = false; if (location.hash === '#new') render();
  }
}
/* The AI could not answer (Google busy, Home Assistant restarting…): the server's own words, no codes, and what to do
   meanwhile; o.retry = the same photo can be sent again („Încearcă din nou”). Without signal: offline, as before. */
function aiFailed(o, e, meanwhile = 'Între timp poți scrie tu numele și alege locul.') {
  o.retry = !!e.status; if (!e.status) setOnline(false);
  o.error = (e.status ? e.message : 'Fără semnal: AI-ul nu e disponibil acum.') + (meanwhile ? ' ' + meanwhile : '');
}
const retryBox = (o, act) => o.error ? `<div class="sugg" style="border-color:var(--warn)"><div class="small">${esc(o.error)}</div>${o.retry && !o.loading ? `<button class="btn" data-act="${act}">Încearcă din nou</button>` : ''}</div>` : '';
/* 1.5.11: the AI saw several different things in the photo taken for one: each of them on its own, with its own part of
   the photo, in the place chosen (or, without one, as with a pile: where they stay, where the AI says, or where you say) */
const splitOk = p => p.several >= 2 && p.blob && !p.oneThing && !(p.more || []).length && !['medicament', 'act', 'roti'].includes(p.kind) && !isDocPlace(loc(p.target));
function splitBox(p) {
  if (p.loading || !splitOk(p)) return '';
  const l = p.target && loc(p.target);
  return `<div class="sugg" style="border-color:var(--acc)"><b>În poză văd ${p.several} lucruri diferite</b>
    <div class="small">Le adaug pe fiecare separat${l ? ` în <b>${esc(placeTitle(l))}</b>` : ''}, fiecare cu poza lui?</div>
    <div class="grid2"><button class="btn pri" data-act="p-split">Da, separat</button><button class="btn" data-act="p-one">E un singur lucru</button></div></div>`;
}
async function splitPending() {
  const p = S.pending; if (!p?.blob) return;
  keepPending(p);
  await pileFrom(p.blob, p.target || null, () => { if (S.pending === p) S.pending = null; });
}
// „Încearcă din nou” on the new item: the same photo again; what was typed meanwhile stays, the AI fills only what is empty
async function retryIdentify() {
  const p = S.pending; if (!p?.blob || p.loading) return;
  keepPending(p); p.loading = true; p.error = ''; p.retry = false; render();
  try {
    const r = await aiIdentify(pendBlobs(p)); if (S.pending !== p) return;
    fillEmpty(p, r);
  } catch (e) { if (S.pending !== p) return; aiFailed(p, e); }
  p.loading = false; if (location.hash === '#new') render();
}
/* 1.5.10: more photos of the same thing (its label, the rating plate, the back), up to 6 in all. The AI reads them together;
   what it reads on a label (model, serial number, power) is shown under „Citit din poze”, and all the photos stay with it. */
const MORE_PHOTOS = 5;
const pendBlobs = p => [p.blob, ...(p.more || []).map(m => m.blob)].filter(Boolean);
function aiFactsFrom(r) { const f = r?.extra?.facts || []; if (r?.extra) delete r.extra.facts; return f; }
const mergeFacts = (...lists) => lists.flat().filter(f => f?.k && f?.v).reduce((o, f) => o.length < 8 && !o.some(x => norm(x.k) === norm(f.k)) ? [...o, { k: f.k, v: f.v }] : o, []);
/* the AI's answer for a thing on the form: what is still empty, and what the AI itself wrote before (with more photos it
   can say it better: the model, the size); what was typed or tapped stays */
const AI_TEXT = ['name', 'description', 'set', 'size', 'expires', 'tags', 'category'];
function fillEmpty(p, r) {
  const lf = aiFactsFrom(r); (p.more || []).forEach(m => { m.seen = true; });   // read together with the first
  for (const k of AI_TEXT) if (r[k] && (!p[k] || (p.byAi?.[k] != null && p[k] === p.byAi[k]))) { p[k] = r[k]; (p.byAi ||= {})[k] = r[k]; }
  if (!p.ean && r.ean) p.ean = r.ean;
  if (r.kind && (!p.kind || p.kind === r.kind)) { p.kind = r.kind; p.extra = { ...(r.extra || {}), ...(p.extra || {}) }; }
  if (r.same_id && !p.same_id) p.same_id = r.same_id;
  if (r.like_ids?.length && !p.like_ids?.length) p.like_ids = r.like_ids;   // 1.5.16: the same kind of thing kept already
  // 1.5.16: the pieces in the photo (3 batteries → 3), unless typed; a medicine counts its boxes on its own form
  if (r.qty > 1 && !['medicament', 'roti', 'act'].includes(p.kind || r.kind) && (!(+p.qty > 1) || +p.qty === p.byAi?.qty)) { p.qty = r.qty; (p.byAi ||= {}).qty = r.qty; }
  if (r.several && !p.several && !(p.more || []).length) p.several = r.several;
  if (r.new_box && !p.new_box) p.new_box = r.new_box;
  if (!p.target && r.suggestions?.length) { p.suggestions = r.suggestions; p.ai_top = r.suggestions[0].location_id; }
  if (!p.target) directPlace(p);
  if (!(p.ask || []).length && r.ask?.length) p.ask = r.ask;
  // read on a label: a value the AI gave before and nobody changed takes the newer reading (GSR 18V → GSR 18V-55)
  const seen = p.factsByAi ||= {}, now = k => lf.find(f => norm(f.k) === norm(k));
  p.labelFacts = mergeFacts((p.labelFacts || []).map(f => now(f.k) && seen[norm(f.k)] === f.v ? { k: f.k, v: now(f.k).v } : f), lf);
  for (const f of p.labelFacts) if (now(f.k)?.v === f.v) seen[norm(f.k)] = f.v;
}
// 1.5.16: more of what is kept already (the same batteries): its count adds up, no second row
function joinBtn(p) {
  const x = itemOf(p.same_id), l = x && loc(x.location_id); if (!l || p.loading || !joinable({ ...p, extra: p.extra || {} }, x)) return '';
  return `<button class="btn" data-act="p-join">${I.plus} Adun la el: ×${(+x.qty || 0) + (+p.qty || 1)} în ${esc(placeShort(l))}</button>`;
}
async function joinPending(x, n, lid) {
  const had = +x.qty || 0;
  await enqueue({ t: 'patch', id: x.id, data: { qty: had + n } }, () => {});
  S.pending = null; touchRecent(lid); location.hash = '#item/' + x.id;
  toastAction(`Adunat: ×${had + n} în ${placeTitle(loc(lid))}`, 'Anulează', async () => { await enqueue({ t: 'patch', id: x.id, data: { qty: had } }); toast('Am pus la loc numărul'); });
}
// the same kind of thing already in the place chosen for a new one: the AI's, or one with the same name
const joinHere = (data, lid, p) => S.items.find(x => String(x.location_id) === String(lid) && !String(x.id).startsWith('tmp-') && !dropOf(x.id)
  && !(p.sameSeen && String(x.id) === String(p.same_id))
  && (String(x.id) === String(p.same_id) || (p.like_ids || []).map(String).includes(String(x.id)) || (norm(x.name) === norm(data.name) && data.name !== 'Obiect fără nume'))
  && joinable(data, x));
// what was typed on the form stays when it is drawn again
function keepPending(p) {
  if (!$('#p-name')) return;
  Object.assign(p.extra ||= {}, readKind('p')); Object.assign(p, readCommon('p'));
  p.name = $('#p-name').value.trim();
  for (const [k, sel] of [['description', '#p-desc'], ['set', '#p-set'], ['note', '#p-note']]) if ($(sel)) p[k] = $(sel).value.trim();   // a medicine's short form has fewer
  if ($('#p-qty')) p.qty = +$('#p-qty').value || 1;
  if ($('#view [data-fact]')) p.labelFacts = readFacts();
}
async function addMorePhoto() {
  const p = S.pending; if (!p || p.loading) return;
  if (!p.blob) return addPendingPhoto();
  const act = p.kind === 'act';
  const blob = await camera('photo', act ? 'Încă o pagină a actului' : 'Încă o poză a lui: eticheta, plăcuța cu date sau spatele', { hi: act }); if (!blob || blob === 'skip' || S.pending !== p) return;
  keepPending(p);
  (p.more ||= []).push({ blob, thumbUrl: await blobToDataUrl(await shrink(blob, 480, 0.7)) });
  if (!online()) { render(); return; }
  p.loading = true; p.error = ''; p.retry = false; render();
  try { const r = await aiIdentify(pendBlobs(p)); if (S.pending === p) fillEmpty(p, r); }
  catch (e) { if (S.pending === p) aiFailed(p, e, ''); }
  p.loading = false; if (location.hash === '#new') render();
}
const morePhotos = p => {
  const n = (p.more || []).length;
  return `<div class="pmore">${(p.more || []).map((m, i) => `<span class="pm"><img src="${esc(m.thumbUrl)}" alt=""><button class="pm-x" data-act="p-more-del" data-i="${i}" aria-label="Scoate poza">×</button></span>`).join('')}
    ${n < MORE_PHOTOS ? `<button class="pm-add" data-act="p-more">${I.cam}<span>+ Poză</span></button>` : ''}
    ${n ? '' : `<span class="muted small grow">Eticheta, plăcuța cu date sau spatele: AI-ul le citește pe toate.</span>`}</div>`;
};
/* 1.5.5: the AI would make a new box in a drawer, on a shelf, in a cupboard: that place itself is offered as well („Direct aici”),
   first when nothing else fits. A new box is a real box with its own label; it is made only when it is chosen. */
function directPlace(p) {
  const par = p?.new_box && loc(p.new_box.parent_id);
  if (!par || par.kind === 'site' || par.full) return;
  const sg = p.suggestions ||= [];
  if (!sg.some(s => String(s.location_id) === String(par.id))) sg.push({ location_id: par.id, reason: 'Direct aici, fără cutie nouă' });
}
function newBoxCard(nb) {
  const par = loc(nb.parent_id), pid = par ? par.id : S.site;
  const sub = [par ? 'în ' + placeTitle(par) : '', pid ? `o cutie adevărată, cu eticheta ${nextCode(pid)}` : 'o cutie adevărată, cu etichetă'].filter(Boolean).join(' · ');
  return `<button class="card" data-act="p-newbox"><div class="thumb">+</div><div class="col grow" style="gap:2px"><b>Într-o cutie nouă: ${esc(nb.theme)}</b><span class="muted small">${esc(sub)}</span>${nb.reason ? `<span class="muted small">${esc(nb.reason)}</span>` : ''}</div></button>`;
}
// a new set of wheels: on the car, or where the car's other wheels are kept
function tireSuggest(c) {
  // a set is already on the car: the new one most likely waits in storage, next to the others
  const sets = tireSets(c || {}), onCar = !!c && sets.some(t => String(t.location_id) === String(c.id)), out = [];
  sets.forEach(t => { if (t.location_id && String(t.location_id) !== String(c?.id) && !out.some(o => String(o.location_id) === String(t.location_id))) out.push({ location_id: t.location_id, reason: 'Acolo stau celelalte roți' }); });
  if (c) out[onCar ? 'push' : 'unshift']({ location_id: c.id, reason: onCar ? 'Pe mașină, în locul celor de acum' : 'Sunt pe mașină acum' });
  return out;
}
// a car has one set on it: the sets that show as mounted, beyond one, are asked about (which one is on, where the others are)
const mountedSets = c => c ? tireSets(c).filter(t => String(t.location_id) === String(c.id)) : [];
const setNames = ts => ts.map(t => '„' + t.name + '”').join(', ');
// a photo added on the form of something typed by hand: the AI fills only what is still empty
async function addPendingPhoto() {
  const p = S.pending; if (!p) return;
  const blob = await camera('photo', p.kind === 'roti' ? 'Fotografiază o roată, cu flancul la vedere' : 'Fotografiază obiectul'); if (!blob || blob === 'skip' || S.pending !== p) return;
  Object.assign(p.extra ||= {}, readKind('p')); Object.assign(p, readCommon('p'));
  p.blob = blob; p.thumbUrl = await blobToDataUrl(await shrink(blob, 480, 0.7));
  if (!online()) { render(); return; }
  p.loading = true; render();
  try {
    const r = await aiIdentify(blob), lf = aiFactsFrom(r); p.labelFacts = mergeFacts(p.labelFacts || [], lf);
    for (const k of ['name', 'description', 'size', 'expires', 'tags']) if (!p[k] && r[k]) p[k] = r[k];
    if (r.kind && (!p.kind || p.kind === r.kind)) { p.kind = r.kind; p.extra = { ...(r.extra || {}), ...p.extra }; }
    if (!p.target && !p.manual) { p.suggestions = r.suggestions || p.suggestions; p.ai_top = r.suggestions?.[0]?.location_id || null; }
  } catch (e) { if (S.pending === p) aiFailed(p, e, ''); }
  p.loading = false; if (location.hash === '#new') render();
}
function offlineSuggest() {
  // without AI: places in the current location, most recently used first
  const pool = S.locations.filter(l => l.kind !== 'site' && !l.full && (!S.site || String(siteOf(l.id)?.id) === String(S.site)));
  const rank = l => { const i = S.recent.findIndex(x => String(x) === String(l.id)); return i < 0 ? 99 : i; };
  S.pending.suggestions = pool.sort((a, b) => rank(a) - rank(b)).slice(0, 3).map(l => ({ location_id: l.id, reason: 'Folosită recent aici' }));
}
async function savePending() {
  const p = S.pending;
  if (p.nb_pick && !p.target && p.new_box) {   // 1.5.5: the new box the AI proposed, chosen: made only now
    const nb = p.new_box, parent = loc(nb.parent_id) ? nb.parent_id : (S.site || await askSite()); if (!parent) return;
    p.target = await createBox({ theme: nb.theme, size: nb.size || 'M', parent_id: parent }); p.nb_pick = false;
  }
  let target = p.target || p.suggestions?.[0]?.location_id; if (!target) return;
  Object.assign(p.extra ||= {}, readKind('p')); Object.assign(p, readCommon('p'));
  const facts = mergeFacts(askFacts(p), $('#view [data-fact]') ? readFacts() : p.labelFacts || []); if (facts.length) p.extra.facts = facts; else delete p.extra.facts;
  if (p.kind === 'aliment' && !p.extra.made) p.extra.made = todayIso();   // 1.5.8: „Pus pe”: the day it is added
  const season = { vara: 'de vară', iarna: 'de iarnă', all: 'pentru toate anotimpurile' }[p.extra?.season];
  p.name = $('#p-name').value.trim();   // kept if a question below goes back to the form
  const name = p.name || (p.kind === 'roti' ? ['Roți', season, p.size].filter(Boolean).join(' ') : 'Obiect fără nume');
  let qty = +($('#p-qty')?.value) || 1, expires = p.expires || '';
  if (p.kind === 'medicament' && p.packs) {   // 1.5.3: the boxes, as typed
    const pd = packsData({ extra: p.extra, expires }, pendPacks(p).map(cleanPack));
    p.extra = pd.extra; qty = Math.max(1, pd.qty); expires = pd.expires;
  }
  const data = { client_id: uid(), name, description: ($('#p-desc')?.value || '').trim(), qty, tags: p.tags || '', set_name: ($('#p-set')?.value || '').trim(), location_id: target,
    kind: p.kind || '', extra: p.extra || {}, cond: p.cond || '', cond_note: p.cond_note || '', owner: p.owner || '', size: p.size || '', expires,
    note: ($('#p-note')?.value || '').trim(), ean: String(p.ean || '').replace(/\D/g, ''), ...(p.product_photo === false ? { product_photo: false } : {}),
    ...((p.more || []).some(m => !m.seen) ? { read: 1 } : {}) };   // 1.5.10: a photo taken without signal: the server's AI reads them all
  if (p.ai_top) data.suggested_location_id = p.ai_top;
  const done = async lid => {
    data.location_id = lid;
    const x = joinHere(data, lid, p);   // 1.5.16: the same thing is already there: one row with all of them, if he wants
    if (x) {
      const had = +x.qty || 0, c = await choose(`În ${placeShort(loc(lid))} ai deja „${x.name}”${had > 1 ? ' ×' + had : ''}.`,
        [['add', `Adun: ×${had + data.qty} în total`], ['apart', 'Rând separat']]); if (c == null) return;
      if (c === 'add') return joinPending(x, data.qty, lid);
    }
    await enqueue({ t: 'item', data, blob: p.blob, more: (p.more || []).map(m => m.blob), moreThumbs: (p.more || []).map(m => m.thumbUrl), thumbUrl: p.thumbUrl });
    const L = loc(lid); touchRecent(lid); S.pending = null; toast(`Salvat în ${L?.kind === 'zone' ? pathOf(lid) : L?.kind === 'site' ? L.name : L?.code || L?.name}`);
    location.hash = '#loc/' + lid;
  };
  // 1.4.1: a second set of wheels put on a car that already has one: which of them is on it now
  const car = p.kind === 'roti' && loc(data.extra?.car), on = car && String(target) === String(car.id) ? mountedSets(car) : [];
  if (on.length) {
    const a = await choose(`Pe ${car.name} sunt deja ${setNames(on)}. Care roți sunt montate acum?`,
      [['new', `„${name}”: pe celelalte le-am dat jos`], ['old', `Cele de acum: „${name}” stau depozitate`]]); if (!a) return;
    if (a === 'old') return openPicker({ back: '#new', title: `Unde stau „${name}”?`, allowSite: true, exclude: [car.id], onOk: lid => done(lid) });
    return openPicker({ back: '#new', title: `Unde stau acum ${setNames(on)}?`, allowSite: true, exclude: [car.id], onOk: async lid => {
      for (const t of on) await enqueue({ t: 'patch', id: t.id, data: { location_id: lid } }, () => {});
      await done(car.id);
    } });
  }
  await done(target);
}
function openPicker(opts) { S.picker = { sel: null, ...opts }; location.hash = '#pick'; render(); }
/* a cupboard, a box or a folder moves with everything in it (it is a tree); then the form opens with the new place
   filled in, to give it another name there and say where exactly it stands */
function movePlace(id) {
  const l = loc(id); if (!l) return;
  openPicker({ back: '#loc/' + id, title: `Unde muți ${kindArt(l)} „${placeTitle(l)}”?`, containersOnly: true, allowSite: true, exclude: [id, ...descOf(id).map(x => x.id)],
    onOk: pid => {
      if (String(pid) === String(id)) return;
      const same = String(pid) === String(l.parent_id);
      S.placeDraft = { ...draftOf(l), ...(same ? {} : { parent_id: pid, level: '', pos: '', spot: '', moving: true, moved_from: l.parent_id }), back: '#loc/' + id };
      location.hash = '#place/' + id;
    } });
}
async function createBox({ theme, size = 'M', parent_id = null, code = null }) {
  const tmp = 'tmp-' + uid();
  await enqueue({ t: 'loc', data: { tmp_id: tmp, kind: 'box', name: theme, theme, size, parent_id, code: code || nextCode(parent_id) } });
  return tmp;
}
const askSite = () => choose('În ce locație stă cutia nouă?', sites().map(s => [s.id, s.name]));
// 1.5.6: counted from the server's next number too, which also knows the bin and the places of others this phone does not see
function nextCode(parentId) {
  const p = (siteOf(parentId) || {}).code || 'X'; let n = (S.nextCodes?.[p.toUpperCase()] || 1) - 1;
  S.locations.forEach(l => { const m = (l.code || '').match(new RegExp('^' + p + '-(\\d+)$')); if (m) n = Math.max(n, +m[1]); });
  return `${p}-${String(n + 1).padStart(2, '0')}`;
}
/* QR or typed code → a place. A pre-printed label that is not used yet becomes a new box: the form opens
   with the code filled in, and `after` gets the new box once it is saved. */
// 1.5: the code on any label: INV:C-01, a Home Assistant tag link (…/tag/inv-C-01), an address of the app (…/cod/C-01) or C-01
function codeOf(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/\/tag\/inv-([A-Za-z]{1,3}-\d{1,4}|LAS)\/?$/i) || s.match(/[/#]cod\/([A-Za-z]{1,3}-\d{1,4}|LAS)\/?$/i) || s.match(/^(?:INV:)?([A-Za-z]{1,3}-\d{1,4}|LAS)$/i);   // 1.5.15: LAS = „Las un lucru”
  return m ? m[1].toUpperCase() : null;
}
async function scanCode(after, raw) {
  const code = raw ?? await camera('qr', 'Îndreaptă camera spre eticheta QR'); if (!code) return null;
  const c = codeOf(code) || code.replace(/^INV:/i, '').trim().toUpperCase();
  if (c === 'LAS') { openDrop(); return null; }   // 1.5.15: the label „Las un lucru”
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
const SCAN_MSG = { box: 'Fotografiază cutia deschisă sau prin capac', bag: 'Deschide plasa și fotografiază ce e în ea', case: 'Deschide husa și fotografiază ce e în ea, întins',
  drawer: 'Deschide sertarul și fotografiază-l de sus', shelf: 'Fotografiază raftul, să se vadă tot ce e pe el', cupboard: 'Deschide dulapul și fotografiază-l tot', door: 'Deschide ușa și fotografiază tot ce e în spatele ei', vitrine: 'Fotografiază vitrina, să se vadă tot ce e în ea',
  folder: 'Fotografiază actele din dosar, desfăcute' };
const scanMsg = l => SCAN_MSG[formOf(l) || l?.kind] || 'Fotografiază locul, să se vadă lucrurile';
async function startFrames(locationId, mode) {
  const shots = mode === 'film' ? await camera('frames', 'Apasă butonul și mergi încet de-a lungul raftului, cu etichetele la vedere') : [await camera('photo', scanMsg(loc(locationId)))];
  if (!shots || !shots.length || !shots[0]) return;
  const blobs = await Promise.all(shots.map(f => shrink(f, 1024, 0.75)));
  const single = !!locationId;
  S.scan = { mode: single ? 'box' : 'shelf', boxes: single ? [{ location_id: locationId, seen: [], unseen: [], new: [], gone: {} }] : [], unassigned: [], unassignedLoc: null, loading: online(), blobs, loc: locationId };
  location.hash = '#scanres'; render();
  if (!online()) {
    S.scan.error = 'Fără semnal: AI-ul nu poate citi acum. Scrie tu ce e nou, sau încearcă din nou când ai net.';
    if (!single) S.scan.unassigned = [{ name: '', qty: 1, on: true }];
    render(); return;
  }
  await readScan(S.scan);
}
async function readScan(sc) {
  try {
    const r = await aiScan(sc.blobs, sc.loc); if (S.scan !== sc) return;
    sc.boxes = r.boxes.map(b => ({ ...b, new: b.new.map(x => ({ ...x, on: true })), gone: {} }));
    sc.unassigned = r.unassigned.map(x => ({ ...x, on: true }));
    if (!sc.boxes.length && !sc.unassigned.length) sc.error = 'N-am putut citi nimic. Încearcă mai aproape, cu etichetele la vedere.';
  } catch (e) {
    if (S.scan !== sc) return;
    aiFailed(sc, e, ''); if (!e.status) sc.error = 'Fără semnal: AI-ul nu poate citi acum. Scrie tu ce e nou, sau încearcă din nou când ai net.';
    if (sc.mode === 'box' && !sc.boxes.length) sc.boxes = [{ location_id: sc.loc, seen: [], unseen: [], new: [], gone: {} }];
  }
  sc.loading = false; if (location.hash === '#scanres') render();
}
async function retryScan() {
  const sc = S.scan; if (!sc?.blobs || sc.loading) return;
  sc.loading = true; sc.error = ''; sc.retry = false; render();
  await readScan(sc);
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
// a pile: first what happens to it; the AI already looks at the photo while you choose
const TRIAGE_MODES = [['here', 'Rămân unde sunt: doar le notez', 'Rămân pe loc'], ['ai', 'Le rearanjez: spune-mi tu unde merge fiecare și ce fac cu el', 'Decide AI\u2011ul'],
  ['me', 'Aleg eu locul', 'Aleg eu']];
function applyTriageMode(t) {
  for (const x of t.items) {
    if (x.picked) { x.location_id = x.picked; x.new_box = null; continue; }
    if (t.mode === 'ai') { x.location_id = x.ai_location_id || null; x.new_box = x.location_id ? null : x.ai_new_box ?? null; }
    else { x.location_id = t.mode === 'here' ? t.here || null : null; x.new_box = null; }
  }
}
const pickHere = t => openPicker({ back: '#triage', title: 'Unde sunt acum lucrurile din poză?', allowSite: true, onOk: lid => { t.here = lid; applyTriageMode(t); location.hash = '#triage'; } });
async function startTriage(here) {
  const l = here && loc(here);
  const blob = await camera('photo', l ? `Fotografiază lucrurile din ${placeTitle(l)}, să se vadă fiecare` : 'Fotografiază toată grămada, să se vadă fiecare lucru'); if (!blob) return;
  return pileFrom(blob, l ? l.id : null);
}
/* here: the place chosen before the photo; its things are noted there, each on its own, without asking what to do with them.
   Each thing gets the part of the photo where the AI saw it. */
async function pileFrom(blob, here, started) {
  const big = shrink(blob, 1600, 0.85);
  const job = online() ? big.then(b => aiTriage([b])).then(r => ({ r }), e => ({ e })) : null;
  const mode = here ? 'here' : await choose('Ce faci cu lucrurile din poză?', TRIAGE_MODES.map(([v, l]) => [v, l])); if (!mode) return;
  const thumbUrl = await blobToDataUrl(await shrink(blob, 720, 0.7));
  started?.();   // the thing's form is left only now, right before the pile opens
  const t = S.triage = { mode, thumbUrl, items: [], new_boxes: [], loading: !!job, here: here || null, big, back: here ? '#loc/' + here : '#' };
  if (mode === 'here' && !t.here) pickHere(t); else { location.hash = '#triage'; render(); }
  if (!job) {
    t.error = 'Fără semnal, AI-ul nu poate recunoaște lucrurile. Scrie-le tu mai jos, sau fă poza din nou când ai net.';
    t.items = [{ name: '', qty: 1, on: true }]; applyTriageMode(t); if (location.hash === '#triage') render(); return;
  }
  const { r, e } = await job; if (S.triage !== t) return;
  triageRead(t, r, e);
}
function triageRead(t, r, e) {
  if (e) aiFailed(t, e, 'Între timp poți scrie tu lucrurile cu „+ Adaug eu ceva”.');
  else {   // what was typed meanwhile stays, after what the AI saw
    const typed = t.items.filter(x => x.name.trim());
    t.items = [...r.items.map(x => ({ ...x, on: true, ai_location_id: x.location_id, ai_new_box: x.new_box })), ...typed];
    t.new_boxes = r.new_boxes; applyTriageMode(t);
    if (!t.items.length) t.error = 'N-am recunoscut nimic. Încearcă o poză mai de aproape, cu lucrurile întinse pe masă.';
    triageThumbs(t);
  }
  t.loading = false; if (location.hash === '#triage') render();
}
// the small photo of each thing, on its row: so that one can see what the AI meant by each name
async function triageThumbs(t) {
  try {
    const img = await loadImg(await t.big);
    for (const x of t.items) if (x.box && !x.thumb) x.thumb = await blobToDataUrl(await cropBox(img, x.box, 160, 0.7));
  } catch { return; }
  if (S.triage === t && location.hash === '#triage') render();
}
async function retryTriage() {
  const t = S.triage; if (!t?.big || t.loading) return;
  t.loading = true; t.error = ''; t.retry = false; render();
  let r, e; try { r = await aiTriage([await t.big]); } catch (x) { e = x; }
  if (S.triage === t) triageRead(t, r, e);
}
async function saveTriage() {
  const t = S.triage; const chosen = t.items.filter(x => x.on && x.name.trim());
  if (chosen.some(x => !x.location_id && x.new_box == null)) return toast('Mai alege locul pentru ce e la „Încă fără loc”');
  const made = {};
  for (const x of chosen) {
    if (!x.location_id) {
      const nb = t.new_boxes.find(b => String(b.key) === String(x.new_box)) || { theme: 'Diverse', size: 'M', parent_id: S.site };
      if (!made[x.new_box]) made[x.new_box] = await createBox({ theme: nb.theme, size: nb.size || 'M', parent_id: nb.parent_id || S.site });
      x.location_id = made[x.new_box];
    }
  }
  // what is already in the inventory is moved (or left), not added twice
  const fresh = []; let moved = 0, same = 0;
  for (const x of chosen) {
    const k = x.known_id && itemOf(x.known_id);
    if (!k) { fresh.push(x); continue; }
    if (String(k.location_id) !== String(x.location_id)) { await enqueue({ t: 'patch', id: k.id, data: { location_id: x.location_id, out_note: '' } }, () => {}); moved++; }
    else { if (k.out_note) await enqueue({ t: 'patch', id: k.id, data: { out_note: '' } }, () => {}); same++; }
  }
  const row = x => ({ client_id: uid(), name: x.name.trim(), qty: x.qty || 1, tags: x.tags || '', set_name: x.set || '', location_id: x.location_id,
    suggested_location_id: t.mode === 'ai' && x.ai_location_id ? x.ai_location_id : undefined,
    kind: x.kind || '', extra: x.extra || {}, size: x.size || '', expires: x.expires || '' });
  let img = null; try { img = t.big && await loadImg(await t.big); } catch { }
  if (!img) { if (fresh.length) await enqueue({ t: 'bulk', data: { items: fresh.map(row) } }, () => {}); }
  else for (const x of fresh) {   // 1.5.11: each thing with the part of the photo where it is; one the AI did not mark gets the whole photo
    const blob = x.box ? await cropBox(img, x.box) : await t.big;
    await enqueue({ t: 'item', data: { ...row(x), ...(x.box ? {} : { pile: 1 }) }, blob, thumbUrl: await blobToDataUrl(await shrink(blob, 480, 0.7)) }, () => {});
  }
  const boxes = new Set(chosen.map(x => String(x.location_id)));
  S.triage = null;
  toast([fresh.length && `Am adăugat ${fresh.length}`, moved && `am mutat ${moved}`, same && `${same} erau deja la locul lor`].filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase())
    + ` (${boxes.size} ${boxes.size === 1 ? 'loc' : 'locuri'})`, 5000);
  location.hash = boxes.size === 1 ? '#loc/' + [...boxes][0] : '#places'; render();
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
// „Unde îi e locul?”: a photo (or a short film from all sides) of a thing; the AI says if it is in the inventory
// and where, or where it should go
async function findByPhoto() {
  if (!online()) return toast('Căutarea după poză merge doar cu semnal');
  let shots = await camera('photo', 'Fotografiază lucrul: îți spun ce e și unde îi e locul', { skip: 'Filmez din mai multe părți' }); if (!shots) return;
  if (shots === 'skip') { shots = await camera('frames', 'Apasă și rotește încet lucrul (sau mergi în jurul lui). Apasă iar ca să oprești.'); if (!shots?.length) return; }
  else shots = [shots];
  const pick = shots.length > 6 ? [0, 1, 2, 3, 4, 5].map(k => shots[Math.round(k * (shots.length - 1) / 5)]) : shots;
  const wait = toast('Mă uit…', 30000);
  try {
    const fd = new FormData(); for (const [k, b] of pick.entries()) fd.append('photos', await shrink(b, 1024), `p${k}.jpg`);
    const r = await api('api/ai/search-photo', { method: 'POST', body: fd });
    S.photoHits = { name: r.name, belongs_to: r.belongs_to || '', terms: [r.name, r.belongs_to, ...(r.terms || [])].filter(Boolean), ids: r.related_ids || [],
      same_id: r.same_id || null, place_id: r.place_id || null, reason: r.reason || '', blob: pick[0], thumbUrl: await blobToDataUrl(await shrink(pick[0], 480, 0.7)) };
    S.q = ''; if (location.hash) location.hash = ''; wait.remove(); render();
  } catch (e) { wait.remove(); toast(e.message); }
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
const PLACE_FILL = new Set(['cutia', 'cutie', 'plasa', 'sacul', 'sac', 'husa', 'geanta', 'dosarul', 'dosar', 'biblioraftul', 'mapa', 'raftul', 'raft', 'polita', 'etajera', 'dulapul', 'dulap', 'sertarul', 'sertar', 'nivelul', 'nivel', 'zona', 'camera',
  'in', 'din', 'de', 'la', 'pe', 'cu', 'si', 'al', 'a', 'ale', 'lui', 'mea', 'meu', 'acolo', 'aici', 'nr', 'numarul']);
const vnorm = s => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
const PLACE_IN = /\s(?:in|la|pe|din)\s(?:cutia|cutie|plasa|sacul|husa|geanta|dosarul|biblioraftul|mapa|raftul|raft|polita|etajera|dulapul|dulap|sertarul|sertar|nivelul|zona)(?=\s|$)/;
const num = w => /^\d{1,3}$/.test(w) ? +w : NUMW[w];
// a shelf, drawer or level said by its number: „raftul 3”, „raftul al treilea”, „al 3-lea raft”, „primul sertar”, „sertarul de sus”
const ORDW = { primul: 1, prima: 1, intaiul: 1, doilea: 2, doua: 2, treilea: 3, treia: 3, patrulea: 4, patra: 4, cincilea: 5, cincea: 5, saselea: 6, sasea: 6,
  saptelea: 7, saptea: 7, optulea: 8, opta: 8, noualea: 9, zecelea: 10, zecea: 10 };
const SUBN = '(raftul|raft|polita|etajera|sertarul|sertar|nivelul|nivel)';
const toN = w => /^\d{1,2}$/.test(w) ? +w : ORDW[w] || NUMW[w];
function subRef(t) {
  const words = [...Object.keys(ORDW), ...Object.keys(NUMW).filter(w => !['o', 'un', 'una', 'unu'].includes(w))].join('|');
  const pats = [
    [new RegExp(`(?:^|\\s)${SUBN}\\s(?:nr\\s|numarul\\s)?(?:(?:al|a)\\s)?(\\d{1,2}|${words})(?:\\s(?:lea|a))?(?=\\s|$)`), m => ({ noun: m[1], n: toN(m[2]) })],
    [new RegExp(`(?:^|\\s)(?:(?:al|a)\\s(\\d{1,2})\\s(?:lea|a)|(?:(?:al|a)\\s)?(${Object.keys(ORDW).join('|')}))\\s${SUBN}(?=\\s|$)`), m => ({ noun: m[3], n: toN(m[1] || m[2]) })],
    [new RegExp(`(?:^|\\s)${SUBN}\\s(?:de\\s(sus|jos)|din\\s(mijloc))(?=\\s|$)`), m => ({ noun: m[1], end: m[2] || m[3] })],
    [new RegExp(`(?:^|\\s)(?:ultimul|ultima)\\s${SUBN}(?=\\s|$)`), m => ({ noun: m[1], end: 'ultim' })],
  ];
  for (const [re, f] of pats) {
    const m = t.match(re); if (!m) continue;
    const r = f(m); if (r.n || r.end) return { ...r, drawer: r.noun.startsWith('sertar'), at: m.index, len: m[0].length };
  }
  return null;
}
// that shelf (or drawer) of a cupboard or rack
function findLevel(u, sr) {
  const ks = levelKids(u).filter(k => (k.kind === 'drawer') === sr.drawer); if (!ks.length) return null;
  if (sr.n) return ks.find(k => +k.level === sr.n) || null;
  const lv = ks.map(k => +k.level).sort((a, b) => a - b), top = orderOf(u) === 'top';
  const want = sr.end === 'sus' ? (top ? lv[0] : lv.at(-1)) : sr.end === 'jos' ? (top ? lv.at(-1) : lv[0]) : sr.end === 'ultim' ? lv.at(-1) : lv[Math.floor((lv.length - 1) / 2)];
  return ks.find(k => +k.level === want) || null;
}
const unitOf = l => !l ? null : isLevel(l) ? loc(l.parent_id) : UNIT_KINDS.includes(l.kind) ? l : null;
// "dulapul din living, în raftul al 3-lea" → that shelf; here: the place whose page is open
function resolvePlace(raw, here) {
  const t0 = vnorm(raw); if (!t0) return null;
  const ad = addrRef(t0); if (ad) return { loc: ad };
  const sr = subRef(t0);
  if (sr) {
    const rest = (t0.slice(0, sr.at) + ' ' + t0.slice(sr.at + sr.len)).trim();
    const r = rest.split(' ').some(w => w && !PLACE_FILL.has(w)) ? resolveBase(rest) : null;
    const unit = r?.loc ? unitOf(r.loc) : !r && here ? unitOf(loc(here)) : null;
    if (unit) { const k = findLevel(unit, sr); return k ? { loc: k } : { candidates: [...stackOf(unit), unit], site: r?.site }; }
    // the shelf 3 of whichever cupboard has one (among those named, or anywhere here)
    const pool = r?.candidates ? r.candidates.map(unitOf).filter(Boolean)
      : r ? [] : S.locations.filter(u => UNIT_KINDS.includes(u.kind) && !isLevel(u) && (!S.site || String(siteOf(u.id)?.id) === String(S.site)));
    const hits = [...new Set(pool)].map(u => findLevel(u, sr)).filter(Boolean);
    if (hits.length === 1) return { loc: hits[0] };
    if (hits.length) return { candidates: hits, site: r?.site };
  }
  return resolveBase(t0);
}
// 1.5.8: an address on a lettered rack, said or typed: „A-2-3”, „raftul b 1 4”, „a doi trei”, „a 1 s 2” (a drawer), „raftul a 3”
function addrRef(t) {
  const n = `\\d{1,2}|${Object.keys(NUMW).join('|')}`;
  const m = t.match(new RegExp(`(?:^|\\s)([a-z])\\s?(${n})\\s(${n}|s\\s?(?:${n}))(?=\\s|$)`)) || t.match(new RegExp(`(?:^|\\s)raftul\\s([a-z])\\s?(${n})(?=\\s|$)`));
  if (!m) return null;
  const part = w => { if (w == null) return null; const d = w.match(/^s\s?(.+)$/); return d ? (num(d[1]) ? 'S' + num(d[1]) : undefined) : num(w); };
  const ps = [part(m[2]), part(m[3])]; if (ps.includes(undefined)) return null;
  const a = [m[1].toUpperCase(), ...ps].filter(x => x != null).join('-'), st = loc(S.site);
  const hits = S.locations.filter(x => LEVEL_KINDS.includes(x.kind) && addrOf(x) === a);
  return hits.find(x => st && String(siteOf(x.id)?.id) === String(st.id)) || (hits.length === 1 ? hits[0] : null);
}
function resolveBase(t) {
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
// „bateriile sunt în dulapul din living”, „cortul e la hală”, „le-am pus în sertarul 2”: a thing and where it is
const STATE_RE = /^(.+?)\s(?:sunt|e|este|stau|sta|se afla|(?:le|l|i|il|o)[- ]?am(?: pus)?|am pus)\s(?=(?:in|la|pe)\s)/;
const HAVE_RE = /^am\s+(?=\S)/;   // „am bateriile în dulapul din living”
const WHAT_IN_RE = /^ce (?:e|este|am|avem|mai am|sunt|se afla) (?:in|la|pe)\s/;   // „ce e în cutia K-03?” → that place
const QWORDS = new Set(['ce', 'cine', 'care', 'unde', 'cat', 'cate', 'cati', 'cand']);
// the place part after the last "în / la / pe / din" that names a known place
async function placeThings(rest, o) {
  const nr = norm(rest);
  // Which "în / la / pe / din" splits what from where: the last one after which a known place follows,
  // unless what is left before it ends like a place ("maus în cutia de | la hală"). So "cablu de la imprimantă
  // în cutia H-03" keeps its name, and "două cabluri în cutia cu electronice de la hală" finds the box.
  for (const m of [...nr.matchAll(/\s(?:in|la|pe|din)\s/g)].reverse()) {
    const before = vnorm(nr.slice(0, m.index));
    if (PLACE_FILL.has(before.split(' ').pop()) || PLACE_IN.test(' ' + before)) continue;
    const r = resolvePlace(rest.slice(m.index + m[0].length)); const th = parseThings(rest.slice(0, m.index));
    if (!r || !th.length) continue;
    if (r.loc) { await saveThings(th, r.loc.id, o); return true; }
    pickFor(th, r.site, r.candidates, o); return true;
  }
  return false;
}
async function doVoice(text, here) {
  const t = text.trim(); if (!t) return;
  if (here) {
    // on a cupboard's page: „bateriile în raftul 3” goes on its shelf 3
    const body = t.replace(ADD_RE, ''), cut = (' ' + norm(body)).search(PLACE_IN);
    if (cut >= 0) { const r = resolvePlace(body.slice(cut), here); const th = parseThings(body.slice(0, cut)); if (r?.loc && th.length) return saveThings(th, r.loc.id); }
    const th = parseThings(body); return th.length ? saveThings(th, here) : toast('N-am înțeles ce pui');
  }
  const nt = norm(t);
  const w = nt.match(WHAT_IN_RE);
  if (w) { const r = resolvePlace(t.slice(w[0].length).replace(/[?!.]+$/, '')); if (r?.loc) { location.hash = '#loc/' + r.loc.id; return; } }
  const f = nt.match(FIND_RE);
  if (!f && !ADD_RE.test(nt)) {
    const st = nt.match(STATE_RE);
    if (st && !QWORDS.has(vnorm(st[1]).split(' ')[0])) { if (await placeThings(t.slice(0, st[1].length) + ' ' + t.slice(st[0].length), { statement: true })) return; }
    else if (HAVE_RE.test(nt)) { if (await placeThings(t.slice(nt.match(HAVE_RE)[0].length), { statement: true })) return; }
  }
  if (f || !ADD_RE.test(nt)) { S.q = t.slice(f ? f[0].length : 0).replace(/[?!.]+$/, ''); S.photoHits = null; if (location.hash) location.hash = ''; render(); return; }
  const rest = t.slice(nt.match(ADD_RE)[0].length);
  if (await placeThings(rest, {})) return;
  // no known place: still cut at "în cutia / în dulapul …", so the name stays clean, and ask where
  const cut = (' ' + norm(rest)).search(PLACE_IN);
  const th = parseThings(cut >= 0 ? rest.slice(0, cut) : rest); if (!th.length) return toast('N-am înțeles ce adaugi');
  pickFor(th, null);
}
const thingsText = th => th.map(x => (x.qty > 1 ? x.qty + '× ' : '') + x.name).join(', ');
function pickFor(th, site, prefer, o) {
  if (site) { S.site = site.id; localStorage.setItem('site', JSON.stringify(S.site)); }
  openPicker({ back: '#', title: `Unde pui ${thingsText(th)}?`, allowSite: true, prefer: (prefer || []).map(l => String(l.id)), onOk: lid => saveThings(th, lid, o) });
}
// "Baterii" and "bateriile" are the same thing
const nameKey = s => vnorm(s).split(' ').filter(w => w && !FILL.has(w)).map(stem).join(' ');
async function saveThings(th, lid, o = {}) {
  const ids = [], moved = [], added = [];
  for (const x of th) {
    // said as a fact („bateriile sunt în…”) about something already in the inventory: it moved there
    const same = o.statement && S.items.find(i => nameKey(i.name) === nameKey(x.name) && String(i.location_id) !== String(lid));
    if (same) {
      const c = await choose(`„${same.name}” e deja în inventar${same.location_id ? ', în ' + pathOf(same.location_id) : ''}. Ce fac?`, [['move', `Îl mut în ${placeTitle(loc(lid))}`], ['add', 'E altul: îl adaug']]);
      if (c === null) continue;
      if (c === 'move') { await enqueue({ t: 'patch', id: same.id, data: { location_id: lid, out_note: '' } }); moved.push(same.name); continue; }
    }
    const cid = uid(); ids.push(cid); added.push(x); await enqueue({ t: 'item', data: { client_id: cid, name: x.name, qty: x.qty, tags: '', location_id: lid } });
  }
  if (!ids.length && !moved.length) return;
  touchRecent(lid);
  const l = loc(lid), st = siteOf(lid), par = l && loc(l.parent_id), inPar = par && par.kind !== 'site' ? ' din ' + placeTitle(par) : '';
  const at = [`${l?.code ? l.code + ' ' : ''}${placeTitle(l)}${inPar}`, posText(l)].filter(Boolean).join(', ') + (st && String(st.id) !== String(lid) ? ' (' + st.name + ')' : '');
  location.hash = '#loc/' + lid;
  if (!ids.length) return toast(`Am mutat ${moved.join(', ')} în ${at}`, 4000);
  toastAction(`Am pus ${thingsText(added)} în ${at}${moved.length ? `; am mutat ${moved.join(', ')}` : ''}`, 'Anulează', async () => {
    document.querySelectorAll('.voice.fu').forEach(x => x.remove());
    for (const cid of ids) await enqueue({ t: 'del', id: S.items.find(i => i.client_id === cid)?.id ?? 'tmp-' + cid, why: 'undo' });
    toast('Anulat');
  });
  followUp(ids);   // then: a photo? what condition? parts? something to remember?
}
// Questions in the app's own look (3D, dark, big buttons) instead of the browser's prompt()/confirm() boxes, which
// carry the server's address as their title. ask → the text, or null; sure → true/false; choose → a value, or null.
function sheetAsk({ q, text = '', value = null, ok = 'OK', no = 'Renunță', danger = false, num = false, choices = null, date = false, img = '', link = null, fills = null }) {
  return new Promise(res => {
    const wide = !!choices && choices.some(([, t]) => String(t).length > 22);   // long answers: one per row, full width
    const ov = document.createElement('div'); ov.className = 'voice ask'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', q);
    ov.innerHTML = `<form class="v-box">${img ? `<img class="ask-img" src="${esc(img)}" alt="" onerror="this.remove()">` : ''}${value === null ? `<b class="ask-q">${esc(q)}</b>` : `<label class="f"><b class="ask-q">${esc(q)}</b><input name="v" value="${esc(value)}" autocomplete="off"${num ? ' inputmode="decimal"' : ''}${date ? ' type="date"' : ''}></label>`}${text ? `<div class="ask-text">${esc(text)}</div>` : ''}${link ? `<a class="chip" href="${esc(link[0])}" target="_blank" rel="noopener noreferrer" style="align-self:flex-start;text-decoration:none">${esc(link[1])}</a>` : ''}
      ${fills && fills.length ? `<div class="chips">${fills.map(f => `<button type="button" class="chip" data-f="${esc(f)}">${esc(f)}</button>`).join('')}</div>` : ''}
      ${choices ? `<div class="${wide ? 'grid1' : 'grid2'}">${choices.map(([v, t], i) => `<button type="button" class="btn" data-c="${i}">${esc(t)}</button>`).join('')}</div>` : ''}
      ${no === null ? '' : `<div class="${wide ? 'grid1' : 'grid2'}"><button type="button" class="btn" data-c="no">${esc(no)}</button>${choices ? '' : `<button class="btn ${danger ? 'danger' : 'pri'}">${esc(ok)}</button>`}</div>`}</form>`;
    const end = v => { ov.remove(); removeEventListener('keydown', key, true); off(); res(v); };
    const off = onLeave(() => end(null));
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(null); } };
    ov.querySelector('form').onsubmit = e => { e.preventDefault(); if (!choices) end(value === null ? true : ov.querySelector('input').value); };
    ov.addEventListener('click', e => {
      const f = e.target.closest('[data-f]')?.dataset.f;
      if (f != null) { const i = ov.querySelector('input'); if (i) { i.value = f; i.focus(); } return; }
      const c = e.target.closest('[data-c]')?.dataset.c;
      if (e.target === ov || c === 'no') end(null); else if (c != null) end(choices[+c][0]);
    });
    addEventListener('keydown', key, true); document.body.append(ov);
    const i = ov.querySelector('input'); if (i) { i.focus(); i.select(); } else ov.querySelector('button:not([data-c=no])')?.focus();
  });
}
const ask = (q, value = '', o = {}) => sheetAsk({ q, value: String(value ?? ''), ...o });
const sure = (q, ok = 'Da', o = {}) => sheetAsk({ q, ok, ...o }).then(v => v === true);
const choose = (q, choices, text = '') => sheetAsk({ q, choices, text });
const info = (q, text) => sheetAsk({ q, text, choices: [['ok', 'Am înțeles']], no: null });
function toastAction(msg, label, fn, ms = 9000) {
  document.querySelectorAll('.toast').forEach(x => x.remove());   // the newest message, alone: not one over another
  const t = document.createElement('div'); t.className = 'toast act'; t.innerHTML = `<span>${esc(msg)}</span><button type="button">${esc(label)}</button>`;
  t.querySelector('button').onclick = () => { t.remove(); fn(); };
  document.body.append(t); setTimeout(() => t.remove(), ms);
}
// ---------------- 1.5: the bin („Anulează”), stars, loans, the same thing in several places, low stock ----------------
const binKey = () => uid().replace(/[^\w-]/g, '');
// a thing goes into the bin for 30 days; „Anulează” brings it back at once, also without signal
async function delItem(it, msg, draw) {
  const key = binKey(), copy = JSON.parse(JSON.stringify(it));
  // 1.7.7: its name in the message, and a word when another act with the same name stays (it may take its place in the list)
  const twin = it.kind === 'act' && S.items.some(i => i !== it && String(i.id) !== String(it.id) && i.kind === 'act' && norm(i.name) === norm(it.name));
  await fadeOut(it.id);
  await enqueue({ t: 'del', id: it.id, key }, draw);
  toastAction((msg || `Șters: „${shortName(it.name)}”. Stă 30 de zile în coșul de gunoi.`) + (twin ? ' Mai ai un act cu același nume: pe acela nu l-am atins.' : ''),
    'Anulează', async () => { await enqueue({ t: 'undo', key, copy }); toast('Pus la loc'); });
}
// several at once (acts picked in a folder, the copies of an act): one message, one „Anulează” for all
async function delMany(items, msg) {
  const keys = [];
  await fadeOut(items.map(i => i.id));
  for (const it of items) { const key = binKey(); keys.push({ key, copy: JSON.parse(JSON.stringify(it)) }); await enqueue({ t: 'del', id: it.id, key }, () => { }); }
  render();
  toastAction(msg, 'Anulează', async () => {
    for (const k of keys) await enqueue({ t: 'undo', key: k.key, copy: k.copy });
    toast(keys.length === 1 ? 'Pus la loc' : 'Puse la loc');
  });
}
const shortName = n => { const t = String(n || ''); return t.length > 48 ? t.slice(0, 47).trimEnd() + '…' : t; };
/* 1.7.7: what was deleted leaves the list before the list is drawn again, so one sees that it went: an act with the same
   name, one place lower, would otherwise take its place, as if nothing had happened */
function fadeOut(ids) {
  const set = new Set([].concat(ids).map(String)), els = [];
  document.querySelectorAll('#view a.card[href^="#item/"]').forEach(a => {
    if (set.has(decodeURIComponent(a.getAttribute('href').slice(6)))) els.push(a.closest('.rv') || a);
  });
  document.querySelectorAll('#view .dupi[data-id]').forEach(d => { if (set.has(d.dataset.id)) els.push(d); });
  if (!els.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  els.forEach(e => e.classList.add('leaving'));
  return new Promise(r => setTimeout(r, 260));
}
// 1.7.7: away from the page of what was just deleted: back where one came from, or, when that page was the first one
// opened (a link, a notification), to its place: history.back() would leave the app
function leaveItem(it) {
  if (navDepth > 0) return history.back();
  location.hash = it.location_id != null && loc(it.location_id) ? '#loc/' + it.location_id : it.kind === 'act' ? '#acte' : '#';
}
const BIN_TEXT = 'Stă 30 de zile în coșul de gunoi: îl poți pune la loc.';
const daysLeft = x => Math.max(0, (S.trashDays || 30) - Math.floor((nowS() - x.at) / DAY));
function binRow(x) {
  const icon = x.what === 'item' && x.first ? itemThumb(x.first) : placeIcon({ kind: x.kind || 'box' });
  const what = x.what === 'item' ? '' : [KIND[x.kind] || 'Loc', x.items ? 'cu ' + nr(x.items, 'obiect', 'obiecte') : '', x.places > 1 ? nr(x.places - 1, 'loc', 'locuri') + ' în ' + (FEM.has(x.kind) ? 'ea' : 'el') : ''].filter(Boolean).join(', ');
  const left = daysLeft(x);
  return `<div class="card bin" style="cursor:default">${icon}<div class="col grow" style="gap:2px;min-width:0"><b class="ln">${esc(x.title || '?')}</b>
    <span class="muted small ln">${esc([what, `șters ${agoText(x.at)}${x.by ? ' de ' + x.by : ''}`, left ? `mai stă ${nr(left, 'zi', 'zile')}` : 'dispare azi'].filter(Boolean).join(' · '))}</span></div>
    <button class="chip on" data-act="tr-restore" data-id="${esc(x.key)}">${I.undo}Pune înapoi</button><button class="chip" data-act="tr-purge" data-id="${esc(x.key)}" aria-label="Șterge de tot">${I.trash}</button></div>`;
}
function vTrash() {
  const t = S.trash || [];
  return `<div class="row">${backBtn()}<h2 class="grow">Coș de gunoi</h2>${statusPill()}</div>
    <div class="muted small">Ce ștergi stă aici ${S.trashDays || 30} de zile, apoi dispare singur, cu poze cu tot. „Pune înapoi” îl duce unde era.</div>
    ${t.length ? `<div class="cards">${t.map(binRow).join('')}</div><button class="btn danger" data-act="tr-empty">Golește coșul acum</button>` : '<div class="muted">Coșul e gol.</div>'}`;
}
async function binRestore(key) {
  const x = S.trash.find(t => t.key === key); if (!x) return;
  if (x.what === 'item' && x.first) { await enqueue({ t: 'undo', key, copy: x.first }); return toast('Pus la loc: ' + x.title); }
  if (!S.online) return toast('Punerea la loc a unui loc merge doar cu semnal');
  try { await api(`api/trash/${encodeURIComponent(key)}/restore`, { method: 'POST' }); await loadSnapshot(); render(); toast('Pus la loc: ' + x.title); }
  catch (e) { toast(e.message); }
}
async function binPurge(key) {
  if (!S.online) return toast('Ștergerea de tot merge doar cu semnal');
  const x = key === 'all' ? null : S.trash.find(t => t.key === key);
  if (!await sure(x ? `Ștergi de tot „${x.title}”?` : `Golești coșul? ${nr(S.trash.length, 'lucru', 'lucruri')} dispar de tot.`, x ? 'Șterge de tot' : 'Golește', { danger: true, text: 'Nu se mai poate pune la loc.' })) return;
  try { await api('api/trash/' + encodeURIComponent(key), { method: 'DELETE' }); await loadSnapshot(); render(); toast(x ? 'Șters de tot' : 'Coșul e gol'); }
  catch (e) { toast(e.message); }
}

// a star: what you use often, at the top of the first screen (each person their own)
const favOn = ref => S.favs.includes(ref);
const starBtn = (k, id) => String(id).startsWith('tmp-') ? '' : `<button class="back star ${favOn(k + ':' + id) ? 'on' : ''}" data-act="fav" data-id="${esc(k + ':' + id)}" aria-pressed="${favOn(k + ':' + id)}" aria-label="${favOn(k + ':' + id) ? 'Scoate de la favorite' : 'Pune la favorite'}">${favOn(k + ':' + id) ? I.starOn : I.star}</button>`;
function favChips() {
  const out = S.favs.map(r => { const [k, id] = r.split(':'); const x = k === 'i' ? itemOf(id) : loc(id); return x && [k, x]; }).filter(Boolean);
  if (!out.length) return '';
  return `<div class="chips scroll favs">${out.map(([k, x]) => k === 'i'
    ? `<a class="chip" href="#item/${esc(x.id)}" style="text-decoration:none">${I.starOn}${esc(x.name)}</a>`
    : `<a class="chip" href="#loc/${esc(x.id)}" style="text-decoration:none">${I.starOn}${x.kind === 'box' && x.code ? `<b>${esc(x.code)}</b> ` : ''}${esc(placeTitle(x))}</a>`).join('')}</div>`;
}

// loans: lent to someone (it comes back) or borrowed (it goes back)
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const loanOf = it => it?.loan?.to ? it.loan : null;
const loans = () => S.items.filter(loanOf);
function dueText(due) {
  if (!due) return 'fără termen';
  const days = Math.round((new Date(due + 'T12:00:00') - new Date(todayIso() + 'T12:00:00')) / 864e5);
  return `${fmtDate(due)} (${days === 0 ? 'azi' : days === 1 ? 'mâine' : days === -1 ? 'ieri' : days > 0 ? 'în ' + nr(days, 'zi', 'zile') : 'a trecut de ' + nr(-days, 'zi', 'zile')})`;
}
const lateLoan = it => { const d = loanOf(it)?.due; return !!d && d < todayIso(); };
function loanBanner(it) {
  const ln = loanOf(it); if (!ln) return '';
  const back = ln.dir === 'in';
  return `<div class="loan ${lateLoan(it) ? 'late' : ''}"><div class="grow small">${back ? `Împrumutat de la <b>${esc(ln.to)}</b>` : `Împrumutat lui <b>${esc(ln.to)}</b>`}${ln.since ? ', din ' + esc(fmtDate(new Date(ln.since * 1000).toISOString().slice(0, 10))) : ''}<br>
    ${back ? 'De dat înapoi' : 'Îl primești înapoi'}: <b>${esc(dueText(ln.due))}</b> <button class="link" data-act="loan-due" data-id="${esc(it.id)}">schimbă</button></div>
    <button class="chip on" data-act="${back ? 'loan-return' : 'loan-back'}" data-id="${esc(it.id)}">${back ? 'L-am dat înapoi' : 'L-am primit înapoi'}</button></div>`;
}
async function askDue(dir, cur) {
  const c = await choose(dir === 'in' ? 'Până când trebuie dat înapoi?' : 'Când îl primești înapoi?', [['7', 'Peste o săptămână'], ['14', 'Peste două săptămâni'], ['30', 'Peste o lună'], ['date', 'Aleg data'], ['', 'Fără termen']]);
  if (c == null) return null;
  if (c !== 'date') return c ? addDays(todayIso(), +c) : '';
  const d = await sheetAsk({ q: 'Data', value: cur || addDays(todayIso(), 14), date: true });
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}
async function lend(it, dir) {
  const who = await ask(dir === 'in' ? `De la cine ai împrumutat „${it.name}”?` : `Cui împrumuți „${it.name}”?`, '', { ok: 'Mai departe' });
  if (!who?.trim()) return;
  const due = await askDue(dir); if (due === null) return;
  const loan = { to: who.trim(), dir, since: Math.round(nowS()), ...(due ? { due } : {}) };
  await enqueue({ t: 'patch', id: it.id, data: dir === 'out' ? { loan, out_note: 'la ' + loan.to } : { loan } });
  toast(dir === 'out' ? `Notat: la ${loan.to}${due ? ', până pe ' + fmtDate(due) : ''}` : `Notat: de la ${loan.to}${due ? ', de dat înapoi pe ' + fmtDate(due) : ''}`);
}
function loanRow(it) {
  const ln = loanOf(it), l = loc(it.location_id);
  return `<a class="card" href="#item/${esc(it.id)}" style="text-decoration:none">${itemThumb(it)}<div class="col grow" style="gap:2px;min-width:0"><b class="ln">${esc(it.name)}${it.qty > 1 ? ` <span class="muted">×${it.qty}</span>` : ''}</b>
    <span class="small ln">${ln.dir === 'in' ? 'de la' : 'la'} <b>${esc(ln.to)}</b> · ${ln.dir === 'in' ? 'de dat înapoi' : 'înapoi'}: <span class="${lateLoan(it) ? 'late' : ''}">${esc(dueText(ln.due))}</span></span>
    ${l ? `<span class="muted small ln">locul lui: ${esc(placeTitle(l))}${pathOf(l.parent_id) ? ' · ' + esc(pathOf(l.parent_id)) : ''}</span>` : ''}</div></a>`;
}
function vLoans() {
  const all = loans().sort((a, b) => String(a.loan.due || '9999').localeCompare(String(b.loan.due || '9999')));
  const out = all.filter(i => i.loan.dir !== 'in'), inn = all.filter(i => i.loan.dir === 'in');
  return `<div class="row">${backBtn()}<h2 class="grow">Împrumuturi</h2>${statusPill()}</div>
    ${all.length ? '' : '<div class="muted">Nimic împrumutat. Pe pagina unui lucru: „Mai mult” › „Îl împrumut cuiva” sau „E împrumutat de la cineva”.</div>'}
    ${out.length ? `<h2>Date de tine <span class="muted small">${out.length}</span></h2><div class="cards">${out.map(loanRow).join('')}</div>` : ''}
    ${inn.length ? `<h2>Luate de la alții <span class="muted small">${inn.length}</span></h2><div class="cards">${inn.map(loanRow).join('')}</div>` : ''}`;
}
function loansCard() {
  const all = loans(); if (!all.length) return '';
  const out = all.filter(i => i.loan.dir !== 'in').length, late = all.filter(lateLoan).length;
  return `<a class="card" href="#imprumut" style="text-decoration:none"><div class="thumb">${I.swap}</div><div class="col grow" style="gap:2px"><b>Împrumuturi: ${all.length}</b>
    <span class="muted small ln">${esc([out && nr(out, 'dat', 'date'), all.length - out && nr(all.length - out, 'luat', 'luate') + ' de la alții'].filter(Boolean).join(', '))}${late ? ` · <span class="late">${nr(late, 'întârziat', 'întârziate')}</span>` : ''}</span></div></a>`;
}

// the same thing in several places (AA batteries: 4 in the living room, 8 in the Keller): one group, each place its count
const twinsOf = it => it?.grp ? S.items.filter(x => x.grp === it.grp && x !== it && String(x.id) !== String(it.id)) : [];
const grpOf = it => it.grp || ('g' + String(it.client_id || it.id)).replace(/[^\w-]/g, '').slice(0, 40);
function twinsBlock(it) {
  const tw = twinsOf(it); if (!tw.length) return '';
  const all = [it, ...tw], total = all.reduce((a, x) => a + (+x.qty || 0), 0);
  return `<div class="use-box twins"><div class="label">În ${nr(all.length, 'loc', 'locuri')} · ${total} în total</div>${all.map(x => { const l = loc(x.location_id); const me = x === it;
    return `<a class="hist ${me ? 'me' : ''}" href="#item/${esc(x.id)}"><b style="min-width:44px">${+x.qty || 0} buc.</b><span class="col grow" style="gap:0;min-width:0"><span class="ln">${l ? (l.kind === 'box' ? codeBadge(l) + ' ' : '') + esc(placeTitle(l)) : 'fără loc'}${me ? ' <span class="muted small">· aici</span>' : ''}</span>${l && pathOf(l.parent_id) ? `<span class="muted small ln">${esc(pathOf(l.parent_id))}</span>` : ''}</span></a>`; }).join('')}</div>`;
}
const TWIN_KEEP = ['name', 'description', 'tags', 'kind', 'extra', 'cond', 'cond_note', 'owner', 'size', 'note', 'ean', 'set_name', 'min_qty'];
async function addTwin(it, lid, qty, packs = null) {
  const grp = grpOf(it), there = [it, ...twinsOf(it)].find(x => String(x.location_id) === String(lid));
  if (!packs && packsOf(it)) packs = Array.from({ length: qty }, () => ({}));   // 1.5.3: a medicine goes by its boxes
  if (!it.grp) await enqueue({ t: 'patch', id: it.id, data: { grp } }, () => {});
  if (there) {
    const tp = packs && (packsOf(there) || packsFrom(there, +there.extra?.pack || 0));
    await enqueue({ t: 'patch', id: there.id, data: packs ? packsData(there, [...tp, ...packs]) : { qty: (+there.qty || 0) + qty } }, () => {});
    return there;
  }
  const cid = uid();
  await enqueue({ t: 'item', data: { client_id: cid, ...Object.fromEntries(TWIN_KEEP.filter(k => it[k] != null && it[k] !== '').map(k => [k, it[k]])), ...(packs ? packsData(it, packs) : { qty }), location_id: lid, grp } }, () => {});
  return S.items.find(i => i.client_id === cid);
}
async function askCount(q, max, def = 1) {
  const v = await ask(q, String(def), { num: true, ok: 'Mai departe' }); if (v === null) return null;
  const n = parseInt(String(v).replace(/\D/g, ''), 10);
  if (!n || n < 1 || (max && n > max)) { toast(max ? `Scrie un număr de la 1 la ${max}` : 'Scrie un număr'); return null; }
  return n;
}
// „Mută” for something with several pieces: all of them, or only some (those become the same thing in another place)
async function moveItem(id) {
  const it = itemOf(id); if (!it) return;
  const fresh = it.created && (nowS() - it.created) < 7 * DAY;   // moved soon after filing → the AI learns
  const n = +it.qty || 1, ps = packsOf(it), what = ps ? ' cutii' : '';
  let part = 0;
  if (n > 1) {
    const c = await choose(`Muți toate cele ${n}${what} sau doar câteva?`, [['all', `Toate (${n})`], ['some', 'Doar câteva']]); if (c == null) return;
    if (c === 'some') { part = await askCount(`Câte${what} muți? (din ${n})`, n - 1); if (!part) return; }
  }
  openPicker({ back: '#item/' + id, title: part ? `Unde muți ${part} din ${n}?` : 'Unde muți obiectul?', allowSite: true, exclude: [], onOk: async lid => {
    lid = await askSpot(lid);   // 1.5.14: right in the hall: where exactly („în stânga”)
    if (String(lid) === String(it.location_id)) { location.hash = '#item/' + id; return toast('E deja acolo'); }
    const same = twinsOf(it).find(x => String(x.location_id) === String(lid));
    if (part && ps) {   // 1.5.3: the unopened boxes that expire last go; the opened one stays where it is used
      const [stay, go] = splitPacks(ps, part), from = placeTitle(loc(it.location_id));
      const dest = await addTwin(it, lid, part, go);
      await enqueue({ t: 'patch', id: it.id, data: packsData(it, stay) }, () => {});
      location.hash = '#item/' + (dest?.id ?? id);
      toast(`Am mutat ${nr(part, 'cutie', 'cutii')} în ${placeTitle(loc(lid))}: ${go.every(p => !p.opened) ? 'cele nedeschise, care expiră ultimele' : 'cele care expiră ultimele'}. În ${from} rămân ${n - part}.`, 6000);
    } else if (part) {
      const dest = await addTwin(it, lid, part);
      await enqueue({ t: 'patch', id: it.id, data: { qty: n - part } }, () => {});
      location.hash = '#item/' + (dest?.id ?? id); toast(`Am mutat ${part} în ${placeTitle(loc(lid))}; în ${placeTitle(loc(it.location_id))} rămân ${n - part}`);
    } else if (same) {   // all of them, where some already are: one place with all of them
      const sp = packsOf(same), all = ps || sp ? [...(sp || packsFrom(same, +same.extra?.pack || 0)), ...(ps || packsFrom(it, +it.extra?.pack || 0))] : null;
      const tot = all ? all.length : (+same.qty || 0) + n;
      await enqueue({ t: 'patch', id: same.id, data: all ? packsData(same, all) : { qty: tot } }, () => {});
      await enqueue({ t: 'del', id: it.id, why: 'merge' }, () => {});
      location.hash = '#item/' + same.id; toast(`Le-am pus laolaltă: ${tot} în ${placeTitle(loc(lid))}`);
    } else {
      await enqueue({ t: 'patch', id: it.id, data: { location_id: lid, out_note: '', learn: !!fresh } }); location.hash = '#item/' + id;
    }
  } });
}
// low stock: the minimum counts all its places; below it, it goes on the shopping list by itself
// 1.5: medicines, sprays and paints: the day it really ends, counting also from when it was opened
function effExp(it) {
  const x = it.extra || {}; let after = '';
  if (x.opened && it.kind === 'medicament' && +x.pao_days > 0) after = addDays(x.opened, Math.round(+x.pao_days));
  if (x.opened && it.kind === 'chimice' && +x.pao > 0) after = addMonths(x.opened, Math.round(+x.pao));
  return [it.expires, after].filter(Boolean).sort()[0] || '';
}
function openedRow(it) {
  if (!['medicament', 'chimice'].includes(it.kind) || !realItem(it)) return '';
  const x = it.extra || {}, ex = effExp(it), iid = esc(it.id), late = ex && ex < todayIso();
  if (!x.opened) return `<div class="opened"><span class="grow small">${ex ? `Nedeschis · ${late ? 'expirat pe' : 'expiră pe'} ${esc(fmtDate(ex))}` : 'Nedeschis'}</span><button class="chip" data-act="i-opened" data-id="${iid}">L-am deschis azi</button></div>`;
  return `<div class="opened ${late ? 'gone' : ''}"><span class="grow small">Deschis pe ${esc(fmtDate(x.opened))}${ex ? ` · ${late ? 'expirat pe' : 'bun până pe'} <b>${esc(fmtDate(ex))}</b>` : ''}</span><button class="chip" data-act="i-opened" data-id="${iid}">Schimbă</button></div>`;
}
// „L-am deschis azi”: how long it keeps after opening is on the box or in the leaflet; asked once, then remembered
async function markOpened(id) {
  const it = itemOf(id); if (!it) return;
  const x = { ...(it.extra || {}) }, med = it.kind === 'medicament';
  if (x.opened) {
    const a = await choose(`Deschis pe ${fmtDate(x.opened)}`, [['day', 'Altă zi'], ['none', 'Nu e deschis']]); if (!a) return;
    if (a === 'none') delete x.opened;
    else { const d = await sheetAsk({ q: 'Când l-ai deschis?', date: true, value: x.opened, ok: 'Salvează' }); if (!d) return; x.opened = d; }
  } else {
    const key = med ? 'pao_days' : 'pao';
    if (!(+x[key] > 0)) {
      const opts = med ? [['28', '4 săptămâni'], ['90', '3 luni'], ['180', '6 luni'], ['365', '12 luni'], ['type', 'Alt număr de zile'], ['0', 'Nu scrie: ține cât scrie pe cutie']]
        : [['6', '6 luni'], ['12', '12 luni'], ['24', '24 de luni'], ['0', 'Nu scrie']];
      let v = await choose('Cât ține după deschidere? Scrie pe cutie sau în prospect.', opts); if (!v) return;
      if (v === 'type') { v = await ask('Câte zile e bun după deschidere?', '', { num: true }); if (v === null) return; }
      if (+v > 0) x[key] = Math.round(+String(v).replace(',', '.'));
    }
    x.opened = todayIso();
  }
  await enqueue({ t: 'patch', id: it.id, data: { kind: it.kind, extra: x } });
  const ex = effExp({ ...it, extra: x });
  toast(!x.opened ? 'Notat: nedeschis' : ex ? `Notat. E bun până pe ${fmtDate(ex)}; îți amintesc înainte.` : 'Notat: deschis azi');
}
// ---------------- 1.5.3: a medicine's boxes, each with its own pills and expiry ----------------
// extra.packs = [{n: pills left, of: pills in a full box, exp, opened, lot, sn}]. The boxes are the quantity, the first
// expiry is the thing's expiry and the first opening its „Deschis pe” (the server works them out the same way).
const packsOf = it => it?.kind === 'medicament' && Array.isArray(it.extra?.packs) ? it.extra.packs : null;
const pillsOf = ps => ps.reduce((s, p) => s + (+p.n || 0), 0);
// 1.5.6: what is counted in a box (pills, capsules, sachets…); an ointment, a syrup or a spray is not counted (null)
const MED_PIECES = { '': ['pastilă', 'pastile', 'pastilele'], pastile: ['pastilă', 'pastile', 'pastilele'], capsule: ['capsulă', 'capsule', 'capsulele'],
  plicuri: ['plic', 'plicuri', 'plicurile'], fiole: ['fiolă', 'fiole', 'fiolele'], supozitoare: ['supozitor', 'supozitoare', 'supozitoarele'] };
const medPieces = it => MED_PIECES[it?.extra?.form || ''] || null;
const oneOf = u => u && (u[0] === 'plic' || u[0] === 'supozitor') ? 'unul' : 'una';   // un plic → „am luat unul”
const pillsText = (n, of, u = MED_PIECES['']) => of ? `${n} din ${nr(+of, u[0], u[1])}` : nr(+n, u[0], u[1]);
const MED_FORM_SEL = (x, scope) => `<label class="f">Ce e în cutie<select data-xk="form" data-scope="${scope}">${(S.kinds.medicament?.fields.find(f => f.k === 'form')?.options || []).map(([k, l]) => `<option value="${k}" ${(x.form || 'pastile') === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
const packExp = (it, p) => [p.exp, p.opened && +it.extra?.pao_days > 0 ? addDays(p.opened, Math.round(+it.extra.pao_days)) : ''].filter(Boolean).sort()[0] || '';
function packsData(it, ps) {
  const x = { ...(it.extra || {}), packs: ps }, exps = ps.map(p => p.exp).filter(Boolean).sort(), op = ps.map(p => p.opened).filter(Boolean).sort();
  if (op.length) x.opened = op[0]; else delete x.opened;
  const ofs = ps.map(p => +p.of).filter(n => n > 0); if (ofs.length) x.pack = ofs[ofs.length - 1];
  return { kind: 'medicament', extra: x, qty: ps.length, expires: exps[0] || (ps.length ? it.expires || '' : '') };
}
// saved at once, also without signal; „Anulează” puts the boxes back as they were
async function savePacks(it, ps, msg) {
  const had = { kind: 'medicament', qty: it.qty, expires: it.expires || '', extra: JSON.parse(JSON.stringify(it.extra || {})) };
  await enqueue({ t: 'patch', id: it.id, data: packsData(it, ps) });
  if (msg) toastAction(msg, 'Anulează', async () => { await enqueue({ t: 'patch', id: it.id, data: had }); toast('Pus la loc'); });
}
// the boxes a medicine had before 1.5.3 (only a number): one per piece, full, the first expiry and opening on the first
function packsFrom(it, of) {
  const n = Math.max(0, Math.min(+it.qty || 0, 60)), x = it.extra || {};
  return Array.from({ length: n }, (_, i) => ({ ...(of ? { n: of, of } : {}), ...(it.expires ? { exp: it.expires } : {}), ...(i === 0 && x.opened ? { opened: x.opened } : {}), ...(i === 0 && x.lot ? { lot: x.lot } : {}) }));
}
// the box one takes from: an opened one (the first to go bad), else the one that expires first
function packNow(it, ps) {
  const key = i => (ps[i].opened ? '0' : '1') + (packExp(it, ps[i]) || '9999');
  return ps.map((p, i) => i).filter(i => +ps[i].n > 0).sort((a, b) => key(a).localeCompare(key(b)))[0] ?? -1;
}
// some of the boxes go elsewhere: the unopened ones that expire last; the opened one stays where it is used
function splitPacks(ps, k) {
  const key = i => (ps[i].opened ? '1' : '0') + (9999 - +(String(ps[i].exp || '9999').slice(0, 4))) + String(99 - +(String(ps[i].exp || '').slice(5, 7) || 99)).padStart(2, '0');
  const go = new Set(ps.map((p, i) => i).sort((a, b) => key(a).localeCompare(key(b))).slice(0, k));
  return [ps.filter((p, i) => !go.has(i)), ps.filter((p, i) => go.has(i))];
}
function packsCard(it) {
  if (!realItem(it)) return '';
  const ps = packsOf(it), iid = esc(it.id), u = medPieces(it);
  if (!ps) return openedRow(it) + `<div class="packs"><div class="row" style="gap:8px"><span class="grow small">${nr(+it.qty || 1, 'cutie', 'cutii')}${u && +it.extra?.pack ? ` · ${nr(+it.extra.pack, u[0], u[1])} într-una plină` : ''}</span>
    <button class="chip" data-act="pack-start" data-id="${iid}">${u ? cap(u[2]) + ' din fiecare cutie' : 'Fiecare cutie, cu data ei'}</button></div></div>`;
  const today = todayIso(), now = u ? packNow(it, ps) : -1, counted = !!u && ps.some(p => p.n != null);
  const rows = ps.map((p, i) => {
    const e = packExp(it, p), late = e && e < today, soon = !late && e && e <= addDays(today, 30);
    const meta = [p.opened ? 'deschisă pe ' + fmtDate(p.opened) : 'nedeschisă', e ? (late ? 'expirată pe ' : 'expiră pe ') + fmtDate(e) : ''].filter(Boolean).join(' · ');
    return `<div class="mb-row${late ? ' gone' : soon ? ' soon' : ''}${i === now ? ' now' : ''}"><span class="mb-i">${i + 1}</span>
      <span class="col grow" style="gap:2px;min-width:0"><span>${u && p.n != null ? pillsText(p.n, p.of, u) : 'Cutie'}</span><span class="muted small">${esc(meta)}</span></span>
      ${u && +p.n > 0 ? `<button class="chip" data-act="pack-take" data-id="${iid}" data-i="${i}" aria-label="Am luat ${oneOf(u)} din cutia ${i + 1}">−1</button>` : ''}
      <button class="chip" data-act="pack-edit" data-id="${iid}" data-i="${i}" aria-label="Schimbă cutia ${i + 1}">${I.edit}</button></div>`;
  }).join('');
  return `<div class="packs"><div class="row" style="gap:8px"><b class="grow">${nr(ps.length, 'cutie', 'cutii')}${counted ? ` · ${nr(pillsOf(ps), u[0], u[1])}` : ''}</b>
      ${now >= 0 ? `<button class="btn pri" data-act="pack-take" data-id="${iid}">Am luat ${oneOf(u)}</button>` : ''}</div>
    ${rows || '<div class="muted small">Nicio cutie acum.</div>'}
    <div class="chips"><button class="chip" data-act="pack-add" data-id="${iid}">${I.plus} Încă o cutie</button><button class="chip" data-act="pack-scan" data-id="${iid}">${I.grid} Scanează cutia</button></div></div>`;
}
// „Am luat una”: one pill less, from that box or from the one in use; the first pill opens the box
async function takePill(id, i) {
  const it = itemOf(id), ps = (packsOf(it) || []).map(p => ({ ...p })); if (!it) return;
  const u = medPieces(it) || MED_PIECES[''];
  i = i === undefined || i === '' ? packNow(it, ps) : +i;
  const p = ps[i]; if (!p || !(+p.n > 0)) return toast(`Nu mai sunt ${u[1]} numărate: adaugă o cutie sau scrie câte sunt.`);
  p.n = +p.n - 1; if (!p.opened) p.opened = todayIso();
  const left = pillsOf(ps), many = ps.length > 1;
  if (p.n > 0) return savePacks(it, ps, `Notat. În cutia ${i + 1} mai ${p.n === 1 ? 'e ' + oneOf(u) : 'sunt ' + p.n}${many ? `; în total ${nr(left, u[0], u[1])}` : ''}.`);
  await savePacks(it, ps);
  toastAction(`Cutia ${i + 1} e goală${left ? `; mai ai ${nr(left, u[0], u[1])}` : ''}. O scot?`, 'Scoate-o', () => removePack(id, i));
}
async function removePack(id, i) {
  const it = itemOf(id), ps = packsOf(it); if (!ps?.[i]) return;
  const rest = ps.filter((p, j) => j !== +i);
  await savePacks(it, rest, rest.length ? `Cutia e scoasă: mai ai ${nr(rest.length, 'cutie', 'cutii')}.` : 'Cutia e scoasă: nu mai ai niciuna.');
}
// 1.5.6: the same medicine written twice becomes one, with all the boxes; each box keeps its own expiry and opening day.
// The page you are on stays (name, photo, details); what it lacks it takes from the other one, which goes into the bin.
const boxesOf = x => packsOf(x) || packsFrom({ ...x, qty: +x.qty || 1 }, medPieces(x) ? +x.extra?.pack || 0 : 0);
const foldName = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
async function joinMed(id) {
  const it = itemOf(id); if (!it) return;
  const ws = n => foldName(n).split(/[^a-z0-9]+/).filter(w => w.length >= 4), mine = ws(it.name);
  const near = x => { const w = ws(x.name); return w.filter(v => mine.includes(v)).length + (mine[0] && w[0] === mine[0] ? 2 : 0); };   // the same first word counts most
  const others = S.items.filter(x => x.kind === 'medicament' && realItem(x) && (!x.fate || x.fate === 'pastrez') && String(x.id) !== String(it.id))
    .sort((a, b) => (near(b) - near(a)) || a.name.localeCompare(b.name, 'ro'));
  if (!others.length) return toast('Nu mai ai alt medicament cu care să-l unești.');
  const label = x => { const n = boxesOf(x).length, e = boxesOf(x).map(p => packExp(x, p)).filter(Boolean).sort()[0];
    return `${x.name} · ${nr(n, 'cutie', 'cutii')}${e ? ', expiră ' + monthOf(e) : ''}${String(x.location_id) !== String(it.location_id) ? ' · ' + placeTitle(loc(x.location_id)) : ''}`; };
  const pick = await choose(`Cu ce unești „${it.name}”?`, others.slice(0, 40).map(x => [String(x.id), label(x)]),
    'Rămâne unul singur, cu toate cutiile. Fiecare cutie își păstrează data ei de expirare.');
  const t = pick && itemOf(pick); if (!t) return;
  let where = it.location_id;
  if (String(t.location_id) !== String(it.location_id)) {
    const w = await choose('Sunt în locuri diferite. Unde stau toate cutiile de acum?', [['here', placeTitle(loc(it.location_id)) || 'Aici'], ['there', placeTitle(loc(t.location_id)) || 'Acolo']]);
    if (!w) return; if (w === 'there') where = t.location_id;
  }
  const all = [...boxesOf(it), ...boxesOf(t)];
  if (!await sure(`Unești „${it.name}” cu „${t.name}”?`, 'Unește', { text: `Rămâne „${it.name}”, cu ${nr(all.length, 'cutie', 'cutii')}, fiecare cu data ei. „${t.name}” stă 30 de zile în coș.` })) return;
  const before = JSON.parse(JSON.stringify({ kind: it.kind, qty: it.qty, expires: it.expires || '', extra: it.extra || {}, location_id: it.location_id,
    description: it.description || '', tags: it.tags || '', note: it.note || '', ean: it.ean || '' }));
  const data = packsData(it, all);
  for (const k of ['description', 'tags', 'note', 'ean']) if (!it[k] && t[k]) data[k] = t[k];
  for (const [k, v] of Object.entries(t.extra || {})) if (!['packs', 'opened', 'pack'].includes(k) && (data.extra[k] == null || data.extra[k] === '')) data.extra[k] = v;
  if (String(where) !== String(it.location_id)) data.location_id = where;
  const key = binKey(), copy = JSON.parse(JSON.stringify(t));
  await enqueue({ t: 'patch', id: it.id, data }, () => {});
  await enqueue({ t: 'del', id: t.id, key });
  location.hash = '#item/' + it.id;
  toastAction(`Unite: „${it.name}”, ${nr(all.length, 'cutie', 'cutii')}, fiecare cu data ei.`, 'Anulează', async () => {
    await enqueue({ t: 'patch', id: it.id, data: before }, () => {}); await enqueue({ t: 'undo', key, copy }); toast('Pus la loc');
  }, 12000);
}
// a few fields at once (a box: pills, expiry, opening day); resolves with the values, the extra button's value, or null
function formSheet({ q, text = '', fields, ok = 'Salvează', no = 'Renunță', extra = null }) {
  return new Promise(res => {
    const ov = document.createElement('div'); ov.className = 'voice ask'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', q);
    ov.innerHTML = `<form class="v-box"><b class="ask-q">${esc(q)}</b>${text ? `<div class="muted small">${esc(text)}</div>` : ''}
      <div class="fs-grid">${fields.map(f => `<label class="f">${esc(f.label)}<input name="${f.k}" type="${f.type || 'text'}" ${f.type === 'number' ? 'min="0" max="100000" inputmode="numeric"' : ''} ${f.mmyy ? 'data-mmyy inputmode="numeric" maxlength="7" autocomplete="off"' : ''} value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}"></label>`).join('')}</div>
      ${extra ? `<button type="button" class="btn ${extra[2] ? 'danger' : ''}" data-c="x">${esc(extra[1])}</button>` : ''}
      <div class="grid2"><button type="button" class="btn" data-c="no">${esc(no)}</button><button class="btn pri">${esc(ok)}</button></div></form>`;
    const end = v => { ov.remove(); removeEventListener('keydown', key, true); off(); res(v); };
    const off = onLeave(() => end(null));
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(null); } };
    ov.querySelector('form').onsubmit = e => { e.preventDefault(); end(Object.fromEntries(fields.map(f => [f.k, ov.querySelector(`[name="${f.k}"]`).value.trim()]))); };
    ov.addEventListener('click', e => { const c = e.target.closest('[data-c]')?.dataset.c; if (e.target === ov || c === 'no') end(null); else if (c === 'x') end(extra[0]); });
    addEventListener('keydown', key, true); document.body.append(ov);
  });
}
// a box, new or changed: pills in it now, in a full one, expiry, opening day; or out of the list (empty or thrown away)
async function editPack(id, i) {
  const it = itemOf(id); if (!it) return;
  const ps = (packsOf(it) || packsFrom(it, +it.extra?.pack || 0)).map(p => ({ ...p })), isNew = i == null || !ps[i], p = isNew ? {} : ps[i];
  const of = p.of ?? (+it.extra?.pack || ps[ps.length - 1]?.of || ''), u = medPieces(it);
  const v = await formSheet({ q: isNew ? `Încă o cutie de ${it.name}` : `Cutia ${+i + 1}`,
    text: isNew ? 'Ce nu știi, lași gol.' : '',
    fields: [...(u ? [{ k: 'n', label: isNew ? `${cap(u[1])} în ea` : `${cap(u[1])} în ea acum`, type: 'number', value: isNew ? of : p.n ?? '' },
      { k: 'of', label: 'Într-o cutie plină', type: 'number', value: of }] : []),
      { k: 'exp', label: 'Expiră (luna/anul)', mmyy: true, value: monthOf(p.exp), placeholder: '05/2028' }, { k: 'opened', label: 'Deschisă pe', type: 'date', value: p.opened || '' }],
    ok: isNew ? 'Adaugă' : 'Salvează', extra: isNew ? null : ['rm', 'Scoate cutia: e goală sau aruncată', true] });
  if (!v) return;
  if (v === 'rm') return removePack(id, i);
  const q = { ...p };
  if (u) for (const k of ['n', 'of']) { const x = parseInt(v[k], 10); if (Number.isNaN(x)) delete q[k]; else q[k] = Math.min(Math.max(0, x), 100000); }
  if (q.n != null && q.of != null && q.n > q.of) q.of = q.n;
  const exp = fromMonth(v.exp, p.exp);
  if (exp) q.exp = exp; else if (v.exp) toast('Expirarea n-am înțeles-o: scrie luna și anul ca pe cutie, de exemplu 05/2028. A rămas cea de dinainte.', 5000); else delete q.exp;
  if (/^\d{4}-\d\d-\d\d$/.test(v.opened)) q.opened = v.opened; else delete q.opened;
  if (isNew) ps.push(q); else ps[i] = q;
  await savePacks(itemOf(id), ps, isNew ? `Am adăugat cutia ${ps.length}.` : `Cutia ${+i + 1} e salvată.`);
}
// the square code of one more box: its expiry, batch and serial number; the same box twice is not counted
async function scanPack(id) {
  const it = itemOf(id); if (!it) return;
  const c = await camera('code', 'Îndreaptă camera spre codul pătrat de pe cutie'); if (!c) return;
  const m = medCode(c), code = m ? m.code : codeKey(c);
  if (!m && !/^\d{8,14}$/.test(code)) return toast('Nu e codul unei cutii de medicament');
  if (it.ean && !sameCode(it.ean, code)) {   // another box size or another country has another number: asked, not refused
    const c2 = await choose(`Codul de pe cutie (${codeText(code)}) nu e cel salvat la „${it.name}”. E tot el, de exemplu altă mărime de cutie?`,
      [['yes', 'Da, adaug cutia'], ['no', 'Nu, e alt medicament']]);
    if (c2 !== 'yes') return;
  }
  const ps = (packsOf(it) || packsFrom(it, +it.extra?.pack || 0)).map(p => ({ ...p }));
  if (m?.sn && ps.some(p => p.sn === m.sn)) return toast('Cutia asta e deja trecută: are același număr de serie.');
  const of = medPieces(it) ? +it.extra?.pack || +ps[ps.length - 1]?.of || 0 : 0;
  ps.push({ ...(of ? { n: of, of } : {}), ...(m?.exp ? { exp: m.exp } : {}), ...(m?.lot ? { lot: m.lot } : {}), ...(m?.sn ? { sn: m.sn } : {}) });
  if (!it.ean && code) await enqueue({ t: 'patch', id: it.id, data: { ean: code } }, () => {});
  await savePacks(itemOf(id), ps, `Am adăugat cutia ${ps.length}${m?.exp ? `: expiră pe ${fmtDate(m.exp)}` : ''}.`);
}
// a medicine from before: how many pills a full box has, then one line per box
async function startPacks(id) {
  const it = itemOf(id); if (!it) return;
  const u = medPieces(it);   // an ointment or a syrup: one line per box, with its date, nothing to count
  if (!u) return savePacks(it, packsFrom({ ...it, qty: +it.qty || 1 }, 0), `Gata: ${nr(+it.qty || 1, 'cutie', 'cutii')}. Cu ✎ pui data fiecăreia.`);
  const v = await formSheet({ q: `Câte ${u[1]} are o cutie plină?`, text: `Fac ${nr(+it.qty || 1, 'cutie', 'cutii')}, pline. Pe urmă schimbi cu ✎ ce e în fiecare.`,
    fields: [{ k: 'of', label: `${cap(u[1])} într-o cutie plină`, type: 'number', value: it.extra?.pack || '' }], ok: 'Mai departe' });
  if (!v) return;
  const of = Math.max(0, parseInt(v.of, 10) || 0);
  await savePacks(it, packsFrom({ ...it, qty: +it.qty || 1 }, of), `Gata: ${nr(+it.qty || 1, 'cutie', 'cutii')}. Cu ✎ schimbi ce e în fiecare.`);
}
// the new medicine's form: its boxes, as typed (the first one gets what was read from the box's code)
function pendPacks(p) {
  if (!p.packs || !p.packsTouched) {
    const of = medPieces(p) ? +p.extra?.pack || '' : '', n = Math.max(1, Math.min(+p.qty || 1, 20));
    p.packs = Array.from({ length: n }, (_, i) => ({ n: of, of, exp: p.expires || '', ...(i === 0 && p.extra?.lot ? { lot: p.extra.lot } : {}), ...(i === 0 && p.sn ? { sn: p.sn } : {}) }));
  }
  return p.packs;
}
const cleanPack = q => Object.fromEntries(Object.entries({ n: q.n === '' || q.n == null ? null : Math.max(0, parseInt(q.n, 10)), of: q.of === '' || q.of == null ? null : Math.max(0, parseInt(q.of, 10)),
  exp: /^\d{4}-\d\d-\d\d$/.test(q.exp || '') ? q.exp : null, lot: q.lot || null, sn: q.sn || null }).filter(([, v]) => v != null && !Number.isNaN(v)));
/* 1.5.5: a medicine's box shows the month and the year („Verw. bis 05/2028”), so its expiry is written the same way, in a
   short field with the digits keyboard: 052028 becomes 05/2028 as it is typed. A full date picker started at today's day and
   month, and only the year got changed; a month picker's „septembrie 2027” did not fit beside the pills on a phone.
   The month is saved as its last day; an exact day, read from the box's square code, stays as long as the month is the same.
   Also understood: 5/2028, 05.2028, 05/28, 2028-05. */
const monthOf = d => /^\d{4}-\d\d/.test(d || '') ? `${String(d).slice(5, 7)}/${String(d).slice(0, 4)}` : '';
function fromMonth(v, old = '') {
  v = String(v || '').trim();
  if (/^\d{4}-\d\d-\d\d$/.test(v)) return v;
  let m, y, mo;
  if ((m = v.match(/^(\d{4})\s*[-./]\s*(\d{1,2})$/))) [y, mo] = [+m[1], +m[2]];
  else if ((m = v.match(/^(\d{1,2})\s*[-./ ]\s*(\d{4}|\d{2})$/))) [y, mo] = [+m[2] < 100 ? 2000 + +m[2] : +m[2], +m[1]];
  else if ((m = v.match(/^(\d{2})(\d{4})$/))) [y, mo] = [+m[2], +m[1]];
  else return '';
  if (mo < 1 || mo > 12 || y < 1990 || y > 2100) return '';
  const ym = `${y}-${String(mo).padStart(2, '0')}`;
  if (String(old || '').startsWith(ym + '-')) return old;
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}
// what is typed, shaped as on the box: „05/2028” (year first, „2028-05”, when it starts with 19 or 20, which cannot be a month)
function mmyy(v) {
  const s = String(v || ''); let d = s.replace(/\D/g, '');
  if (/^\d\D/.test(s)) d = '0' + d;   // „5/” → „05/”
  if (/^(19|20)/.test(d)) return d.length > 4 ? `${d.slice(0, 4)}-${d.slice(4, 6)}` : d.slice(0, 6);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2, 6)}` : d;
}
const MONTH_IN = (attrs, v) => `<input type="text" inputmode="numeric" data-mmyy maxlength="7" autocomplete="off" placeholder="05/2028" value="${esc(monthOf(v))}" data-old="${esc(v || '')}" ${attrs}>`;
document.addEventListener('input', e => {   // before the other listeners read the value
  const t = e.target; if (!t.matches?.('[data-mmyy]') || String(e.inputType || '').startsWith('delete')) return;
  const v = mmyy(t.value); if (v !== t.value) t.value = v;
  t.classList.remove('bad');
}, true);
document.addEventListener('change', e => { const t = e.target; if (t.matches?.('[data-mmyy]')) t.classList.toggle('bad', !!t.value.trim() && !fromMonth(t.value)); }, true);
// 1.5.3: a new medicine in a few fields: the name, what it is for and its boxes; the rest folded away
function medNew(p) {
  const x = p.extra || {}, ps = pendPacks(p), u = medPieces(p);
  const row = (q, i) => `<div class="mb-new${u ? '' : ' nocount'}"><span class="mb-i">${i + 1}</span>
    ${u ? `<input type="number" min="0" max="100000" inputmode="numeric" data-mb="n" data-i="${i}" value="${esc(q.n ?? '')}" aria-label="${cap(u[1])} în cutia ${i + 1}" placeholder="—">
    <span class="muted small">din</span>
    <input type="number" min="0" max="100000" inputmode="numeric" data-mb="of" data-i="${i}" value="${esc(q.of ?? '')}" aria-label="${cap(u[1])} într-o cutie plină" placeholder="—">` : ''}
    ${MONTH_IN(`data-mb="exp" data-i="${i}" aria-label="Cutia ${i + 1} expiră în (luna/anul)"`, q.exp)}
    ${ps.length > 1 ? `<button class="chip" data-act="pack-prm" data-i="${i}" aria-label="Scoate cutia ${i + 1}">×</button>` : '<span></span>'}</div>`;
  return `<label class="f">Nume<input id="p-name" value="${esc(p.name)}" placeholder="ex. Nurofen 400 mg"></label>
    <label class="f">Pentru ce e<input data-xk="for" data-scope="p" value="${esc(x.for || '')}" placeholder="dureri de cap, febră"></label>
    ${MED_FORM_SEL(x, 'p')}
    <div class="f mb-box"><span class="label">${u ? `Cutii: ${u[1]} în fiecare și luna când expiră` : 'Cutii: luna când expiră fiecare'}</span>
      ${u ? '<div class="mb-new mb-head muted small"><span></span><span>acum</span><span></span><span>plină</span><span>expiră în</span><span></span></div>' : ''}
      ${ps.map(row).join('')}
      <div class="chips"><button class="chip" data-act="pack-padd">${I.plus} Încă o cutie</button></div></div>
    <details class="f" data-d="p-medmore"><summary class="label" style="cursor:pointer">Mai mult: substanța, lot, descriere, tip</summary><div class="col" style="margin-top:8px">
      <label class="f">Substanța activă și doza<input data-xk="substance" data-scope="p" value="${esc(x.substance || '')}" placeholder="paracetamol 500 mg"></label>
      <label class="f">Bun după deschidere (zile)<input data-xk="pao_days" data-scope="p" type="number" step="1" inputmode="numeric" value="${esc(x.pao_days ?? '')}" placeholder="28; 6 luni = 180"></label>
      <label class="f">Lot (Ch.-B.)<input data-xk="lot" data-scope="p" value="${esc(x.lot || '')}"></label>
      <label class="f">Descriere<input id="p-desc" value="${esc(p.description || '')}"></label>
      <label class="f">De ținut minte<input id="p-note" value="${esc(p.note || '')}" autocomplete="off"></label>
      ${kindSelect(p.kind, 'p')}</div></details>`;
}
// 1.5.2: the German medicine number (PZN): 8 digits, the last one a check digit (mod 11, weights 1 to 7; 10 is never given).
// In a barcode it is the NTIN 4150 + PZN + check digit, the code used here for a German medicine (shown as „PZN …”).
const pznOk = p => { if (!/^\d{8}$/.test(p)) return false; let s = 0; for (let i = 0; i < 7; i++) s += +p[i] * (i + 1); return s % 11 === +p[7]; };
const gtinCheck = b => { let s = 0; for (let i = 0; i < b.length; i++) s += +b[b.length - 1 - i] * (i % 2 ? 1 : 3); return (10 - s % 10) % 10; };
const ntinOf = pzn => '4150' + pzn + gtinCheck('4150' + pzn);
const codeKey = c => String(c || '').replace(/\D/g, '').replace(/^0(?=\d{13}$)/, '');
const pznOf = code => { const s = String(code || ''); if (/^PZN\d{8}$/.test(s)) return s.slice(3); const d = codeKey(s); return /^4150\d{9}$/.test(d) && pznOk(d.slice(4, 12)) && +d[12] === gtinCheck(d.slice(0, 12)) ? d.slice(4, 12) : ''; };
const codeText = c => pznOf(c) ? 'PZN ' + pznOf(c) : codeKey(c) || String(c || '');
const sameCode = (a, b) => { const pa = pznOf(a), pb = pznOf(b); return pa || pb ? pa === pb : !!codeKey(a) && codeKey(a) === codeKey(b); };
const googleUrl = q => 'https://www.google.com/search?q=' + encodeURIComponent(q);
// a medicine by its name or what the product databases say about it
const MED_WORDS = /\b(\d+ ?(mg|µg|mcg)|comprimat|tablet|kapsel|capsul|drajeu|pastil|plicuri|sirop|saft|tropfen|picaturi|supozit|zapfchen|unguent|salbe|spray nazal|nasenspray|ibuprofen|paracetamol|aspirin|diclofenac|nurofen|algocalmin|no-spa|voltaren|panadol|coldrex|theraflu|fervex|strepsils|olynth|nasivin|otrivin|bepanthen|fenistil|ambroxol|sinupret|grippostad|ben-u-ron|thomapyrin|buscopan|imodium|loperamid|cetirizin|loratadin|omeprazol|pantoprazol|arzneimittel|medicament)/;
const looksMed = pr => !!pr && MED_WORDS.test(norm([pr.name, pr.info, pr.brand].filter(Boolean).join(' ')));
const goHash = h => { if (location.hash === h) render(); else location.hash = h; };
/* 1.5: the square code on a medicine box (in the EU since 2019): product number, batch, expiry date, serial number.
   GS1 (01 GTIN, 17 expiry YYMMDD, 10 batch, 21 serial, 710 PZN) or, in Germany, IFA (9N PPN with the PZN, D expiry,
   1T batch, S serial). 1.5.2: also the PZN barcode (Code 39, „-12345678”) and the NTIN 4150… alone.
   Returns { code, exp, lot, sn, pzn } or null. */
function medCode(raw) {
  let s = String(raw || ''); if (s.startsWith(']d2')) s = s.slice(3);
  const GS = '\x1d', out = {};
  const c39 = s.trim().match(/^(?:PZN\s*[-:]?\s*|-)(\d{7,8})$/i);
  if (c39) { const p = c39[1].padStart(8, '0'); return pznOk(p) ? { code: ntinOf(p), exp: '', lot: '', sn: '', pzn: p } : null; }
  if (/^\d{13,14}$/.test(s.trim())) { const p = pznOf(s.trim()); return p ? { code: ntinOf(p), exp: '', lot: '', sn: '', pzn: p } : null; }
  const day = v => { if (!/^\d{6}$/.test(v)) return ''; const y = 2000 + +v.slice(0, 2), m = +v.slice(2, 4); let d = +v.slice(4, 6);
    if (m < 1 || m > 12) return ''; if (!d) d = new Date(y, m, 0).getDate(); return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
  if (s.startsWith('[)>')) {
    for (const f of s.split(/[\x1d\x1e\x04]/)) {
      if (f.startsWith('9N')) { const m = f.slice(2).match(/^11(\d{8})\d{2}$/); if (m) out.pzn = m[1]; }
      else if (f.startsWith('1T')) out.lot = f.slice(2);
      else if (/^D\d{6}$/.test(f)) out.exp = day(f.slice(1));
      else if (f.startsWith('8P')) out.gtin = f.slice(2);
      else if (/^S./.test(f) && !out.sn) out.sn = f.slice(1);
    }
  } else if (/^01\d{14}/.test(s)) {
    let i = 0;
    while (i < s.length) {
      if (s[i] === GS) { i++; continue; }
      const ai2 = s.slice(i, i + 2), ai3 = s.slice(i, i + 3);
      if (ai2 === '01') { out.gtin = s.slice(i + 2, i + 16); i += 16; }
      else if (ai2 === '17') { out.exp = day(s.slice(i + 2, i + 8)); i += 8; }
      else if (ai2 === '10' || ai2 === '21' || /^71[0-4]$/.test(ai3)) {
        const st = i + (ai2 === '10' || ai2 === '21' ? 2 : 3), j = s.indexOf(GS, st), v = s.slice(st, j < 0 ? undefined : j);
        if (ai2 === '10') out.lot = v; if (ai2 === '21') out.sn = v; if (ai3 === '710') out.pzn = v;
        i = j < 0 ? s.length : j + 1;
      } else break;
    }
  } else return null;
  const g = out.gtin && codeKey(out.gtin), pzn = pznOk(out.pzn || '') ? out.pzn : pznOf(g);
  const code = pzn ? ntinOf(pzn) : g;
  return code && (out.exp || out.lot || pzn) ? { code, exp: out.exp || '', lot: out.lot || '', sn: out.sn || '', pzn } : null;
}
function stockRow(it) {
  const all = [it, ...twinsOf(it)], min = Math.max(0, ...all.map(x => +x.min_qty || 0)); if (!min) return '';
  const total = all.reduce((a, x) => a + (+x.qty || 0), 0), low = total < min, listed = all.some(x => x.restock);
  return `<div class="stock ${low ? 'low' : ''}"><div class="grow small">${I.cart} Stoc: <b>${total}</b>${all.length > 1 ? ' în total' : ''} · minim ${min}${listed ? `<br><span>Pe lista de cumpărături${S.shopList ? ' „' + esc(S.shopList) + '”' : ''}</span>` : low ? '<br><span>Intră pe lista de cumpărături când e semnal</span>' : ''}</div>
    <button class="chip" data-act="stock-dec" data-id="${esc(it.id)}" aria-label="Am folosit unul">−1</button><button class="chip" data-act="stock-inc" data-id="${esc(it.id)}" aria-label="Am pus unul">+1</button></div>`;
}

// ---------------- 1.5: all things in one table ----------------
const SORTS = { name: it => norm(it.name), qty: it => +it.qty || 0, where: it => norm(pathOf(it.location_id) || '~'), added: it => it.created || 0, cond: it => norm((it.cond || '') + (it.out_note ? ' scos' : '')) || '~' };
function vAll() {
  const st = JSON.parse(localStorage.getItem('allSort') || '{"k":"added","dir":-1}'), f = norm(S.allQ || '').trim();
  let rows = S.items.filter(it => it.kind !== 'lucrare' && (!S.site || String(siteOf(it.location_id)?.id) === String(S.site)));
  if (f) rows = rows.filter(it => f.split(/\s+/).every(w => norm(`${it.name} ${it.tags || ''} ${it.description || ''} ${pathOf(it.location_id)} ${it.cond || ''}`).includes(w)));
  const val = SORTS[st.k] || SORTS.added;
  rows.sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * st.dir || norm(a.name).localeCompare(norm(b.name)); });
  const th = (k, t, cls = '') => `<th class="${cls}"><button data-act="all-sort" data-id="${k}" class="${st.k === k ? 'on' : ''}" aria-sort="${st.k === k ? (st.dir > 0 ? 'ascending' : 'descending') : 'none'}">${t}${st.k === k ? (st.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
  const day = ts => ts ? new Date(ts * 1000).toLocaleDateString('ro-RO', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '';
  const MAX = 400;
  return `<div class="row">${backBtn()}<h2 class="grow">Toate obiectele</h2><span class="muted">${rows.length}</span></div>
    <div class="search">${I.search}<input id="all-q" type="search" placeholder="Filtrează: nume, loc, stare…" value="${esc(S.allQ || '')}" aria-label="Filtrează" autocomplete="off"></div>
    ${siteChips()}
    <div class="tbl-wrap"><table class="tbl"><thead><tr>${th('name', 'Nume')}${th('qty', 'Buc.', 'n')}${th('where', 'Unde')}${th('added', 'Adăugat')}${th('cond', 'Stare')}</tr></thead>
    <tbody>${rows.slice(0, MAX).map(it => { const l = loc(it.location_id);
      return `<tr><td><a href="#item/${esc(it.id)}">${esc(it.name)}</a></td><td class="n">${+it.qty || 0}</td>
        <td>${l ? `${l.kind === 'box' && l.code ? `<b>${esc(l.code)}</b> ` : ''}${esc(placeTitle(l))}<span class="muted"> · ${esc(siteOf(l.id)?.name || '')}</span>` : '<span class="muted">fără loc</span>'}</td>
        <td class="muted">${day(it.created)}</td><td>${esc([it.cond, it.out_note && 'scos ' + it.out_note].filter(Boolean).join(' · '))}</td></tr>`; }).join('')}</tbody></table></div>
    ${rows.length > MAX ? `<div class="muted small">Arăt primele ${MAX}. Filtrează ca să le vezi pe celelalte.</div>` : ''}`;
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
  if (t.id === 'all-q') { S.allQ = t.value; render(); return; }
  if (t.id === 'p-name' && S.pending) { S.pending.name = t.value; S.pending.nameTyped = !!t.value.trim(); }
  if (t.id === 'p-desc' && S.pending) S.pending.description = t.value;
  if (t.id === 'p-set' && S.pending) S.pending.set = t.value;
  if (t.id === 'p-note' && S.pending) S.pending.note = t.value;
  if (t.id === 'p-qty' && S.pending) S.pending.qty = +t.value || 1;
  if (t.dataset.mb && S.pending) { const ps = pendPacks(S.pending), q = ps[+t.dataset.i]; if (q) { q[t.dataset.mb] = t.dataset.mb === 'exp' ? fromMonth(t.value, t.dataset.old) : t.value; S.pending.packsTouched = true; } }
  if (t.dataset.xk && t.dataset.scope === 'p' && S.pending && t.type !== 'checkbox') (S.pending.extra ||= {})[t.dataset.xk] = t.type === 'number' && t.value !== '' ? +t.value : t.value;
  if (t.dataset.cf && t.dataset.scope === 'p' && S.pending && !t.dataset.month) S.pending[t.dataset.cf] = t.value;   // 1.5.8: kept when the kind changes
  if ((['what', 'end1', 'end2', 'length', 'mat', 'head', 'finish'].includes(t.dataset.xk) || t.dataset.cf === 'size') && ['p', 'i'].includes(t.dataset.scope)) autoThingName(t.dataset.scope);   // 1.5.7, 1.5.8
  if (t.dataset.xk === 'form' && t.dataset.scope === 'p' && S.pending) {   // 1.5.6: counted or not; the boxes and their dates stay
    const u = medPieces(S.pending), of = +S.pending.extra?.pack || '';
    if (S.pending.packs) S.pending.packs = S.pending.packs.map(q => u ? { ...q, n: q.n ?? of, of: q.of ?? of } : (({ n, of, ...r }) => r)(q));
    render(); return;
  }
  if (t.id === 'pf-code' && S.placeDraft) S.placeDraft.autoCode = false;
  if (t.id === 'fe-text' && S.front) S.front.text = t.value;
  if (t.dataset.fe && S.front) { const f = S.front.cols[+t.dataset.c]?.[+t.dataset.r]; if (f) f[t.dataset.fe] = Math.max(+t.min || 0, Math.min(12, Math.round(+t.value) || 0)); }
  if (t.id === 'pr-name' && S.product) S.product.name = t.value;
  if (t.id === 'pr-desc' && S.product) S.product.desc = t.value;
  if (t.id === 'pr-photo' && S.product) S.product.photo = t.checked;
  if (t.id === 'q3d') { S.q3d = t.value; render(); return; }
  if (t.id === 'ad-title') { const n = $('#ad-n'); if (n) n.textContent = t.value.length; return; }
  if (t.id === 'docq') { S.docQ = t.value; render(); return; }
  if (t.id === 'dl-q' && S.docLink) { S.docLink.q = t.value; render(); return; }
  if (t.id?.startsWith('tk-') && S.task) { S.task[{ 'tk-name': 'name', 'tk-desc': 'desc', 'tk-parts': 'parts', 'tk-cost': 'cost', 'tk-due': 'due' }[t.id]] = t.value; }
  if (t.dataset.scope === 'p' && S.pending) {
    if (t.dataset.xk) { const x = S.pending.extra ||= {}; const v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? (t.value === '' ? '' : +t.value) : t.value; if (v === '' || v === false) delete x[t.dataset.xk]; else x[t.dataset.xk] = v; }
    if (t.dataset.cf) S.pending[t.dataset.cf] = t.value;
  }
  if (a === 't-name') {
    S.triage.items[i].name = t.value;
    const st = triageState(S.triage), btn = $('#view [data-act=t-save]');
    if (btn) { btn.disabled = !st.ready; btn.textContent = saveLabel(st.n); }
  }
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
  if (a === 'sel-chk' && S.sel) { const arr = t.dataset.k === 'loc' ? S.sel.locs : S.sel.items; const v = String(t.dataset.id); if (t.checked) { if (!arr.includes(v)) arr.push(v); } else arr.splice(arr.indexOf(v), 1); render(); }
  if (a === 'cond-set') { enqueue({ t: 'patch', id: t.dataset.id, data: { cond: t.value } }); }
  if (a === 'cond-note') { enqueue({ t: 'patch', id: t.dataset.id, data: { cond_note: t.value.trim() } }); }
  if (t.id === 'tk-due' && S.task) S.task.due = t.value;
  if (a === 'nt-chk' && S.notify) S.notify.targets = [...document.querySelectorAll('[data-act="nt-chk"]:checked')].map(x => x.value);
  if (t.dataset.kind === 'p' && S.pending) { S.pending.kind = t.value; const car = S.pending.extra?.car; S.pending.extra = t.value === 'roti' && car ? { car } : t.value === 'aliment' ? { made: todayIso() } : {}; render(); }
  if (t.dataset.kind === 'i') { const id = decodeURIComponent(location.hash.slice(6)); saveItemForm(id, t.value).then(() => render()); }
  if (t.id === 'pf-parent' && S.placeDraft) { readPlaceForm(); render(); }
  if (a === 'fe-kind' && S.front) { const f = S.front.cols[+t.dataset.c]?.[+t.dataset.r]; if (f) { feRead(); f.kind = t.value; render(); } }
  if (t.dataset.fe && S.front) render();   // the drawing shows the new number
  if (a === 'mail-share') {   // 1.7.3: the acts from my mail, seen also by those who see my places
    api('api/mail/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share: t.checked }) })
      .then(async () => { await loadMail(); await loadSnapshot(); render(); toast(t.checked ? 'Actele din mail le văd acum și cei care îți văd locurile' : 'Actele din mail le vezi doar tu'); })
      .catch(err => { t.checked = !t.checked; toast(err.status ? err.message : 'Merge doar cu semnal'); });
  }
  if (a === 'share') {
    api('api/profiles/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share: t.checked }) })
      .then(s => { useSnapshot(s); toast(t.checked ? 'Familia vede acum și locurile tale' : 'Locurile tale le vezi doar tu'); render(); })
      .catch(err => { t.checked = !t.checked; toast(err.status ? err.message : 'Merge doar cu semnal'); });
  }
});
async function saveItemForm(id, kind) {
  const price = $('#i-price').value.trim();
  const k = kind ?? $('[data-kind="i"]')?.value ?? '';
  const min = parseInt($('#i-min')?.value || '', 10) || null, q = parseInt($('#i-qty').value, 10);
  await enqueue({ t: 'patch', id, data: { name: $('#i-name').value.trim(), description: $('#i-desc').value.trim(), qty: q > 0 || (q === 0 && min) ? q : 1, min_qty: min, tags: $('#i-tags').value.trim(), set_name: $('#i-set').value.trim(),
    note: $('#i-note').value.trim(), ean: $('#i-ean').value.replace(/\D/g, ''),
    bought: $('#i-bought').value, price: price === '' ? null : +price, shop: $('#i-shop').value.trim(), warranty_until: $('#i-warranty').value,
    kind: k, extra: { ...refsOf(itemOf(id), k), ...readKind('i'), facts: $('#view [data-fact]') ? readFacts() : itemOf(id)?.extra?.facts }, ...readCommon('i') } });
}
// the fields of a kind that the form does not show (the invoice linked to a job), as they are now
const refsOf = (it, k) => Object.fromEntries((S.kinds[k]?.fields || []).filter(f => (f.type === 'ref' || f.type === 'packs' || f.type === 'obj') && it?.extra?.[f.k] != null).map(f => [f.k, it.extra[f.k]]));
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
    case 'i-used': { const it = itemOf(id); if (!it) break; await enqueue({ t: 'patch', id: it.id, data: { used: Math.round(nowS()) } }); toast('Notat: l-ai folosit azi'); break; }
    case 'i-when': { const it = itemOf(id); if (it) await askWhen(it); break; }
    case 'i-fate': case 'o-what': { const it = itemOf(id); if (it) await askFate(it); break; }
    case 'i-fate-set': { const it = itemOf(id); if (it) await setFate(it, el.dataset.f); break; }
    case 'more': {
      if (el.dataset.m === 'loc') { const l = loc(id); if (l) menuSheet(cap(kindArt(l)) + ' „' + placeTitle(l) + '”', placeMenu(l)); }
      else if (el.dataset.m === 'item') { const it = itemOf(id); if (it) menuSheet(it.name, itemMenu(it)); }
      else if (el.dataset.m === 'home') menuSheet('Mai mult', homeMenu());
      break;
    }
    case 'tree': { const k = String(id); treeOpen.has(k) ? treeOpen.delete(k) : treeOpen.add(k); localStorage.setItem('treeOpen', JSON.stringify([...treeOpen])); render(); break; }
    case 'tree-all': { if (treeOpen.size) treeOpen.clear(); else S.locations.forEach(l => { if (l.kind !== 'site' && kidsOf(l.id).length) treeOpen.add(String(l.id)); }); localStorage.setItem('treeOpen', JSON.stringify([...treeOpen])); render(); break; }
    case 'o-span': localStorage.setItem('unusedMonths', id); render(); break;
    case 'o-gone': { const it = itemOf(id); if (!it) break;
      if (!await sure(`Ștergi „${it.name}” din inventar? Nu-l mai ai.`, 'Da, șterge-l', { text: BIN_TEXT })) break;
      await delItem(it, 'Șters din inventar. Stă 30 de zile în coș.'); break; }
    case 'mv-trip': { const to = +el.dataset.to || el.dataset.to;
      if (el.dataset.k === 'item') await enqueue({ t: 'patch', id, data: { trip_to: to } }); else await enqueue({ t: 'loc', data: { id: +id || id, trip_to: to } });
      toast(`Pe lista de drum: du în ${pathOf(to)}`); break; }
    case 'mv-off': { const off = JSON.parse(localStorage.getItem('moveOff') || '{}'); off[el.dataset.k + ':' + id] = nowS(); localStorage.setItem('moveOff', JSON.stringify(off)); render(); break; }
    case 'mv-ai': {
      if (!online()) { toast('Propunerile AI-ului au nevoie de semnal'); break; }
      S.reorg = { ...(S.reorg || {}), loading: true, error: '' }; render();
      try { const r = await api('api/ai/reorg', { method: 'POST' }); S.reorg = { moves: r.moves || [], tips: r.tips || [] }; }
      catch (err) { S.reorg = { error: err.message }; }
      if (location.hash === '#mutari') render(); break; }
    case 'ad-gen': { const it = itemOf(id); if (!it) break;
      if (!online()) { toast('Anunțul îl scrie AI-ul: are nevoie de semnal'); break; }
      if (!realItem(it)) { toast('Mai așteaptă puțin: lucrul încă se trimite'); break; }
      S.adBusy = String(it.id); render();
      try { const r = await api('api/ai/ad/' + it.id, { method: 'POST' }); const x = itemOf(it.id); if (x) x.ad = r.ad; } catch (err) { toast(err.message); }
      S.adBusy = null; if (location.hash === '#anunt/' + it.id) render(); break; }
    case 'ad-copy': { await saveAd(id); const ad = itemOf(id)?.ad; if (!ad) break; const title = el.dataset.k === 'title';
      toast(await copyText(title ? ad.title : ad.text) ? (title ? 'Titlul e copiat' : 'Textul e copiat') : 'Nu pot copia aici: ține apăsat pe text și copiază-l'); break; }
    case 'ad-photos': { await saveAd(id); const it = itemOf(id); if (it) await sharePhotos(it); break; }
    case 'ad-open': saveAd(id); break;
    case 'ad-listed': await saveAd(id, { listed: Math.round(nowS()) }); render(); toast('Notat: anunțul e online'); break;
    case 'ad-sold': { const it = itemOf(id); if (!it) break; await saveAd(id);
      if (!await sure(`Vândut! Scot „${it.name}” din inventar?`, 'Da, l-am vândut')) break;
      await delItem(it, 'Felicitări! L-am scos din inventar', () => {}); location.hash = '#ordine'; break; }
    case 'site': S.site = id ? +id || id : null; localStorage.setItem('site', JSON.stringify(S.site)); render(); break;
    case 'clearphoto': S.photoHits = null; render(); break;
    case 'ph-add': case 'ph-addelse': { const h = S.photoHits; if (!h) break;
      S.pending = { blob: h.blob, thumbUrl: h.thumbUrl, name: h.name || '', qty: 1, target: a === 'ph-add' ? h.place_id : null, loading: false, suggestions: [], kind: '', extra: {} };
      if (a === 'ph-addelse') offlineSuggest(); S.photoHits = null; location.hash = '#new'; break; }
    case 'findphoto': findByPhoto(); break;
    case 'voice': voice(); break;
    case 'l-voice': voice(id); break;
    case 'plan': startPlan(); break;
    case 'plan-create': createFromPlan(); break;
    case 'p-target': S.pending.target = id; S.pending.nb_pick = false; render(); break;
    case 'p-newbox': if (S.pending?.new_box) { S.pending.nb_pick = true; S.pending.target = null; render(); } break;   // 1.5.5: made on saving
    case 'p-nbundo': if (S.pending) { S.pending.nb_pick = false; render(); } break;
    case 'p-save': savePending(); break;
    case 'p-retry': retryIdentify(); break;
    case 'p-split': splitPending(); break;
    case 'p-one': if (S.pending) { keepPending(S.pending); S.pending.oneThing = true; render(); } break;
    case 't-retry': retryTriage(); break;
    case 's-retry': retryScan(); break;
    case 'pick': { const p = S.pending; openPicker({ back: '#new', title: 'Unde pui obiectul?', allowSite: true, onOk: async lid => {
      location.hash = '#new'; const t = await askSpot(lid); if (S.pending !== p) return; p.target = t; p.nb_pick = false; render(); } }); break; }
    case 'pk-sel': S.picker.sel = id; render(); break;
    case 'pk-ok': { const lid = S.picker.sel; touchRecent(lid); S.picker.onOk(lid); break; }
    case 'pk-qr': { const l = await scanCode(tmp => { S.picker.sel = tmp; location.hash = '#pick'; }); if (l) { S.picker.sel = l.id; render(); } break; }
    case 'mb-new': newPlace(S.site, '', tmp => { S.picker.sel = tmp; location.hash = '#pick'; }, '#pick'); break;
    case 't-move': openPicker({ back: '#triage', title: 'Unde pui „' + (S.triage.items[i].name || 'asta') + '”?', allowSite: true, onOk: lid => { Object.assign(S.triage.items[i], { picked: lid, location_id: lid, new_box: null }); location.hash = '#triage'; } }); break;
    case 't-all': openPicker({ back: '#triage', title: 'Unde pui tot ce n-are loc?', allowSite: true, onOk: lid => { S.triage.items.forEach(x => { if (!x.location_id && x.new_box == null) Object.assign(x, { picked: lid, location_id: lid }); }); location.hash = '#triage'; } }); break;
    case 't-mode': { const t = S.triage; if (!t) break; t.mode = id; applyTriageMode(t); if (id === 'here' && !t.here) pickHere(t); else render(); break; }
    case 't-here': if (S.triage) pickHere(S.triage); break;
    case 't-addrow': if (S.triage) { S.triage.items.push({ name: '', qty: 1, on: true }); applyTriageMode(S.triage); render(); } break;
    case 't-nbflat': {   // 1.5.5: no new box after all: the things go straight into the place the box would have stood in
      const t = S.triage, nb = t?.new_boxes.find(x => String(x.key) === String(el.dataset.key)); if (!nb || !loc(nb.parent_id)) break;
      t.items.forEach(x => { if (!x.location_id && String(x.new_box) === String(nb.key)) Object.assign(x, { picked: nb.parent_id, location_id: nb.parent_id, new_box: null }); });
      render(); break;
    }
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
    case 'l-full': {
      const l = loc(id), full = l.full ? 0 : 1; await enqueue({ t: 'loc', data: { id: l.id, full } });
      if (full && l.kind === 'folder' && !nextFolder(l)) {   // 1.5.9: a full folder goes on in a second one, or goes to the archive
        const c = await choose(`„${placeTitle(l)}” e plin. Ce faci cu el?`, [['cont', `Încep „${contName(l.name)}”, lângă el`], ['move', 'Îl mut într-o cutie de arhivă'], ['none', 'Nimic acum']],
          'Actele noi de felul lui merg apoi în dosarul nou; aplicația le știe pe amândouă.');
        if (c === 'cont') { const t = await contFolder(l); if (t) { location.hash = '#loc/' + t; toast(`„${contName(l.name)}” e gata, lângă „${placeTitle(l)}”`, 4000); } }
        else if (c === 'move') movePlace(l.id);
      } else if (full && l.kind === 'folder') toastAction('Dosarul e plin. Îl pui într-o cutie de arhivă?', 'Mută-l', () => movePlace(l.id));
      break;
    }
    case 'l-move': movePlace(id); break;
    case 'l-child': newPlace(id, '', null, '#loc/' + id); break;
    case 'l-print': printPlaces([id]); break;
    case 'l-code': placeLabel(id); break;
    case 'print-blank': printBlank(); break;
    case 'print-test': { const st = sites()[0]; InvPrint.open([{ code: (st?.code || 'K') + '-01', title: 'Etichetă de probă: unelte electrice', sub: st?.name || 'Keller' }], { sheet: () => pageUrl('labels', { test: 1 }) }); break; }
    case 'pf-kind': {
      readPlaceForm(); const d = S.placeDraft; if (!d) break;
      const k = BOX_FORMS[id] ? 'box' : id; d.kind = k; d.form = BOX_FORMS[id] ? id : '';
      if (k === 'box' && !d.code) { d.code = nextCode(d.parent_id); d.autoCode = true; } else if (k !== 'box' && d.autoCode) { d.code = ''; d.autoCode = false; }
      render(); break;
    }
    case 'pf-order': readPlaceForm(); if (S.placeDraft) S.placeDraft.order = id; render(); break;
    case 'pf-front': readPlaceForm(); if (S.placeDraft) S.placeDraft.front = !!id; render(); break;
    case 'pf-dir': readPlaceForm(); if (S.placeDraft) S.placeDraft.dir = id; render(); break;
    case 'r-bay': addBay(id); break;
    case 'r-copy': copyRack(id); break;
    case 'r-labels': rackLabels(id); break;
    // 1.5.2: the front of a cupboard
    case 'fe-ai': readFront(); break;
    case 'fe-ask-ai': readFront(null, true); break;
    case 'fe-photo': { const blob = await camera('photo', 'Fotografiază dulapul din față, să se vadă tot'); if (blob && blob !== 'skip') readFront(blob); break; }
    case 'fe-add': case 'fe-addcol': case 'fe-copy': case 'fe-rmcol': case 'fe-up': case 'fe-down': case 'fe-rm': {
      const F = S.front; if (!F) break; feRead();
      const c = +el.dataset.c, r = +el.dataset.r, col = F.cols[c];
      if (a === 'fe-add' && col) col.push({ kind: el.dataset.k, drawers: 0, shelves: 0 });
      if (a === 'fe-addcol') F.cols.push([]);
      if (a === 'fe-copy' && col) F.cols.push(col.map(f => ({ kind: f.kind, drawers: +f.drawers || 0, shelves: +f.shelves || 0 })));
      if (a === 'fe-rmcol') F.cols.splice(c, 1);
      if ((a === 'fe-up' && r > 0) || (a === 'fe-down' && col && r < col.length - 1)) { const j = a === 'fe-up' ? r - 1 : r + 1; [col[r], col[j]] = [col[j], col[r]]; }
      if (a === 'fe-rm' && col && !col[r]?.full) col.splice(r, 1);
      render(); break;
    }
    case 'fe-save': saveFront(); break;
    case 'front-labels': frontLabels(id); break;
    case 'pf-kinds': readPlaceForm(); if (S.placeDraft) S.placeDraft.showKinds = true; render(); break;
    case 'l-del': deletePlace(id); break;
    case 'l-level': addLevel(id, el.dataset.k); break;
    case 'l-kidphotos': {
      let n = 0;
      for (const k of stackOf(loc(id))) {
        const ph = await camera('photo', `${placeTitle(k)} (${posText(k)}): fotografiază-l deschis, să se vadă ce e în el. „Închide” oprește.`); if (!ph) break;
        await enqueue({ t: 'loc', data: { id: k.id }, blob: ph, thumbUrl: await blobToDataUrl(await shrink(ph, 480, 0.7)) }, () => {}); n++;
      }
      if (n) toast(`${n} ${n === 1 ? 'poză se trimite' : 'poze se trimit'}`); render(); break;
    }
    case 'sel-start': S.sel = { at: String(id), items: [], locs: [] }; render(); break;
    case 'sel-cancel': S.sel = null; render(); break;
    case 'sel-move': {
      const sl = S.sel; if (!sl) break; const n = sl.items.length + sl.locs.length; if (!n) break;
      openPicker({ back: '#loc/' + sl.at, title: `Unde muți ${n === 1 ? 'ce ai bifat' : 'cele ' + n}?`, allowSite: true, containersOnly: sl.locs.length > 0,
        exclude: [...sl.locs, ...sl.locs.flatMap(x => descOf(x).map(d => d.id))], onOk: async lid => {
          for (const iid of sl.items) await enqueue({ t: 'patch', id: iid, data: { location_id: lid, out_note: '' } }, () => {});
          for (const pid of sl.locs) await enqueue({ t: 'loc', data: { id: pid, parent_id: lid } }, () => {});
          S.sel = null; touchRecent(lid); toast(`Am mutat ${n === 1 ? 'unul' : n} în ${placeTitle(loc(lid))}`);
          if (location.hash === '#loc/' + lid) render(); else location.hash = '#loc/' + lid;
        } });
      break;
    }
    case 'mk-cur': if (S.marks) S.marks.cur = id; render(); break;
    case 'mk-tap': {
      const m = S.marks, img = el.querySelector('img'); if (!m || !m.cur || !img) break;
      const r = img.getBoundingClientRect(); const cl = v => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
      m.draft[String(m.cur)] = [cl((e.clientX - r.left) / r.width * 100), cl((e.clientY - r.top) / r.height * 100)];
      const l = loc(m.id), st = stackOf(l), ks = [...st, ...kidsOf(m.id).filter(k => !st.includes(k))];
      m.cur = ks.find(k => !m.draft[String(k.id)])?.id ?? m.cur; render(); break;
    }
    case 'mk-clear': if (S.marks?.cur) delete S.marks.draft[String(S.marks.cur)]; render(); break;
    case 'mk-save': { const m = S.marks; if (!m) break; S.marks = null; await enqueue({ t: 'loc', data: { id: m.id, extra: { marks: m.draft } } }, () => {}); toast('Salvat'); location.hash = '#loc/' + m.id; break; }
    case 'pf-size': readPlaceForm(); if (S.placeDraft) S.placeDraft.size = id; render(); break;
    case 'pf-owner': readPlaceForm(); if (S.placeDraft) S.placeDraft.profile = id || ''; render(); break;
    case 'pf-save': savePlace(); break;
    case 'print-auto-off': localStorage.removeItem('print-auto'); toast('De acum te întreb la fiecare tipărire'); render(); break;   // 1.5.18
    case 'share-hide': {   // 1.5.18: my places shared with the family, but not with him
      const mine = S.ingress ? S.meProfile : S.profile, me = S.profiles.find(p => p.id === mine); if (!me) break;
      const h = new Set(me.hide_from || []); h.has(id) ? h.delete(id) : h.add(id);
      try { useSnapshot(await api('api/profiles/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share: true, hide_from: [...h] }) })); toast(h.has(id) ? `${profName(id)} nu mai vede locurile tale` : `${profName(id)} vede și locurile tale`); }
      catch (err) { toast(err.status ? err.message : 'Merge doar cu semnal'); }
      render(); break;
    }
    case 'who': S.profile = id || ''; localStorage.setItem('profile', S.profile); localStorage.setItem('who-asked', '1'); await loadSnapshot(); render(); break;
    case 'look': localStorage.setItem('look', id); applyLook(); render(); break;
    case 'cb-3d': S.cb3d = !S.cb3d; render(); break;   // 1.6.0: the cupboard in 3D, in the other looks too
    case 'theme': localStorage.setItem('theme', id); applyLook(); render(); break;
    case 'r3d': { S.rot3d = +id ? Math.max(-60, Math.min(60, (S.rot3d ?? -18) + +id)) : 0; document.querySelector('.rig')?.style.setProperty('--ry', S.rot3d + 'deg'); break; }
    case 'gal': (S.galIdx ||= {})[id] = +i; paintGallery(id); break;
    case 'i-photo': {
      const act = itemOf(id)?.kind === 'act';
      const ph = await camera('photo', act ? 'Încă o pagină a actului' : 'Încă o poză: altă parte, eticheta, accesoriile', { hi: act }); if (!ph) break;
      const it = S.items.find(x => String(x.id) === String(id)), ai = !it?.extra?.no_ai;
      await enqueue({ t: 'iphoto', id, read: ai ? 1 : 0, blob: await shrink(ph, act ? 2400 : 1600, act ? 0.85 : 0.82), thumbUrl: await blobToDataUrl(await shrink(ph, 480, 0.7)) }, () => {});
      if (it) (S.galIdx ||= {})[id] = nPhotos(it) - 1;
      toast(!S.online ? 'Poza se trimite când revine semnalul' : ai ? 'Poza se trimite. AI-ul o citește și completează ce lipsește.' : 'Poza se trimite', 4000); paintGallery(id); break;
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
    case 'i-ean-scan': await eanScan(id); break;
    case 'dictate': dictate(document.getElementById(el.dataset.for), el); break;
    case 'pr-add': addProduct(); break;
    case 'pr-no': if (S.product) { Object.assign(S.product, { no: true, name: '' }); render(); $('#pr-name')?.focus(); } break;
    case 'pr-search': { const n = ($('#pr-name')?.value || S.product?.data?.product?.name || '').trim(); if (!n) break; S.q = n; S.photoHits = null; location.hash = ''; break; }
    case 'l-photo': { const ph = await camera('photo', loc(id)?.kind === 'car' ? 'Fotografiază mașina, din față sau dintr-o parte' : 'Fotografiază locul întreg (ex. dulapul deschis, tot raftul)'); if (ph) { await enqueue({ t: 'loc', data: { id }, blob: ph, thumbUrl: await blobToDataUrl(await shrink(ph, 1200, 0.75)) }); toast('Poza se trimite'); } break; }
    case 'l-nfc': { toast('Apropie telefonul de tag-ul NFC…', 6000); try { const sn = await readNfc(); await enqueue({ t: 'loc', data: { id, nfc: sn } }); toast('Tag legat'); } catch (err) { toast('NFC: ' + err.message); } break; }
    case 'newsite': S.placeDraft = { id: null, kind: 'site', name: '', code: '', conditions: '', back: '#places', after: () => { location.hash = '#places'; } }; if (location.hash === '#place/new') render(); else location.hash = '#place/new'; break;
    case 'i-savetext': await saveItemForm(id); toast('Salvat'); break;
    case 'i-receipt': { const ph = await camera('photo', 'Fotografiază bonul, să se vadă data și prețul'); if (ph) { await enqueue({ t: 'rcpt', id, blob: ph }); toast(S.online ? 'AI-ul citește bonul…' : 'Bonul se trimite când revine netul'); } break; }
    case 'i-trip': openPicker({ back: '#item/' + id, title: 'Unde trebuie dus?', allowSite: true, onOk: async lid => { await enqueue({ t: 'patch', id, data: { trip_to: lid } }); location.hash = '#item/' + id; } }); break;
    case 'l-trip': openPicker({ back: '#loc/' + id, title: 'Unde trebuie dusă ' + (loc(id).code || loc(id).name) + '?', containersOnly: true, allowSite: true, exclude: [id, ...descOf(id).map(x => x.id)], onOk: async pid => { if (String(pid) === String(id)) return; await enqueue({ t: 'loc', data: { id, trip_to: pid } }); location.hash = '#loc/' + id; } }); break;
    case 'trip-rm': if (el.dataset.k === 'item') await enqueue({ t: 'patch', id, data: { trip_to: null } }); else await enqueue({ t: 'loc', data: { id, trip_to: null } }); break;
    case 'dismiss-already': S.dismissed = [...S.dismissed, id].slice(-100); localStorage.setItem('dismissed', JSON.stringify(S.dismissed)); render(); break;
    case 'i-move': await moveItem(id); break;
    case 'i-out': { const it = S.items.find(x => String(x.id) === String(id)); const note = it.out_note ? '' : await ask('La cine sau unde e acum? (ex. la vecin, în mașină)', S.me ? 'la ' + S.me : 'la mine'); if (note === null) break;
      await enqueue({ t: 'patch', id, data: { out_note: note, ...(!note && loanOf(it) ? { loan: null } : {}) } }); break; }
    case 'i-join': await joinMed(id); break;   // 1.5.6: the same medicine written twice
    case 'i-del': { const it = itemOf(id); if (!it) break;
      if (await sure(`Ștergi „${it.name}” din inventar?`, 'Șterge', { danger: true, text: BIN_TEXT })) { await delItem(it, undefined, () => {}); leaveItem(it); } break; }
    case 'fav': { const on = !favOn(id); await enqueue({ t: 'fav', ref: id, on }); toast(on ? 'La favorite: apare sus, pe prima pagină' : 'Scos de la favorite'); break; }
    case 'tr-restore': await binRestore(id); break;
    case 'tr-purge': await binPurge(id); break;
    case 'tr-empty': await binPurge('all'); break;
    case 'i-twin': { const it = itemOf(id); if (!it) break;
      openPicker({ back: '#item/' + id, title: `Unde mai ai „${it.name}”?`, allowSite: true, exclude: [it.location_id], onOk: async lid => {
        const pk = packsOf(it), of = +it.extra?.pack || 0;
        const n = await askCount(`Câte ${pk ? 'cutii' : 'bucăți'} sunt în ${placeTitle(loc(lid))}?`, 0);
        location.hash = '#item/' + id; if (!n) return;
        await addTwin(it, lid, n, pk ? Array.from({ length: n }, () => (of ? { n: of, of } : {})) : null); render();
        toast(`Notat: ${pk ? nr(n, 'cutie', 'cutii') : n} în ${placeTitle(loc(lid))}`);
      } }); break; }
    case 'i-lend': case 'i-borrowed': { const it = itemOf(id); if (it) await lend(it, a === 'i-lend' ? 'out' : 'in'); break; }
    case 'loan-due': { const it = itemOf(id), ln = loanOf(it); if (!ln) break; const due = await askDue(ln.dir, ln.due); if (due === null) break;
      const loan = { ...ln }; if (due) loan.due = due; else delete loan.due; await enqueue({ t: 'patch', id: it.id, data: { loan } }); break; }
    case 'loan-back': { const it = itemOf(id); if (!it) break; await enqueue({ t: 'patch', id: it.id, data: { loan: null, out_note: '' } }); toast('Notat: e înapoi'); break; }
    case 'loan-return': { const it = itemOf(id), ln = loanOf(it); if (!ln) break;
      if (!await sure(`L-ai dat înapoi lui ${ln.to}? Îl scot din inventar.`, 'Da, scoate-l', { text: BIN_TEXT })) break;
      await delItem(it, `Dat înapoi lui ${ln.to}: l-am scos din inventar`, () => {}); if (location.hash.startsWith('#item/')) leaveItem(it); else render(); break; }
    case 'stock-dec': case 'stock-inc': { const it = itemOf(id); if (!it) break;
      await enqueue({ t: 'patch', id: it.id, data: { qty: Math.max(0, (+it.qty || 0) + (a === 'stock-inc' ? 1 : -1)) } }); break; }
    case 'all-sort': { const st = JSON.parse(localStorage.getItem('allSort') || '{"k":"added","dir":-1}');
      localStorage.setItem('allSort', JSON.stringify(st.k === id ? { k: id, dir: -st.dir } : { k: id, dir: ['added', 'qty'].includes(id) ? -1 : 1 })); render(); break; }
    case 'car-km': {
      const c = loc(id); const v = await ask('Câți km are mașina acum?', c.extra?.km || '', { num: true }); if (v === null) break;
      const km = parseInt(v.replace(/\D/g, ''), 10); if (!km) { toast('Scrie doar numărul, ex. 115800'); break; }
      await enqueue({ t: 'loc', data: { id: c.id, extra: await carKm(c, km) } }); toast('Notat: ' + fmtKm(km)); break;
    }
    case 'car-oil': {
      const c = loc(id); const v = await ask('Schimb de ulei făcut azi. La câți km?', c.extra?.km || '', { num: true }); if (v === null) break;
      const km = parseInt(v.replace(/\D/g, ''), 10); const x = km ? await carKm(c, km) : { ...(c.extra || {}) };
      x.oil_date = todayIso(); if (km) x.oil_km = km; else delete x.oil_km;
      x.log = [...(x.log || []), { date: todayIso(), what: 'Schimb de ulei', ...(km ? { km } : {}) }];
      await enqueue({ t: 'loc', data: { id: c.id, extra: x } });
      toastAction('Următorul schimb: ' + oilNext(x), 'Adaug factura', () => attachDoc(loc(c.id), { log: x.log.length - 1, what: 'Schimb de ulei' })); break;
    }
    case 'car-tuv': {
      const c = loc(id); const d = new Date(); d.setMonth(d.getMonth() + 24);
      const v = await ask('TÜV făcut. Valabil până în (luna și anul de pe abțibild):', `${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`); if (v === null) break;
      const ym = parseMonth(v); if (!ym) { toast('Scrie ca 12.2028'); break; }
      await enqueue({ t: 'loc', data: { id: c.id, extra: { ...(c.extra || {}), tuv: ym, log: [...(c.extra?.log || []), { date: todayIso(), what: 'TÜV, valabil până în ' + fmtMonth(ym) }] } } }); toast('TÜV până la sfârșitul lui ' + fmtMonth(ym)); break;
    }
    case 'car-swap': swapTires(loc(id)); break;
    case 'car-log': carLog(loc(id)); break;
    case 'svc-done': serviceDone(loc(id), i); break;
    case 'all-hist': S.allHist = true; render(); break;
    case 'all-docs': S.allDocs = true; render(); break;
    case 'h-entry': logEntry(loc(id), i); break;
    case 'car-doc': attachDoc(loc(id)); break;
    case 'car-doclink': S.docLink = { car: String(id), q: '' }; location.hash = '#doclink'; break;
    case 't-doc': { const t = itemOf(id), c = t && loc(t.extra?.car ?? t.location_id); if (c) attachDoc(c, { task: t.id, what: t.name, cost: t.extra?.cost }); break; }
    case 'dl-pick': {
      const s = S.docLink, c = s && loc(s.car); if (!c) break;
      await linkDoc(c, s, id); S.docLink = null; location.hash = '#loc/' + c.id; render();
      toast(s.what ? `Factura e legată de „${s.what}”` : 'Actul e acum la mașină'); break;
    }
    case 'task-done': taskSet(id, 'facut'); break;
    case 'task-doing': taskSet(id, 'in_lucru'); break;
    case 'tk-prio': if (S.task) { S.task.prio = id; render(); } break;
    case 'tk-photo': { const t = S.task; if (!t) break; const b = await camera('photo', 'Fotografiază problema sau ideea'); if (!b || b === 'skip' || S.task !== t) break;
      t.photos.push({ blob: b, thumbUrl: await blobToDataUrl(await shrink(b, 480, 0.7)) }); render(); break; }
    case 'tk-rmphoto': if (S.task) { S.task.photos.splice(+i, 1); render(); } break;
    case 'tk-save': saveTask(); break;
    case 'car-sv-add': { readCarForm(); const pr = SERVICE_PRESETS.find(x => x[0] === id); (S.carDraft.extra.services ||= []).push(pr ? { name: pr[0], ...(pr[1] ? { every_km: pr[1] } : {}), ...(pr[2] ? { every_months: pr[2] } : {}) } : { name: '' }); render(); break; }
    case 'car-sv-rm': readCarForm(); S.carDraft.extra.services.splice(+i, 1); render(); break;
    case 'p-photo': addPendingPhoto(); break;
    case 'p-more': addMorePhoto(); break;
    case 'p-more-del': { const p = S.pending; if (!p) break; keepPending(p); p.more.splice(+el.dataset.i, 1); render(); break; }
    case 'p-notsame': if (S.pending) { S.pending.sameSeen = true; render(); } break;
    case 'p-join': { const p = S.pending, x = p && itemOf(p.same_id); if (!x) break; keepPending(p); await joinPending(x, +p.qty || 1, x.location_id); break; }
    case 'p-ans': {   // 1.5.7: an answer to one of the AI's questions
      const p = S.pending, q = p?.ask?.[+el.dataset.i]; if (!q) break;
      Object.assign(p, readCommon('p')); Object.assign(p.extra ||= {}, readKind('p'));
      const prev = p.answers?.[q.q] || '', v = prev === el.dataset.v ? '' : el.dataset.v;
      (p.answers ||= {})[q.q] = v; applyAnswer(p, q, v, prev); render(); if (q.field) autoThingName('p');
      break;
    }
    case 'exp-in': {   // 1.5.8: food: good for about 3 months… 2 years from the day it was put there (or today)
      const sc = el.dataset.scope, from = $(`[data-scope="${sc}"][data-xk="made"]`)?.value || todayIso();
      const inp = $(`[data-scope="${sc}"][data-cf="expires"]`); if (!inp) break;
      inp.value = addMonths(from, +el.dataset.m); if (sc === 'p' && S.pending) S.pending.expires = inp.value;
      toast(`Expiră cam pe ${fmtDate(inp.value)}`); break;
    }
    case 'l-burst': burstAdd(id); break;
    case 'l-pile': startTriage(id); break;
    case 'l-scan': scanPages(id, ''); break;   // 1.5.9: a binder, sheet after sheet
    case 'l-sort': scanPages(id, 'sort'); break;   // the new papers gathered here, each to its folder
    case 'l-pdf': pdfAdd(id); break;
    case 'l-select': await selectActs(id); break;   // 1.5.17
    case 'pr-act': await printActs([id]); break;
    case 'l-cont': {
      const l = loc(id); if (!l) break; const t = await contFolder(l); if (!t) break;
      if (!l.full) await enqueue({ t: 'loc', data: { id: l.id, full: 1 } }, () => { });
      location.hash = '#loc/' + t; toast(`„${placeTitle(l)}” e marcat plin; actele noi merg în „${contName(l.name)}”`, 5000); break;
    }
    case 'l-inbox': { const l = loc(id); if (!l) break; const on = !l.extra?.inbox; await enqueue({ t: 'loc', data: { id: l.id, extra: { inbox: on ? 1 : '' } } });
      toast(on ? 'Ținut minte: aici se adună hârtiile noi' : 'Nu mai e locul hârtiilor noi'); break; }
    case 'doc-new': newPapers(); break;
    case 'doc-folder': folderNew(); break;
    case 'l-folder': folderNew({ parent: id }); break;
    case 'add-menu': addMenu(); break;
    case 'add-jar': startAdd(null, { kind: 'aliment' }); break;
    case 'add-level': levelNew(); break;
    case 'add-idea': ideaNew(); break;
    case 'add-place': { const k = el.dataset.k;
      if (k === 'cupboard' || k === 'shelf') newPlace(S.site, '', null, '#places', k); else placeNew(k); break; }
    case 'p-spot': { const p = S.pending; if (!p?.target) break; const t = await askSpot(p.target); if (S.pending === p) { p.target = t; render(); } break; }
    case 'doc-scan': { const fs = S.locations.filter(l => l.kind === 'folder' && !virtualOf(l)).map(l => String(l.id));
      if (!fs.length) { folderNew({ why: 'Ca să răsfoiești, fă întâi dosarul.' }); break; }
      const lid = await pickPlace({ title: 'Ce dosar răsfoiești?', prefer: fs }); if (lid == null) break;
      location.hash = '#loc/' + lid; scanPages(lid, ''); break; }
    case 'doc-pdf': pdfAdd(null); break;
    case 'doc-all': S.docAll = true; render(); break;
    case 'mr-more': S.reviewAll = true; render(); break;
    case 'mailmsg-again': S.mailMsg = null; render(); break;   // 1.7.6
    case 'tr-act': translateAct(id, false); break;
    case 'tr-more': translateAct(id, true); break;
    case 'tr-hide': if (S.tr?.[id]) { S.tr[id].hidden = true; render(); } break;
    case 'mr-ok': { const it = itemOf(id); if (!it) break; const x = { ...(it.extra || {}) }; delete x.review;
      await enqueue({ t: 'patch', id: it.id, data: { extra: x } }); toast('Bun: l-am scos de pe lista „De verificat”'); break; }
    case 'mr-move': { const it = itemOf(id); if (!it) break;
      const fs = S.locations.filter(l => l.kind === 'folder' && virtualOf(l)).map(l => String(l.id));
      const lid = await pickPlace({ title: 'În ce dosar îl pui?', prefer: fs, containersOnly: true }); if (lid == null) break;
      const x = { ...(it.extra || {}) }; delete x.review; delete x.to;
      await enqueue({ t: 'patch', id: it.id, data: { location_id: lid, extra: x } }); toast(`Mutat în „${placeTitle(loc(lid))}”`); break; }
    case 'mr-del': { const it = itemOf(id); if (!it) break; await delItem(it, 'Șters din aplicație (în mail rămâne). Stă 30 de zile în coș.'); break; }
    case 'dup-keep': {   // 1.7.7: this one stays, its copies go to the bin
      const g = dupOf(id), keep = itemOf(id); if (!g || !keep) break;
      const others = g.ids.filter(x => String(x) !== String(id)).map(itemOf).filter(Boolean); if (!others.length) break;
      if (!g.sure && !await sure(`Păstrez „${shortName(keep.name)}” și ${others.length === 1 ? 'îl pun pe celălalt' : `le pun pe celelalte ${others.length}`} în coș?`, 'Da',
        { text: 'Par la fel, dar nu sunt sigur: uită-te întâi la ele. În coș stau 30 de zile.' })) break;
      await delMany(others, `Păstrat: „${shortName(keep.name)}”. ${others.length === 1 ? 'Copia e' : `Cele ${others.length} copii sunt`} în coș, 30 de zile.`);
      break;
    }
    case 'dup-all': {   // the sure ones: the one proposed stays in each
      const gs = dupGroups().filter(g => g.sure), drop = gs.flatMap(g => g.ids.filter(x => String(x) !== String(g.keep))).map(itemOf).filter(Boolean);
      if (!drop.length) break;
      if (!await sure(`Păstrez câte unul din ${nr(gs.length, 'act', 'acte')} sigur la fel?`, 'Da',
        { text: `${nr(drop.length, 'copie merge', 'copii merg')} în coș, unde ${drop.length === 1 ? 'stă' : 'stau'} 30 de zile. Rămâne cel propus: cel verificat deja, altfel cel mai vechi.` })) break;
      await delMany(drop, `Gata: ${nr(drop.length, 'copie e', 'copii sunt')} în coș, 30 de zile.`);
      break;
    }
    case 'dup-not': {   // not the same: not shown together again
      if (!S.online) { toast('Merge doar cu semnal'); break; }
      el.disabled = true;
      try {
        S.dupes = { ...(await api('api/acts/dupes/not', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: id.split('-') }) })), at: Date.now() };
        render(); toast('Bine: nu le mai arăt ca fiind la fel.');
      } catch (e) { el.disabled = false; toast(e.message); }
      break;
    }
    case 'mr-all': await reviewAll(); break;
    case 'mail-add': await mailAdd(el); break;
    case 'mail-run': await mailCall(id, 'run', 'POST', null, 'Mă uit acum în căsuță.'); break;
    case 'mail-on': { const a = mailAcc(id); if (a) await mailCall(id, '', 'PATCH', { enabled: !a.enabled }, a.enabled ? 'Oprit: nu mai citesc adresa asta până o pornești.' : 'Pornit.'); break; }
    case 'mail-pass': { const a = mailAcc(id); if (!a) break; const pw = await askSecret(a); if (pw) await mailCall(id, '', 'PATCH', { password: pw }, 'Parola merge. Continui de unde rămăsesem.'); break; }
    case 'mail-since': { const a = mailAcc(id); if (!a) break;
      const v = await choose('De când citesc mailurile?', MAIL_SINCE().map(([v, t]) => [v || 'all', t]), 'Cu o dată nouă mă uit iar prin toată căsuța. Actele aduse deja rămân și nu vin de două ori.'); if (v == null) break;
      await mailCall(id, '', 'PATCH', { since: v === 'all' ? '' : v }, 'Bun. Mă uit iar prin căsuță, cu data nouă.'); break; }
    case 'mail-del': { const a = mailAcc(id); if (!a) break;
      if (!await sure(`Nu mai citesc ${a.address}?`, 'Da, scoate-o', { text: 'Actele aduse până acum rămân în aplicație. În căsuța de mail nu se schimbă nimic.', danger: true })) break;
      await mailCall(id, '', 'DELETE', null, 'Scoasă. Actele aduse rămân.'); break; }
    case 'pg-retry': { el.disabled = true; try { await api(`api/scans/${encodeURIComponent(id)}/read`, { method: 'POST' }); await loadSnapshot(); } catch (e) { toast(e.message); } render(); break; }
    case 'pg-done': {
      const sc = (S.scans || []).find(x => x.b === id); if (sc) sc.seen = true;
      api(`api/scans/${encodeURIComponent(id)}/seen`, { method: 'POST' }).catch(() => { });
      location.hash = sc && sc.place && sc.mode !== 'pdf' && loc(sc.place) ? '#loc/' + sc.place : '#acte'; break;
    }
    case 'pg-go': {   // to the folder the AI says (the next one when it is full; a new one: asked where it stands)
      const it = itemOf(id); if (!it || !hasTo(it)) break;
      const dest = await destOf(it); if (dest == null) break;
      await fileAct(it, dest); render(); toast(`Mutat în „${placeTitle(loc(dest)) || 'dosarul nou'}”`); break;
    }
    case 'pg-stay': { const it = itemOf(id); if (!it) break; const x = { ...(it.extra || {}) }; delete x.to; await enqueue({ t: 'patch', id: it.id, data: { extra: x } }); break; }
    case 'pg-other': {
      const it = itemOf(id); if (!it) break;
      const lid = await pickPlace({ title: `În ce dosar pui „${it.name}”?`, prefer: S.locations.filter(l => l.kind === 'folder').map(l => String(l.id)) }); if (lid == null) break;
      if (el.dataset.m === 'sort') { await enqueue({ t: 'patch', id: it.id, data: { extra: { ...(it.extra || {}), to: lid } } }, () => { }); render(); }   // still in the drawer: where it will go
      else { await fileAct(it, lid); render(); toast(`Pus în „${placeTitle(loc(lid))}”`); }
      break;
    }
    case 'pg-all': {   // every act of the batch to the folder written next to it; a new folder is made once for all its acts
      const sc = (S.scans || []).find(x => x.b === id); if (!sc) break;
      const made = {}; let n = 0;
      for (const it of sc.docs.map(x => itemOf(x)).filter(hasTo)) {
        const to = it.extra.to, f = loc(to), key = typeof to === 'string' && to.startsWith('new:') ? to : f?.full ? 'c' + f.id : null;
        let dest;
        if (key) { if (!(key in made)) made[key] = await destOf(it); dest = made[key]; } else dest = f ? f.id : null;
        if (dest == null) continue;
        await fileAct(it, dest); n++;
      }
      render(); if (n) toast(`${cap(nr(n, 'act pus', 'acte puse'))} la dosarul lor`, 3500); break;
    }
    case 'pg-split': {
      const it = itemOf(id); if (!it) break; const n = galList(it).length; if (n < 2) break;
      if (String(it.id).startsWith('tmp-') || !S.online) { toast('Se poate când actul e pe Home Assistant și e semnal'); break; }
      const at = await choose('De la ce pagină începe alt act?', Array.from({ length: Math.min(n - 1, 15) }, (_, k) => [String(k + 1), `De la pagina ${k + 2} din ${n}`]),
        'Paginile de dinainte rămân la actul ăsta. Celelalte devin un act nou, pe care îl citește AI-ul.');
      if (!at) break;
      try { await api(`api/items/${it.id}/split`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ at: +at }) }); await loadSnapshot(); render(); toast('Despărțit. AI-ul citește actul nou.', 3500); }
      catch (e) { toast(e.message); }
      break;
    }
    case 'pg-join': {
      const it = itemOf(id), into = itemOf(el.dataset.to); if (!it || !into) break;
      if (String(it.id).startsWith('tmp-') || !S.online) { toast('Se poate când actul e pe Home Assistant și e semnal'); break; }
      if (!(await sure(`Pui paginile lui „${it.name}” după cele ale lui „${into.name}”, ca un singur act?`, 'Da, unește-le'))) break;
      try { await api(`api/items/${it.id}/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ into: into.id }) }); await loadSnapshot(); render(); toast('Unite într-un singur act'); }
      catch (e) { toast(e.message); }
      break;
    }
    case 'cond-mode': S.condAt = String(S.condAt) === String(id) ? null : id; render(); break;
    case 'doc-f': S.docFilter = id || ''; render(); break;
    case 'doc-burst': { const fs = S.locations.filter(l => l.kind === 'folder').map(l => String(l.id));
      if (!fs.length) { folderNew({ why: 'Actele stau într-un dosar: fă-l întâi.' }); break; }
      openPicker({ back: '#acte', title: 'În ce dosar pui actele?', prefer: fs, onOk: lid => { location.hash = '#loc/' + lid; burstAdd(lid); } }); break; }
    case 'i-reread': {
      el.disabled = true; toast('AI-ul citește pozele…', 15000);
      try { await api(`api/items/${id}/reread`, { method: 'POST' }); await loadSnapshot(); render(); toast('Gata: am completat ce lipsea', 4000); }
      catch (e) { toast(e.message); el.disabled = false; }
      break;
    }
    case 'car-tires': startAdd(null, { kind: 'roti', extra: { car: loc(id).id } }); break;
    case 'car-dl-add': readCarForm(); (S.carDraft.extra.deadlines ||= []).push({ name: '', due: '' }); render(); break;
    case 'car-dl-rm': readCarForm(); S.carDraft.extra.deadlines.splice(+i, 1); render(); break;
    case 'car-save': {
      readCarForm(); const d = S.carDraft; if (!d.name) { toast('Scrie numele mașinii'); break; }
      if (d.extra.bought && !/^\d{4}(-\d{2})?$/.test(d.extra.bought)) { toast('Luna cumpărării: scrie ca 05.2019, sau doar anul'); break; }
      const old = d.id === 'new' ? null : loc(d.id); const x = { ...d.extra };
      x.deadlines = (x.deadlines || []).filter(dl => dl.name?.trim() && dl.due);
      if (x.km && String(x.km) !== String(old?.extra?.km ?? '')) Object.assign(x, await carKm({ extra: x }, +x.km));
      const data = { kind: 'car', name: d.name, extra: x };
      if (old) data.id = old.id; else data.tmp_id = 'tmp-' + uid();
      await enqueue({ t: 'loc', data }); S.carDraft = null; location.hash = '#loc/' + (old ? old.id : data.tmp_id); break;
    }
    case 'car-del': {
      if (!S.online) { toast('Ștergerea merge doar cu semnal'); break; }
      if (!await sure('Ștergi mașina? Roțile și lucrurile din ea rămân în inventar, fără loc.', 'Șterge', { danger: true, text: 'Stă 30 de zile în coșul de gunoi: o poți pune la loc.' })) break;
      try { const key = binKey(); await api(`api/locations/${id}?key=${key}`, { method: 'DELETE' }); await loadSnapshot(); S.carDraft = null; location.hash = '#cars';
        toastAction('Mașina e în coșul de gunoi', 'Anulează', () => putBack(key, '#loc/' + id)); } catch (err) { toast(err.message); }
      break;
    }
    case 'i-opened': markOpened(id); break;
    case 'pack-take': await takePill(id, i); break;   // 1.5.3: a medicine's boxes
    case 'pack-edit': await editPack(id, +i); break;
    case 'pack-add': await editPack(id, null); break;
    case 'pack-scan': await scanPack(id); break;
    case 'pack-start': await startPacks(id); break;
    case 'pack-padd': { const p = S.pending; if (!p) break; const ps = pendPacks(p), l = ps[ps.length - 1] || {};
      ps.push({ n: l.of ?? l.n ?? '', of: l.of ?? '', exp: l.exp || '' }); p.packsTouched = true; render(); break; }
    case 'pack-prm': { const p = S.pending; if (!p) break; pendPacks(p).splice(+i, 1); p.packsTouched = true; render(); break; }
    case 'med-photo': { const c = S.product?.code, m = S.med && sameCode(S.med.code, c) ? S.med : { code: c, exp: '', lot: '' }; if (m.code) startAdd(null, { kind: 'medicament', expires: m.exp, ean: m.code, extra: m.lot ? { lot: m.lot } : {}, ...(m.sn ? { sn: m.sn } : {}) }); break; }
    case 'car-paper': carPaper(loc(id), el.dataset.k); break;
    case 'car-talon': readTalon(loc(id)); break;
    case 'tire-del': { const t = itemOf(id); if (t && await sure(`Ștergi setul „${t.name}”?`, 'Șterge', { danger: true, text: BIN_TEXT })) await delItem(t, 'Setul e șters. Stă 30 de zile în coșul de gunoi.', render); break; }
    case 'tire-ok': { const t = itemOf(id); if (t && await sure(`„${t.name}” sunt permise la mașină?`, 'Da, sunt permise', { text: 'Nu te mai întreb de mărimea lor. Poți schimba la „Tip, stare, mărime” pe pagina setului.' })) await enqueue({ t: 'patch', id: t.id, data: { kind: 'roti', extra: { ...(t.extra || {}), size_ok: true } } }); break; }
    case 'qr-mode': if (id === 'ha' && S.qr?.mode !== 'ha') { S.qr = { ...S.qr, mode: 'ha' }; render(); } else await saveQr(id); break;
    case 'qr-save': await saveQr('ha'); break;
    case 'dr-try': openDrop(); break;
    case 'dr-shoot': await dropShoot(); break;
    case 'dr-spot': await dropSend(id); break;
    case 'dr-again': openDrop(); break;
    case 'dr-make': await dropSave((S.drop?.spots || []).map(x => x.id), { make: DROP_DEFAULT, parent: +id }); break;
    case 'dr-rm': await dropSave((S.drop?.spots || []).map(x => x.id).filter(x => String(x) !== String(id))); break;
    case 'dr-me': await dropSave((S.drop?.spots || []).map(x => x.id)); break;
    case 'dr-add': {
      const have = (S.drop?.spots || []).map(x => String(x.id));
      openPicker({ back: '#predare', title: 'Unde se lasă lucrurile?', exclude: have, onOk: async lid => {
        location.hash = '#predare';
        if (String(lid).startsWith('tmp-')) return toast('Locul nou se salvează întâi: alege-l din nou peste câteva secunde.', 4000);
        await dropSave([...have, lid]);
      } });
      break;
    }
    case 'dr-print': InvPrint.open([{ code: 'LAS', title: 'Las un lucru', sub: 'Scanează-mă' }], { sheet: () => pageUrl('labels', { codes: 'LAS' }) }); break;
    case 'dr-to': { const it = itemOf(id), a = it && dropAlts(it)[+i]; if (a) await dropPlace(it, a.to, a); break; }
    case 'dr-other': {   // 1.5.16: another place; where the same kind of thing is, the same question
      const it = itemOf(id); if (!it) break;
      const back = location.hash || '#';
      openPicker({ back, title: `Unde pui „${it.name}”?`, allowSite: true, exclude: [], onOk: async lid => {
        lid = await askSpot(lid); location.hash = back;
        await dropPlace(it, lid, dropAlts(it).find(a => String(a.to) === String(lid)));
      } });
      break;
    }
    case 'dr-qty': { const it = itemOf(id); if (!it) break; const n = Math.max(1, (+it.qty || 1) + (+i || 0)); if (n !== +it.qty) await enqueue({ t: 'patch', id: it.id, data: { qty: n } }); break; }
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
  try { const me = await api('api/me'); S.me = me.name; S.ingress = !!me.ingress; S.printer = !!me.printer; } catch { }
  await loadSnapshot();
  render(); readyOk(); cameraScan();
  flush();
  loadAlready(); setInterval(loadAlready, 5 * 60000);
  loadNotify();
})();
