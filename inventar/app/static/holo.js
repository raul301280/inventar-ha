// 1.6.0: the looks Neon, Matrix and Jarvis (Setări › Aspect). In them „Locuri și cutii” starts with the places as 3D
// folders on a ring, turned left-right or up-down with a finger; a folder opens like a book and what is in it comes out
// as 3D cards with their photos: a card comes close, a finger turns it, a tap flips it (on the back: what is in it).
// A cupboard in 3D, drawn from its front (doors, drawers, vitrine), with its own photo on it and at its size in cm when
// that is known: a tap opens a door or pulls a drawer out, and what is in it shows. Matrix: the code falling slowly.
// Only HTML and CSS 3D, no WebGL: it works in the Home Assistant app too. Uses the app's own helpers (app.js).
const Holo = (() => {
  const LOOKS3 = ['neon', 'matrix', 'jarvis'];
  const st = { rot: 0, tilt: -10, axis: localStorage.getItem('holo-axis') === 'v' ? 'v' : 'h', open: '', cb: { id: '', rx: -10, ry: -24, part: '' } };
  const on = () => LOOKS3.includes(curLook());
  const big = l => l?._photo || (l?.photo ? 'photos/' + l.photo : '');
  const things = id => [id, ...descOf(id).map(x => x.id)].flatMap(x => looseOf(x));
  const dimsText = l => { const d = l?.extra?.dims || {}; return d.w || d.h || d.d ? [d.w, d.h, d.d].map(v => v || '?').join(' × ') + ' cm' : ''; };
  const kv = rows => rows.filter(Boolean).map(([k, v]) => `<span class="muted small">${k}</span><span class="small">${v}</span>`).join('');
  const thingName = i => i.name + (i.qty > 1 ? ' ×' + i.qty : '');

  // ---------- what is shown: the folders, and the cards in each ----------
  function placeCard(l) {
    const all = things(l.id), sub = descOf(l.id).length;
    return { key: 'l' + l.id, href: '#loc/' + l.id, title: placeTitle(l), code: l.code || '', kind: kindName(l), img: big(l), thumb: placeThumb(l), icon: formOf(l) || l.kind,
      facts: kv([['Fel', esc(kindName(l))], ['Înăuntru', esc(inside(l) || '—')], sub && ['Locuri în el', String(sub)], dimsText(l) && ['Mărime', esc(dimsText(l))],
        l.conditions && ['Condiții', esc(l.conditions)]]),
      list: all.slice(0, 8).map(thingName), more: Math.max(0, all.length - 8) };
  }
  const carCard = c => ({ key: 'c' + c.id, href: '#loc/' + c.id, title: c.name, code: c.extra?.plate || '', kind: 'Mașină', img: big(c), thumb: placeThumb(c), icon: 'car',
    facts: carLines(c, false), list: [], more: 0 });
  function folders() {
    const fs = sites().map(s => {
      const kids = kidsOf(s.id).filter(k => k.kind !== 'car');
      return { key: 's' + s.id, name: s.name, mark: s.code || (s.name || '?')[0], img: big(s), href: '#loc/' + s.id,
        line: [nr(kids.length, 'loc', 'locuri'), nr(countIn(s.id), 'obiect', 'obiecte')].join(' · '), cards: () => kids.map(placeCard) };
    });
    const cs = cars();
    if (cs.length) fs.push({ key: 'cars', name: 'Mașini', mark: 'M', img: big(cs.find(c => c.photo || c._photo)), href: '#cars', line: nr(cs.length, 'mașină', 'mașini'), cards: () => cs.map(carCard) });
    const ds = S.locations.filter(l => l.kind === 'folder');
    if (ds.length) fs.push({ key: 'acte', name: 'Acte', mark: 'A', img: '', href: '#acte', line: nr(ds.length, 'dosar', 'dosare'), cards: () => ds.map(placeCard) });
    return fs;
  }

  // ---------- the ring ----------
  const geo = n => { const v = st.axis === 'v', step = 360 / n; return { v, step, R: Math.round(Math.max(v ? 118 : 150, (v ? 124 : 172) * n / (2 * Math.PI))) }; };
  const ringTf = (g, rot = st.rot, tilt = st.tilt) => g.v ? `translateZ(-${g.R}px) rotateY(${tilt}deg) rotateX(${rot}deg)` : `translateZ(-${g.R}px) rotateX(${tilt}deg) rotateY(${-rot}deg)`;
  const frontIdx = n => { const g = geo(n); return ((Math.round(st.rot / g.step) % n) + n) % n; };
  function ring() {
    const fs = folders(); if (!fs.length) return '';
    const n = fs.length, g = geo(n), openF = fs.find(f => f.key === st.open);
    const fold = (f, i) => `<button type="button" class="h-fold ${f.key === st.open ? 'open' : ''}" data-hk="${esc(f.key)}"
        style="transform:${g.v ? `rotateX(${-i * g.step}deg)` : `rotateY(${i * g.step}deg)`} translateZ(${g.R}px)" aria-label="${esc(f.name)}: ${esc(f.line)}">
        <span class="h-back"></span><span class="h-paper" aria-hidden="true"><b>${esc(f.name)}</b><small>${esc(f.line)}</small></span>
        <span class="h-cover">${f.img ? `<img src="${esc(f.img)}" alt="" loading="lazy" draggable="false">` : ''}<span class="h-tab">${esc(f.mark)}</span><b>${esc(f.name)}</b><small>${esc(f.line)}</small></span></button>`;
    return `<section class="holo" aria-label="Locurile, în 3D">
      <div class="h-stage ${g.v ? 'v' : 'h'}" data-holo="ring" data-n="${n}">
        <div class="h-ring" style="transform:${ringTf(g)}">${fs.map(fold).join('')}</div><div class="h-floor" aria-hidden="true"></div></div>
      <div class="h-ctl"><button type="button" class="chip" data-holo="prev" aria-label="Dosarul de dinainte">‹</button>
        <div class="seg" role="radiogroup" aria-label="Cum se rotesc"><button class="${g.v ? '' : 'on'}" data-holo="axis" data-id="h" role="radio" aria-checked="${!g.v}">Stânga-dreapta</button><button class="${g.v ? 'on' : ''}" data-holo="axis" data-id="v" role="radio" aria-checked="${g.v}">Sus-jos</button></div>
        <button type="button" class="chip" data-holo="next" aria-label="Dosarul următor">›</button></div>
      <div class="chips h-names">${fs.map(f => `<button type="button" class="chip ${f.key === st.open ? 'on' : ''}" data-holo="open" data-hk="${esc(f.key)}">${esc(f.name)}</button>`).join('')}</div>
      ${openF ? cards(openF) : '<div class="muted small h-hint">Trage cu degetul ca să le rotești; atinge un dosar ca să-l deschizi.</div>'}</section>`;
  }
  const cardFront = (c, large) => {
    const src = large ? c.img || c.thumb : c.thumb || c.img;
    return `<span class="h-cf">${src ? `<img src="${esc(src)}" alt="" loading="lazy" draggable="false">` : `<span class="h-ic">${I[c.icon] || I.box}</span>`}
      <span class="h-ct">${c.code ? `<span class="h-code">${esc(c.code)}</span>` : ''}<b>${esc(c.title)}</b><small>${esc(c.kind)}</small></span></span>`;
  };
  function cards(f) {
    const cs = f.cards();
    return `<div class="h-open"><div class="row"><h2 class="grow">${esc(f.name)}</h2><a class="chip" href="${esc(f.href)}">Pagina</a><button type="button" class="chip" data-holo="close">‹ Locuri</button></div>
      ${cs.length ? `<div class="h-cards">${cs.map((c, i) => `<button type="button" class="h-card" data-holo="card" data-ck="${esc(c.key)}" style="--i:${i}" aria-label="${esc(c.title)}">${cardFront(c)}</button>`).join('')}</div>
        <div class="muted small">Atinge un card: vine aproape, îl învârți cu degetul și îl întorci cu încă o atingere.</div>` : '<div class="muted small">Gol încă.</div>'}</div>`;
  }
  function openFolder(key) {
    const fs = folders(), i = fs.findIndex(f => f.key === key); if (i < 0) return;
    if (st.open === key) { st.open = ''; render(); return; }
    const g = geo(fs.length), cur = Math.round(st.rot / g.step);   // the shortest way round to it
    let d = (i - (((cur % fs.length) + fs.length) % fs.length)) % fs.length; if (d > fs.length / 2) d -= fs.length; if (d < -fs.length / 2) d += fs.length;
    st.rot = (cur + d) * g.step; st.open = key; render();
    setTimeout(() => document.querySelector('.h-open')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 350);
  }
  function turn(by) {
    const n = +document.querySelector('.h-stage')?.dataset.n || 1, g = geo(n);
    st.rot = Math.round(st.rot / g.step + by) * g.step;
    const r = document.querySelector('.h-ring'); if (r) { r.classList.add('snap'); r.style.transform = ringTf(g); }
  }

  // ---------- one card close ----------
  function focus(ck) {
    const c = folders().find(f => f.key === st.open)?.cards().find(x => x.key === ck); if (!c) return;
    document.querySelectorAll('.h-focus').forEach(x => x.remove());
    const ov = document.createElement('div'); ov.className = 'h-focus'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', c.title);
    ov.innerHTML = `<div class="h-fstage"><div class="h-big"><div class="h-face h-fface">${cardFront(c, true)}</div>
      <div class="h-face h-backf"><b>${esc(c.title)}</b><div class="h-kv">${c.facts}</div>
        ${c.list.length ? `<div class="label">Înăuntru</div><ul>${c.list.map(x => `<li>${esc(x)}</li>`).join('')}</ul>${c.more ? `<div class="muted small">și încă ${c.more}</div>` : ''}` : ''}</div></div></div>
      <div class="h-fbtns"><button type="button" class="btn" data-f="flip">Întoarce</button><a class="btn pri" href="${esc(c.href)}" data-f="go">Deschide</a><button type="button" class="btn" data-f="close">Închide</button></div>`;
    let ang = 0;
    const card = ov.querySelector('.h-big'), set = (a, snap) => { card.classList.toggle('snap', !!snap); card.style.transform = `rotateY(${a}deg)`; };
    const end = () => { ov.remove(); off(); removeEventListener('keydown', key, true); };
    const off = onLeave(end);
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(); } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { ang += e.key === 'ArrowLeft' ? -180 : 180; set(ang, true); } };
    drag(ov.querySelector('.h-fstage'), {
      move: (dx) => set(ang + dx * .6),
      done: (dx, dy, tap) => { ang = tap ? ang + 180 : Math.round((ang + dx * .6) / 180) * 180; set(ang, true); },
    });
    ov.addEventListener('click', e => {
      const f = e.target.closest('[data-f]')?.dataset.f;
      if (f === 'flip') { ang += 180; set(ang, true); } else if (f === 'close' || f === 'go' || e.target === ov) end();
    });
    addEventListener('keydown', key, true); document.body.append(ov); ov.querySelector('[data-f=flip]').focus();
  }

  // ---------- the cupboard ----------
  // its front at scale: from the cm when known, else from its parts (a door is 2 high, a drawer 1, a vitrine 3)
  function cupboard(u, cols) {
    if (st.cb.id !== String(u.id)) st.cb = { id: String(u.id), rx: -10, ry: -24, part: '' };
    const d = u.extra?.dims || {}, units = Math.max(1, ...cols.map(c => c.reduce((a, f) => a + (FRONT_H[f.kind] || 1), 0)));
    const ratio = d.w && d.h ? d.w / d.h : Math.min(2.4, Math.max(.3, cols.length / (units * .5)));
    let W = 300, H = Math.round(W / ratio); if (H > 330) { H = 330; W = Math.round(H * ratio); }
    const D = Math.round(Math.min(360, Math.max(30, d.d && (d.w || d.h) ? (d.w ? W * d.d / d.w : H * d.d / d.h) : Math.min(W, H) * .42)));
    const pull = Math.round(Math.max(30, D * .75)), names = frontNames(cols.map(c => c.map(f => ({ kind: f.kind })))), photo = big(u);
    const side = (cls, w, h, tf, inner = '') => `<div class="h-side ${cls}" style="width:${w}px;height:${h}px;left:${-w / 2}px;top:${-h / 2}px;transform:${tf}">${inner}</div>`;
    // behind a door or a vitrine: what is inside it (its drawers and shelves), seen when it opens; a tap on one goes there
    const inside = f => { const ks = f.kind === 'drawer' ? [] : kidsOf(f.id), n = ks.length ? 0 : Math.min(6, (+f.drawers || 0) + (+f.shelves || 0));
      return ks.length || n ? `<span class="h-inside" aria-hidden="true">${ks.length ? ks.slice(0, 6).map(k => `<i data-id="${esc(k.id)}">${esc(placeTitle(k))}</i>`).join('') : '<i></i>'.repeat(n)}</span>` : ''; };
    const part = (f, ci, ri) => `<div class="h-slot" style="flex:${FRONT_H[f.kind] || 1}"><button type="button" class="h-part ${f.kind} ${String(st.cb.part) === String(f.id) ? 'on' : ''}" data-holo="part" data-id="${esc(f.id)}"
        style="--pull:${pull}px" aria-pressed="${String(st.cb.part) === String(f.id)}" aria-label="${esc(f.title || names[ci][ri])}${f.n ? ', ' + esc(nr(f.n, 'obiect', 'obiecte')) : ''}">
        <b>${esc(f.label || KIND[f.kind])}</b>${f.drawers || f.shelves ? `<small>${esc([f.drawers && nr(+f.drawers, 'sertar', 'sertare'), f.shelves && nr(+f.shelves, 'raft', 'rafturi')].filter(Boolean).join(', '))}</small>` : ''}
        ${f.n ? `<span class="h-n">${f.n}</span>` : ''}${f.kind === 'drawer' ? '<span class="h-tray"></span>' : ''}</button>${inside(f)}</div>`;
    const front = `${photo ? `<img class="h-photo" src="${esc(photo)}" alt="" draggable="false">` : ''}${cols.map((c, ci) => `<div class="h-col" style="flex:${c.length === 1 && c[0].kind === 'vitrine' ? .75 : 1}">${c.map((f, ri) => part(f, ci, ri)).join('')}</div>`).join('')}`;
    return `<div class="h-cb"><div class="h-cstage" data-holo="cstage">
      <div class="h-box" style="transform:rotateX(${st.cb.rx}deg) rotateY(${st.cb.ry}deg)">
        ${side('h-back', W, H, `rotateY(180deg) translateZ(${D / 2}px)`)}${side('h-l', D, H, `rotateY(-90deg) translateZ(${W / 2}px)`)}${side('h-r', D, H, `rotateY(90deg) translateZ(${W / 2}px)`)}
        ${side('h-t', W, D, `rotateX(90deg) translateZ(${H / 2}px)`)}${side('h-bt', W, D, `rotateX(-90deg) translateZ(${H / 2}px)`)}
        ${side('h-front', W, H, `translateZ(${D / 2}px)`, front)}</div></div>
      <div class="muted small">${dimsText(u) ? 'La scară: ' + esc(dimsText(u)) + '. ' : 'Cu mărimea în cm (Editează) iese la scară. '}Trage ca să-l rotești; atinge o ușă sau un sertar.</div>
      <div class="h-infos">${partInfo(st.cb.part)}</div></div>`;
  }
  function partInfo(id) {
    const f = id && loc(id); if (!f) return '';
    const inner = kidsOf(f.id), all = things(f.id), mine = looseOf(f.id);
    return `<div class="h-info"><div class="row"><b class="grow">${esc(placeTitle(f))}</b><a class="chip" href="#loc/${esc(f.id)}">Deschide</a></div>
      ${inner.length ? `<div class="chips">${inner.map(k => `<a class="chip" href="#loc/${esc(k.id)}">${esc(placeTitle(k))}${countIn(k.id) ? ' · ' + countIn(k.id) : ''}</a>`).join('')}</div>` : ''}
      ${all.length ? `<ul>${(mine.length ? mine : all).slice(0, 10).map(i => `<li><a href="#item/${esc(i.id)}" style="color:inherit">${esc(thingName(i))}</a></li>`).join('')}</ul>${all.length > 10 ? `<div class="muted small">și încă ${all.length - 10}</div>` : ''}`
        : '<div class="muted small">Gol.</div>'}</div>`;
  }
  function pickPart(id) {
    st.cb.part = String(st.cb.part) === String(id) ? '' : String(id);
    document.querySelectorAll('.h-part').forEach(b => { const o = b.dataset.id === st.cb.part; b.classList.toggle('on', o); b.setAttribute('aria-pressed', o); });
    const box = document.querySelector('.h-infos'); if (box) box.innerHTML = partInfo(st.cb.part);
  }

  // ---------- a finger (or the mouse) on a stage: a turn, or a tap when it hardly moved ----------
  function drag(el, { move, done }) {
    let x0 = 0, y0 = 0, id = null, moved = false;
    el.addEventListener('pointerdown', e => { if (e.button > 0) return; id = e.pointerId; x0 = e.clientX; y0 = e.clientY; moved = false; });
    el.addEventListener('pointermove', e => {
      if (e.pointerId !== id) return;
      const dx = e.clientX - x0, dy = e.clientY - y0;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      if (!moved) { moved = true; try { el.setPointerCapture(id); } catch { } }
      move(dx, dy); e.preventDefault();
    });
    const up = e => { if (e.pointerId !== id) return; id = null; done(e.clientX - x0, e.clientY - y0, !moved, e); if (moved) { el.dataset.dragged = '1'; setTimeout(() => delete el.dataset.dragged, 0); } };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', e => { if (e.pointerId === id) { id = null; done(0, 0, false, e); } });
  }
  // what a tap was on: the folder, door or drawer under the finger (elementFromPoint sorts by depth in 3D, elementsFromPoint does not)
  const hit = (e, sel) => document.elementFromPoint(e.clientX, e.clientY)?.closest(sel) || null;
  // the stages are drawn again with every screen: their fingers are set each time
  function wire() {
    const ring = document.querySelector('.h-stage[data-holo=ring]');
    if (ring && !ring.dataset.w) {
      ring.dataset.w = '1';
      const n = +ring.dataset.n, at = () => ({ rot: st.rot, tilt: st.tilt });
      let s0 = at();
      ring.addEventListener('pointerdown', () => { s0 = at(); ring.querySelector('.h-ring')?.classList.remove('snap'); });
      drag(ring, {
        move: (dx, dy) => {
          const g = geo(n), along = g.v ? dy : dx, across = g.v ? dx : -dy;
          st.rot = s0.rot - along * .45; st.tilt = Math.max(-26, Math.min(16, s0.tilt + across * .12));
          const r = ring.querySelector('.h-ring'); if (r) r.style.transform = ringTf(g);
        },
        done: (dx, dy, tap, e) => {
          const g = geo(n);
          if (tap) { const f = hit(e, '.h-fold'); if (f) openFolder(f.dataset.hk); return; }
          st.rot = Math.round(st.rot / g.step) * g.step;
          const r = ring.querySelector('.h-ring'); if (r) { r.classList.add('snap'); r.style.transform = ringTf(g); }
        },
      });
    }
    const cs = document.querySelector('.h-cstage');
    if (cs && !cs.dataset.w) {
      cs.dataset.w = '1';
      let s0 = { ...st.cb };
      cs.addEventListener('pointerdown', () => { s0 = { ...st.cb }; cs.querySelector('.h-box')?.classList.remove('snap'); });
      drag(cs, {
        move: (dx, dy) => {
          st.cb.ry = Math.max(-80, Math.min(80, s0.ry + dx * .4)); st.cb.rx = Math.max(-40, Math.min(20, s0.rx - dy * .3));
          const b = cs.querySelector('.h-box'); if (b) b.style.transform = `rotateX(${st.cb.rx}deg) rotateY(${st.cb.ry}deg)`;
        },
        done: (dx, dy, tap, e) => {
          if (!tap) return;
          const t = hit(e, '.h-part, .h-inside i[data-id]');
          if (t?.classList.contains('h-part')) pickPart(t.dataset.id); else if (t) location.hash = '#loc/' + t.dataset.id;
        },
      });
    }
  }
  // the buttons around them (and the keyboard: Enter on a folder or a door is a click)
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-holo], .h-fold'); if (!t || t.closest('.h-focus')) return;
    const what = t.classList.contains('h-fold') ? 'fold' : t.dataset.holo;
    if ((what === 'fold' || what === 'part') && e.detail > 0) return;   // a tap on the stage is handled by its finger
    if (what === 'fold' || what === 'open') openFolder(t.dataset.hk);
    else if (what === 'part') pickPart(t.dataset.id);
    else if (what === 'close') { st.open = ''; render(); }
    else if (what === 'prev' || what === 'next') turn(what === 'prev' ? -1 : 1);
    else if (what === 'axis') { st.axis = t.dataset.id === 'v' ? 'v' : 'h'; st.rot = 0; st.tilt = st.axis === 'v' ? 14 : -10; localStorage.setItem('holo-axis', st.axis); render(); }
    else if (what === 'card') focus(t.dataset.ck);
  });
  new MutationObserver(() => { if (document.querySelector('.h-stage:not([data-w]), .h-cstage:not([data-w])')) wire(); })
    .observe(document.getElementById('view') || document.body, { childList: true, subtree: true });

  // ---------- Matrix: the code falling behind, slowly (and still when the phone asks for less motion) ----------
  let rain = null;
  addEventListener('resize', () => rain?.size());
  function look(l) {
    if (l !== 'matrix') { if (rain) { cancelAnimationFrame(rain.raf); rain.c.remove(); rain = null; } return; }
    if (rain) return;
    const c = document.createElement('canvas'); c.id = 'rain'; c.setAttribute('aria-hidden', 'true'); document.body.prepend(c);
    const g = c.getContext('2d'), fs = 16, chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<>+=*#%$';
    let W = 0, H = 0, ys = [];
    const size = () => { const r = devicePixelRatio || 1; W = innerWidth; H = innerHeight; c.width = W * r; c.height = H * r; c.style.width = W + 'px'; c.style.height = H + 'px';
      g.setTransform(r, 0, 0, r, 0, 0); g.fillStyle = '#000'; g.fillRect(0, 0, W, H); ys = Array.from({ length: Math.ceil(W / fs) }, () => Math.floor(Math.random() * H / fs) - Math.floor(Math.random() * 30)); };
    const step = () => {
      g.fillStyle = 'rgba(0,0,0,0.1)'; g.fillRect(0, 0, W, H); g.font = `bold ${fs}px monospace`;
      ys.forEach((y, i) => { g.fillStyle = '#D8FFE2'; g.fillText(chars[Math.random() * chars.length | 0], i * fs, y * fs); g.fillStyle = '#00C853'; g.fillText(chars[Math.random() * chars.length | 0], i * fs, (y - 1) * fs);
        ys[i] = y * fs > H && Math.random() > .97 ? 0 : y + 1; });
    };
    rain = { c, raf: 0, t: 0, size }; size();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { for (let i = 0; i < 40; i++) step(); return; }
    const loop = t => { if (!rain) return; rain.raf = requestAnimationFrame(loop); if (document.hidden || t - rain.t < 90) return; rain.t = t; step(); };
    rain.raf = requestAnimationFrame(loop);
  }

  look(curLook());
  return { on, ring, cupboard, look, st, wire };
})();
