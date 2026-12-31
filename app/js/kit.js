/* Kalantra shared shell: routing, state, undo, controls, dialogs, TANTRA, spec map.
   A page is K.page({id,n,title,tabs,doc(),ui(),left,center,right,bottom,draw,act,modals,where}).
   doc = what gets edited (undoable, saved). ui = selection, tab, open panels (not undoable). */
const K = {
  pages: {}, cur: null, hist: {}, drawer: null, playing: false, busy: false, clock: null, modals: {}, drawers: {}, sys: {},
  esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
  copy: o => JSON.parse(JSON.stringify(o)),
  uid: () => 'x' + Math.random().toString(36).slice(2, 8),
  clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
  tc: (t, fps = 24) => { const f = Math.round(t * fps), s = Math.floor(f / fps); return [s / 3600 | 0, (s / 60 | 0) % 60, s % 60, f % fps].map(x => String(x).padStart(2, '0')).join(':'); },
  get: (o, p) => p.split('.').reduce((a, k) => a?.[k], o),
  set(o, p, v) { const k = p.split('.'), l = k.pop(); k.reduce((a, x) => a[x] ??= {}, o)[l] = v; },
};
const E = K.esc, I = n => ICONS[n] || '';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ---------- controls: each returns HTML; f = feature IDs from the spec ---------- */
const at = o => (o.f ? ` data-f="${o.f}"` : '') + (o.v !== undefined ? ` data-v="${E(o.v)}"` : '') + (o.dis ? ' disabled' : '') + (o.title ? ` title="${E(o.title)}"` : '');
const btn = (label, a, o = {}) => `<button type="button" class="b ${o.c || ''} ${o.on ? 'on' : ''}" data-a="${a}"${at(o)}${o.on !== undefined ? ` aria-pressed="${!!o.on}"` : ''}>${o.i ? I(o.i) : ''}${E(label)}</button>`;
const ico = (icon, label, a, o = {}) => `<button type="button" class="ic ${o.c || ''} ${o.on ? 'on' : ''}" data-a="${a}"${at({ ...o, title: label })} aria-label="${E(label)}">${I(icon)}</button>`;
const seg = (a, cur, opts, o = {}) => `<div class="seg" role="group"${o.f && !o.each ? ` data-f="${o.f}"` : ''}>${opts.map(x => { const [v, l, f] = Array.isArray(x) ? x : [x, x]; return `<button type="button" class="${String(v) === String(cur) ? 'on' : ''}" data-a="${a}" data-v="${E(v)}"${f ? ` data-f="${f}"` : ''} aria-pressed="${String(v) === String(cur)}">${E(l)}</button>`; }).join('')}</div>`;
const fmt = (v, step, unit = '') => (+v).toFixed(step >= 1 ? 0 : step >= .1 ? 1 : 2) + (unit ? (/^[%°]/.test(unit) ? unit : ' ' + unit) : '');
/* path starts with "ui." for view state, otherwise it edits the document */
const sl = (label, path, min, max, step, unit, o = {}) => {
  const v = K.val(path); return `<label class="sl"${o.f ? ` data-f="${o.f}"` : ''}><span class="t">${E(label)}${o.x || ''}</span><output>${fmt(v, step, unit)}</output><input type="range" data-k="${path}" data-l="${E(label)}" data-u="${unit || ''}" min="${min}" max="${max}" step="${step}" value="${v}"${o.dis ? ' disabled' : ''}></label>`;
};
/* a rotary control. It is a range input underneath, so drag, arrow keys and screen readers all work */
const knob = (label, path, min, max, step, unit, o = {}) => { const v = K.val(path); return `<label class="sl kn"${o.f ? ` data-f="${o.f}"` : ''} style="--v:${(v - min) / (max - min)}${o.col ? `;--kc:${o.col}` : ''}" title="${E(label)}: drag sideways, or use the arrow keys"><i class="dial"></i><input type="range" data-k="${path}" data-l="${E(label)}" data-u="${unit || ''}" min="${min}" max="${max}" step="${step}" value="${v}"${o.dis ? ' disabled' : ''}><output>${fmt(v, step, unit)}</output><span class="t">${E(label)}</span></label>`; };
const sel = (label, path, opts, o = {}) => { const v = K.val(path); return `<label class="f"${o.f ? ` data-f="${o.f}"` : ''}>${E(label)}<select class="in" data-k="${path}" data-l="${E(label)}"${o.dis ? ' disabled' : ''}>${opts.map(x => { const [a, b] = Array.isArray(x) ? x : [x, x]; return `<option value="${E(a)}"${String(a) === String(v) ? ' selected' : ''}>${E(b)}</option>`; }).join('')}</select></label>`; };
const chk = (label, path, o = {}) => `<label class="ck"${o.f ? ` data-f="${o.f}"` : ''}><input type="checkbox" data-k="${path}" data-l="${E(label)}"${K.val(path) ? ' checked' : ''}${o.dis ? ' disabled' : ''}>${E(label)}</label>`;
const txt = (label, path, o = {}) => { const v = K.val(path) ?? ''; const at2 = `class="in" data-k="${path}" data-l="${E(label)}" placeholder="${E(o.ph || '')}"`; return `<label class="f"${o.f ? ` data-f="${o.f}"` : ''}>${o.bare ? '' : E(label)}${o.area ? `<textarea ${at2}>${E(v)}</textarea>` : `<input type="${o.type || 'text'}" ${at2} value="${E(v)}"${o.bare ? ` aria-label="${E(label)}"` : ''}>`}</label>`; };
const sec = (title, body, x = '') => `<section class="sec"><h3>${E(title)}${x ? `<span class="x">${x}</span>` : ''}</h3>${body}</section>`;
const kv = (a, b, c = '') => `<div class="kv"><span>${E(a)}</span><b class="${c}">${E(b)}</b></div>`;

/* ---------- state ---------- */
K.val = p => p.startsWith('ui.') ? K.get(K.cur.u, p.slice(3)) : K.get(K.cur.d, p);
K.page = p => { K.pages[p.id] = p; K.hist[p.id] = { back: [], fwd: [] }; };
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } } };
const KEY = id => 'kalantra-1-' + id;
K.stored = id => store.get(KEY(id));
K.proj = { name: 'Velocity Launch Cut', user: 'Aarav Mehta', ...store.get('kalantra-1-project') }; K.saveProj = () => store.set('kalantra-1-project', K.proj);
/* replaces every page's document: a new, sample or opened project */
K.loadDocs = docs => { K.stop(1); for (const p of Object.values(K.pages)) { let d = docs[p.id]; p.d = d && typeof d === 'object' ? d : p.doc(); p.up?.(p.d); p.u = p.ui(); K.hist[p.id] = { back: [], fwd: [] }; store.set(KEY(p.id), p.d); p.sync?.(p.d, p.u); p.ready?.(p.d, p.u); p.restored?.(p.d, p.u); } K.render(); };
/* a page's document is read the first time any page needs it */
K.load = p => { if (!p.d) { const saved = store.get(KEY(p.id)); p.d = saved || p.doc(); p.up?.(p.d); p.u = p.ui(); p.sync?.(p.d, p.u); p.ready?.(p.d, p.u); } return p.d; };
K.open = id => {
  K.stop(); const p = K.pages[id] || K.pages.effects; K.cur = p;
  K.load(p);
  K.render();
};
let before = null;
K.begin = () => { before = JSON.stringify(K.cur.d); };
K.end = (label, quiet) => {
  const p = K.cur, h = K.hist[p.id]; if (before === null) return false;
  const changed = before !== JSON.stringify(p.d);
  if (changed) { K.dirty = true; h.back.push({ label, s: before }); if (h.back.length > 60) h.back.shift(); h.fwd = []; p.saved = store.set(KEY(p.id), p.d); }
  before = null; if (label && !quiet) K.toast(label); return changed;
};
K.edit = (label, fn, quiet) => { K.begin(); fn(K.cur.d, K.cur.u); K.end(label, quiet); K.render(); };
K.undo = () => step('back', 'fwd', 'Undid'); K.redo = () => step('fwd', 'back', 'Redid');
function step(a, b, w) { const p = K.cur, h = K.hist[p.id], x = h[a].pop(); if (!x) return; h[b].push({ label: x.label, s: JSON.stringify(p.d) }); p.d = JSON.parse(x.s); p.sync?.(p.d, p.u); p.restored?.(p.d, p.u); store.set(KEY(p.id), p.d); K.toast(`${w}: ${x.label}`); K.render(); }

/* ---------- render ---------- */
const NAV = [['Workspace', [['home','Home & Project Launcher','house'],['project','Project Setup','folder-cog'],['media','Media Ingest & Library','library'],['viewer','Source Viewer & Review','monitor-play']]],
 ['Editing & creation', [['timeline','Timeline & Multicam','scissors'],['effects','Effects & Transitions','wand-sparkles'],['color','Color, HDR & Photo','palette'],['audio','Audio Post & Sound','audio-lines'],['vfx','VFX, Compositing & 3D','layers'],['motion','Motion Graphics & Titles','type']]],
 ['AI & content', [['script','Script & Storyboard','scroll-text'],['generative','Generative Media','sparkles'],['captions','Captions & Localization','captions'],['tantra','TANTRA AI','bot']]],
 ['Delivery & account', [['export','Export & Quality Control','download'],['profile','Profile & Settings','settings']]]];
/* short names for the dock. Four of the other pages have a working panel in this set, so their icons open it */
const SHORT = { home: 'Home', project: 'Project', media: 'Media', viewer: 'Review', timeline: 'Edit', effects: 'Effects', color: 'Color', audio: 'Audio', vfx: 'VFX', motion: 'Motion', script: 'Script', generative: 'Gen AI', captions: 'Captions', tantra: 'Tantra', export: 'Deliver', profile: 'Settings' };
const PANEL = { project: () => SYS['@modal']('project'), media: () => SYS['@drawer']('media'), tantra: () => SYS['@drawer']('tantra'), export: () => SYS['@modal']('export') };
const NUM = {}; let _n = 0; NAV.forEach(g => g[1].forEach(x => NUM[x[0]] = ++_n));
const part = (id, html, tag = 'div') => `<${tag} id="${id}" data-scroll>${html || ''}</${tag}>`;
K.render = () => {
  const p = K.cur, { d, u } = p, h = K.hist[p.id]; if (K.busy) return; p.sync?.(d, u); const none = p.empty?.(d, u), fn = k => p[k]?.(d, u), md = u.modal && (p.modals?.[u.modal] || K.modals[u.modal]);
  const scroll = Object.fromEntries($$('[data-scroll]').map(e => [e.id, [e.scrollTop, e.scrollLeft]]));
  const a = document.activeElement, focus = a?.dataset?.k ? `[data-k="${a.dataset.k}"]` : a?.dataset?.a ? `[data-a="${a.dataset.a}"]${a.dataset.v !== undefined ? `[data-v="${CSS.escape(a.dataset.v)}"]` : ''}` : null, caret = a?.selectionStart;
  document.title = 'Kalantra: ' + p.title;
  const H = K.hide, n2 = String(p.n).padStart(2, '0');
  $('#app').innerHTML = `
  <header id="menu"><span class="brand"><img src="${ASSETS.logo}" alt="">KALANTRA STUDIO</span><nav aria-label="Menus">${Object.keys(MENUS).map(m => `<button type="button" data-a="@menu" data-v="${m}" class="${K.menu === m ? 'on' : ''}" aria-haspopup="true" aria-expanded="${K.menu === m}">${m}</button>`).join('')}</nav></header>
  <header id="top"><div class="l">${btn('Import', '@mimport', { c: 's', i: 'plus', title: 'Import video, photos or audio' })}${btn('Export', '@modal', { v: 'export', c: 's', i: 'download', title: 'Export a finished file' })}${ico('undo-2', h.back.length ? 'Undo: ' + h.back.at(-1).label : 'Nothing to undo', '@undo', { dis: !h.back.length })}${ico('redo-2', h.fwd.length ? 'Redo: ' + h.fwd.at(-1).label : 'Nothing to redo', '@redo', { dis: !h.fwd.length })}</div>
   <div class="ttl"><button type="button" class="pn" data-a="@modal" data-v="project" title="Project: new, open, save, rename">${E(K.proj.name)}</button>${K.dirty ? '<span class="sub"> - Edited</span>' : ''}<span class="ws"> • Workspace: <b>${n2} - ${E(p.title.toUpperCase())}</b></span></div>
   <div class="r">${btn('Tantra Live', '@drawer', { v: 'tantra', c: 'g pill', i: 'sparkles', title: 'Open the TANTRA panel' })}${btn('Tools', '@drawer', { v: 'spec', i: 'list-checks', c: 's', title: 'Every tool on this page' })}${ico('search', 'Search tools (Ctrl or ⌘ K)', '@drawer', { v: 'find' })}${ico('library', 'Project media', '@drawer', { v: 'media' })}${ico('save', 'Save project file (Ctrl or ⌘ S)', '@psave')}${ico('monitor', 'Full screen', '@full')}</div></header>
  <header id="phead"><div class="t"><h1>${n2} · ${E(p.title.toUpperCase())}</h1><p>${E(p.sub || '')}</p></div>${seg('@tab', u.tab, p.tabs)}<div class="q">${none ? '' : (p.quick?.(d, u) || '')}</div></header>
  <main id="page" class="${p.id} t-${u.tab}${H.l ? ' nol' : ''}${H.r ? ' nor' : ''}${none ? ' none' : ''}">${none ? part('left', '') + part('center', `<div class="start"><h2>${E(none[0])}</h2><p>${E(none[1])}</p><div class="row">${btn('Import files…', '@mimport', { c: 'g', i: 'plus' })}${btn('Open project media', '@drawer', { v: 'media', i: 'library' })}</div></div>`) + part('right', '') + part('bottom', '') : part('left', fn('left')) + part('center', fn('center')) + part('right', fn('right')) + part('mid', fn('mid')) + part('bottom', fn('bottom'))}</main>
  <footer id="foot"><span id="hint2" role="status">Ready</span>
   <aside id="side"><nav data-scroll id="nav" aria-label="Pages">${NAV.flatMap(g => g[1]).map(([id, l, i]) => `<a href="#${id}" class="${id === p.id ? 'on' : K.pages[id] || PANEL[id] ? '' : 'off'}" title="Page ${NUM[id]}: ${E(l)}"${id === p.id ? ' aria-current="page"' : ''}>${I(i)}<span>${SHORT[id]}</span></a>`).join('')}</nav></aside>
   <span class="fr"><button type="button" class="pn" data-a="@drawer" data-v="find" title="Command palette (Ctrl or ⌘ K)">⌘K Command palette</button></span></footer>
  ${K.menu ? menuPop(d, u) : ''}
  ${md ? modal(md(d, u)) : ''}${K.drawer ? drawer() : ''}`;
  for (const id in scroll) { const e = document.getElementById(id); if (e) [e.scrollTop, e.scrollLeft] = scroll[id]; }
  { const s = $('#phead .seg'), o = s?.querySelector('.on'); if (o && s.scrollWidth > s.clientWidth) s.scrollLeft += o.getBoundingClientRect().right - s.getBoundingClientRect().right + 40; }
  if (focus) { const e = $(focus); e?.focus({ preventScroll: true }); if (caret != null && e?.setSelectionRange && /text|search/.test(e.type)) e.setSelectionRange(caret, caret); }
  popAt(); if (!none) p.mount?.(d, u); K.draw();
};
K.draw = () => { const p = K.cur; if (K.busy || p.empty?.(p.d, p.u)) return; try { p.sync?.(p.d, p.u); p.draw?.(p.d, p.u); } catch (e) { console.error(e); } };
/* ---------- menus: every entry runs a real command or opens the control that does it ---------- */
K.hide = store.get('kalantra-1-hide') || {}; K.dirty = false; K.menu = null;
const mks = () => K.cur.d.mk || [];
const MENUS = {
  File: () => [['New empty project', '@pnew'], ['Open project file…', '@popen'], ['Load the sample project', '@psample'], 0, ['Save project file', '@psave', '', 'Ctrl S'], ['Rename project…', '@modal', 'project'], 0, ['Import media…', '@mimport'], ['Project media', '@drawer', 'media'], ['Export…', '@modal', 'export']],
  Edit: (d, u, h) => [[h.back.length ? 'Undo: ' + h.back.at(-1).label : 'Undo', '@undo', '', 'Ctrl Z', !h.back.length], [h.fwd.length ? 'Redo: ' + h.fwd.at(-1).label : 'Redo', '@redo', '', 'Ctrl Shift Z', !h.fwd.length], 0, ['Find a tool…', '@drawer', 'find', 'Ctrl K'], ['Reset this page to the sample', '@reset']],
  Clip: (d, u) => K.cur.menus?.(d, u).Clip || [['Clip and color trim on page 7', '@go', 'KAL-COL-0321'], ['Trim a sound clip', '@go', 'KAL-AUD-0401'], ['Split a sound clip', '@go', 'KAL-AUD-0403'], ['Add an effect to a clip', '@go', 'KAL-ADD-0440']],
  Sequence: () => [['Play or pause', '@play', '', 'Space'], ['Go to start', '@seek', '0'], ['Previous frame', '@seek', 'p'], ['Next frame', '@seek', 'n'], ['Loop playback', '@loop', '', K.cur.u.loop ? 'On' : 'Off'], 0, ['Effect on the whole track', '@go', 'KAL-ADD-0441'], ['Effects on the adjustment layer', '@go', 'KAL-ADD-0442'], ['Apply a transition to every cut', '@go', 'KAL-ADD-0171'], ['Render preview cache', '@go', 'KAL-ADD-0191']],
  Markers: () => [['Add marker at playhead', '@mk', 'add', 'M'], ['Next marker', '@mk', 'next', 'Shift M', !mks().length], ['Previous marker', '@mk', 'prev', '', !mks().length], 0, ['Delete marker at playhead', '@mk', 'del', '', !mks().some(t => Math.abs(t - K.cur.u.t) < .06)], [`Clear all markers (${mks().length})`, '@mk', 'clear', '', !mks().length]],
  Graphics: () => [['New title', '@go', 'KAL-MOG-0571'], ['New lower third', '@go', 'KAL-MOG-0572'], ['Rectangle', '@go', 'KAL-MOG-0581'], ['Ellipse', '@go', 'KAL-MOG-0582'], ['Grid', '@go', 'KAL-ADD-0509'], ['Text on a path', '@go', 'KAL-ADD-0544'], ['3D text', '@go', 'KAL-ADD-0638'], 0, ['Export Lottie', '@go', 'KAL-ADD-0659'], ['Export animated SVG', '@go', 'KAL-ADD-0660']],
  Audio: () => [['Record voiceover', '@go', 'KAL-AUD-0414'], ['Equalizer', '@go', 'KAL-AUD-0431'], ['Compressor', '@go', 'KAL-AUD-0432'], ['Limiter', '@go', 'KAL-AUD-0433'], ['Dialogue de-noise', '@go', 'KAL-ADD-0886'], ['Measure loudness', '@go', 'KAL-ADD-0938'], ['Export stems', '@go', 'KAL-ADD-0961'], 0, ['Default audio transition', '@go', 'KAL-ADD-0168']],
  View: () => [...K.cur.tabs.map(t => [t[1], '@tab', t[0], K.cur.u.tab === t[0] ? '✓' : '']), 0, ['Left panel', '@hide', 'l', K.hide.l ? 'Hidden' : 'Shown'], ['Right panel', '@hide', 'r', K.hide.r ? 'Hidden' : 'Shown'], ['Full screen', '@full']],
  Window: () => [...Object.values(K.pages).map(p => [`${String(p.n).padStart(2, '0')} ${p.title}`, '@page', p.id, p === K.cur ? '✓' : '']), 0, ['Project media', '@drawer', 'media'], ['TANTRA', '@drawer', 'tantra'], ['Tools on this page', '@drawer', 'spec']],
  Help: () => [['Tools on this page', '@drawer', 'spec'], ['Search every tool…', '@drawer', 'find', 'Ctrl K'], ['Keyboard shortcuts', '@modal', 'keys']],
};
const menuPop = (d, u) => `<div id="pop" role="menu" aria-label="${K.menu}">${MENUS[K.menu](d, u, K.hist[K.cur.id]).map(x => x ? `<button type="button" role="menuitem" data-a="${x[1]}" data-v="${E(x[2] ?? '')}"${x[4] ? ' disabled' : ''}><span>${E(x[0])}</span><small>${E(x[3] || '')}</small></button>` : '<hr>').join('')}</div>`;
const popAt = () => { const b = $('#menu button.on'), p = $('#pop'); if (b && p) { const r = b.getBoundingClientRect(); p.style.left = Math.max(4, Math.min(r.left, innerWidth - p.offsetWidth - 6)) + 'px'; p.style.top = r.bottom + 2 + 'px'; } };
K.modals.keys = () => ({ title: 'Keyboard shortcuts', body: [['Play or pause', 'Space'], ['Undo', 'Ctrl or ⌘ Z'], ['Redo', 'Ctrl or ⌘ Shift Z'], ['Search tools', 'Ctrl or ⌘ K'], ['Save project file', 'Ctrl or ⌘ S'], ['Add marker', 'M'], ['Next marker', 'Shift M'], ['Previous and next frame', '← and →'], ['Close a menu, dialog or panel', 'Esc']].map(x => kv(...x)).join('') });
const modal = m => `<div id="modal"><div class="box ${m.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${E(m.title)}"><header>${E(m.title)}${ico('x', 'Close', '@close')}</header><div class="bd" data-scroll id="mbody">${m.body}</div>${m.foot ? `<footer>${m.foot}</footer>` : ''}</div></div>`;
let toastT; K.toast = (m, ms) => { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms || 2800); };

/* ---------- playback clock shared by the pages ---------- */
K.play = () => { if (K.playing) return K.stop(); K.playing = true; const p = K.cur, t0 = performance.now(), s0 = p.u.t >= p.dur(p.d, p.u) - .05 ? (p.u.t = 0) : p.u.t; p.onplay?.(p.d, p.u);
  const tick = now => { if (!K.playing || K.cur !== p) return; let t = K.clock ? K.clock() : s0 + (now - t0) / 1000 * (p.u.speed || 1); const D = p.dur(p.d, p.u);
    if (t >= D) { if (p.u.loop) { K.stop(1); p.u.t = 0; return K.play(); } p.u.t = D; K.stop(); return; }
    p.u.t = t; K.draw(); K.head(); requestAnimationFrame(tick); }; requestAnimationFrame(tick); K.render(); };
K.stop = quiet => { if (!K.playing) return; K.playing = false; K.stopMix?.(); K.cur.onstop?.(K.cur.d, K.cur.u); if (!quiet) K.render(); };
K.head = () => { const p = K.cur, D = p.dur?.(p.d, p.u); if (!D) return; $$('.head').forEach(e => e.style.left = p.u.t / D * 100 + '%'); $$('[data-tc]').forEach(e => e.textContent = K.tc(p.u.t)); const r = $('[data-k="ui.t"]'); if (r) r.value = p.u.t; };
/* flags on the ruler and the scrub bar. They belong to the page and are saved with it */
K.marks = D => (K.cur.d.mk || []).filter(t => t <= D).map(t => `<i class="mk" style="left:${t / D * 100}%" title="Marker at ${K.tc(t)}"></i>`).join('');
K.transport = (o = {}) => { const u = K.cur.u, D = K.cur.dur(K.cur.d, u); return `<div class="trans"><div class="scrub"><input type="range" data-k="ui.t" data-l="Playhead" aria-label="Playhead" min="0" max="${D}" step="0.0416667" value="${u.t}">${K.marks(D)}</div><span class="tc" data-tc>${K.tc(u.t)}</span><div class="mid">${ico('skip-back', 'Go to start', '@seek', { v: 0 })}${ico('step-back', 'Previous frame', '@seek', { v: 'p' })}<button type="button" class="b g play" data-a="@play" aria-label="${K.playing ? 'Pause' : 'Play'}" title="${K.playing ? 'Pause' : 'Play'} (Space)">${I(K.playing ? 'pause' : 'play')}</button>${ico('step-forward', 'Next frame', '@seek', { v: 'n' })}${ico('repeat', 'Loop', '@loop', { on: u.loop })}${ico('pin', 'Add marker at playhead (M)', '@mk', { v: 'add' })}${o.x || ''}</div><span class="mono sub dur">${K.tc(D)}</span></div>`; };
const pct = (t, D) => (t / D * 100).toFixed(3) + '%';
K.ruler = (D, stepS) => `<div class="tr-row"><div class="hd mono gold" data-tc>${K.tc(K.cur.u.t)}</div><div class="ruler" data-ruler>${Array.from({ length: Math.ceil(D / stepS) }, (_, i) => `<span style="left:${pct(i * stepS, D)}">${K.tc(i * stepS).slice(3, 8)}</span>`).join('')}${K.marks(D)}<i class="head" style="left:${pct(K.cur.u.t, D)}"></i></div></div>`;
K.headLine = D => `<i class="head" style="left:${pct(K.cur.u.t, D)}"></i>`;

/* ---------- search, spec map and TANTRA ---------- */
const PAGEOF = {}; FEATURES.forEach(f => PAGEOF[f.id] = ['effects','color','audio','vfx','motion'][f.pg - 6]);
const STOP = new Set('the a an to of and or for in on at with this that my please tantra it is by set make'.split(' '));
const words = s => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(w => w && !STOP.has(w));
K.find = (q, page) => { const w = words(q); if (!w.length) return []; return FEATURES.filter(f => !page || PAGEOF[f.id] === page).map(f => { const n = words(f.name), m = words(f.mod); let s = 0; for (const x of w) { if (n.includes(x)) s += 3; else if (x.length > 2 && n.some(y => y.startsWith(x) || (y.length > 3 && x.startsWith(y)))) s += 2; else if (m.includes(x)) s += .5; } return [s / (1 + n.length * .06) + (PAGEOF[f.id] === K.cur.id ? .4 : 0), f]; }).filter(x => x[0] > 1).sort((a, b) => b[0] - a[0]).map(x => x[1]); };
/* open the exact place a feature lives, then outline the control */
K.go = id => { const pg = PAGEOF[id]; if (K.cur.id !== pg) { history.replaceState(null, '', '#' + pg); K.open(pg); }
  K.hide = {}; K.menu = null; const p = K.cur, w = p.where(id); p.u.modal = null; Object.assign(p.u, w || {}); if (p.arrive) { K.begin(); p.arrive(id, p.d, p.u); K.end('Prepared an example', true); } K.render();
  const e = $(`[data-f~="${id}"]`); if (e) { e.scrollIntoView({ block: 'center' }); e.classList.add('hit'); setTimeout(() => e.classList.remove('hit'), 2200); } else K.toast('There is nothing for this tool to act on right now. Undo, or reset the sample project from the Spec panel.'); return e; };
const fName = f => f.name.replace(/^.* — /, '');
let dq = '';
const drawer = () => {
  const p = K.cur, X = K.drawers[K.drawer], body = X ? X[1]() : { find: findB, spec: specB }[K.drawer]();
  return `<aside id="drawer" aria-label="${K.drawer}"><header>${{ find: 'Search commands', spec: `Page ${p.n} features` }[K.drawer] || X[0]}${ico('x', 'Close panel', '@drawer', { v: '' })}</header>${body}</aside>`;
};
const fbtn = f => `<button type="button" class="ft" data-a="@go" data-v="${f.id}">${E(fName(f))} <span class="tag ${f.pr === 'P0' ? 'gold' : ''}">${f.pr}</span><small>${f.id} · ${E(f.mod)}</small></button>`;
const findB = () => { const r = dq ? K.find(dq) : []; return `<div style="padding:10px 12px"><input class="in" id="dq" type="search" value="${E(dq)}" placeholder="Try: shot match, ripple, export lottie" aria-label="Search commands"></div><div class="body" data-scroll id="dbody">${r.slice(0, 30).map(fbtn).join('') || `<p class="sub">${dq ? 'No command matches that.' : 'Search all 324 features on pages 6 to 10. Choosing one opens the control. Nothing runs until you press it.'}</p>`}</div>`; };
const specB = () => { const p = K.cur, l = FEATURES.filter(f => PAGEOF[f.id] === p.id && (!dq || (f.name + f.id + f.mod).toLowerCase().includes(dq.toLowerCase()))); let m = ''; return `<div style="padding:10px 12px"><input class="in" id="dq" type="search" value="${E(dq)}" placeholder="Filter this page's features" aria-label="Filter features"><p class="sub" style="margin-top:8px">${l.length} features from the MVP specification. Pick one to open its control.</p><div class="row" style="margin-top:8px">${btn('Reset sample project', '@reset', { c: 's' })}</div></div><div class="body" data-scroll id="dbody">${l.map(f => (f.mod !== m ? `<div class="h" style="margin:12px 0 2px">${E(m = f.mod)}</div>` : '') + fbtn(f)).join('')}</div>`; };

/* ---------- events ---------- */
const SYS = {
  '@tab': v => { K.stop(1); K.cur.u.tab = v; K.cur.u.modal = null; K.cur.ontab?.(v, K.cur.d, K.cur.u); K.render(); }, '@undo': K.undo, '@redo': K.redo,
  '@drawer': v => { K.drawer = K.drawer === v ? null : v || null; dq = ''; K.render(); $('#dq,#tq')?.focus(); },
  '@close': () => { K.cur.u.modal = null; K.render(); }, '@go': v => K.go(v),
  '@reset': () => { const p = K.cur; K.begin(); p.d = p.doc(); K.end('Sample project reset'); p.u = p.ui(); p.restored?.(p.d, p.u); K.render(); },
  '@pnew': () => { const e = Object.fromEntries(Object.values(K.pages).map(p => [p.id, p.blank()])); K.proj.name = 'Untitled project'; K.saveProj(); K.loadDocs(e); Object.values(K.pages).forEach(p => { p.u.t = 0; }); K.render(); K.toast('New empty project. Import media to begin.'); }, '@psample': () => { K.proj.name = 'Velocity Launch Cut'; K.saveProj(); K.loadDocs({}); K.toast('Sample project loaded'); },
  '@psave': () => K.saveProject().then(() => { K.dirty = false; K.render(); }).catch(e => K.toast('The project file could not be built: ' + e.message, 6000)), '@popen': () => K.pick('.kalantra', f => K.openProject(f)),
  '@menu': v => { K.menu = K.menu === v ? null : v; K.render(); if (K.menu) $('#pop button:not([disabled])')?.focus({ preventScroll: true }); }, '@page': v => { location.hash = v; },
  '@hide': v => { K.hide = { ...K.hide, [v]: !K.hide[v] }; store.set('kalantra-1-hide', K.hide); K.render(); },
  '@full': async () => { try { document.fullscreenElement ? await document.exitFullscreen() : await document.documentElement.requestFullscreen(); } catch { K.toast('This view does not allow full screen. Press F11 instead.'); } },
  '@mk': v => { const p = K.cur, t = +p.u.t.toFixed(3); if (!p.dur || (p.empty?.(p.d, p.u))) return; const l = [...(p.d.mk || [])]; if (v === 'next' || v === 'prev') { const q = v === 'next' ? l.find(x => x > t + .03) ?? l[0] : l.findLast(x => x < t - .03) ?? l.at(-1); K.stop(1); if (q !== undefined) p.u.t = Math.min(q, p.dur(p.d, p.u)); return K.render(); }
    if (v === 'add' && l.some(x => Math.abs(x - t) < .03)) return K.toast('There is already a marker here'); K.edit({ add: `Marker added at ${K.tc(t)}`, del: 'Marker deleted', clear: 'Markers cleared' }[v], d => { d.mk = v === 'clear' ? [] : v === 'del' ? l.filter(x => Math.abs(x - t) >= .06) : [...l, t].sort((a, b) => a - b); }); },
  '@play': () => K.play(), '@loop': () => { K.cur.u.loop = !K.cur.u.loop; K.render(); }, '@modal': v => { K.cur.u.modal = v; K.render(); }, '@ui': v => { const [k, x] = v.split('='); K.set(K.cur.u, k, x === 'true' ? true : x === 'false' ? false : x); K.render(); },
  '@seek': v => { const u = K.cur.u, D = K.cur.dur(K.cur.d, u); K.stop(1); u.t = K.clamp(v === 'p' ? u.t - 1 / 24 : v === 'n' ? u.t + 1 / 24 : +v, 0, D); K.render(); },
};
document.addEventListener('click', e => {
  if (e.target.id === 'modal') return SYS['@close']();
  if (K.menu && !e.target.closest('#menu')) { K.menu = null; const it = e.target.closest('#pop [data-a]'); $('#pop')?.remove(); $$('#menu button.on').forEach(q => { q.classList.remove('on'); q.setAttribute('aria-expanded', 'false'); }); if (!it) return; }
  const l = e.target.closest('#side a'); if (l) { const id = l.hash.slice(1); if (PANEL[id]) { e.preventDefault(); return PANEL[id](); } if (!K.pages[id]) { e.preventDefault(); K.toast(`Page ${NUM[id]} belongs to ${NUM[id] < 6 ? 'Developer 1' : 'Developer 3'} and is not part of this set.`); } return; }
  const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; const { a, v } = b.dataset;
  if (a[0] === '@') return (SYS[a] || K.sys[a])(v);
  const p = K.cur; if (K.busy) return; K.begin(); const u0 = { ...p.u }, m0 = K.media.miss, r = p.act[a]?.(p.d, p.u, v, b); if (r instanceof Promise) { before = null; r.catch(e => { console.error(e); K.toast(e.message, 6000); }); return; }
  if (K.media.miss !== m0) return again(p, a, v, b, u0); K.end(typeof r === 'string' ? r : '', typeof r !== 'string'); K.render();
});
/* an action read a video frame that was still decoding: wait for the exact frame, then run it once more from the same start */
const again = async (p, a, v, b, u0) => { const s = before; try { const r = await K.exact(() => { p.d = JSON.parse(s); Object.assign(p.u, u0); p.sync?.(p.d, p.u); return p.act[a](p.d, p.u, v, b); }); before = s; K.end(typeof r === 'string' ? r : '', typeof r !== 'string'); } catch (e) { p.d = JSON.parse(s); before = null; K.toast(e.message, 6000); } K.render(); };
document.addEventListener('input', e => { const t = e.target;
  if (t.id === 'dq') { dq = t.value; return K.render(); }
  const k = t.dataset.k; if (!k) return; const ui = k.startsWith('ui.'), p = K.cur; if (!ui && before === null) K.begin();
  let v = t.type === 'checkbox' ? t.checked : t.type === 'range' ? +t.value : t.value; if (k === 'ui.t') K.stop(1);
  K.set(ui ? p.u : p.d, ui ? k.slice(3) : k, v); p.oninput?.(k, p.d, p.u, v);
  if (t.type === 'range') { const w = t.closest('.sl'), o = w?.querySelector('output'); if (o) o.textContent = fmt(v, +t.step, t.dataset.u); w?.style.setProperty('--v', (v - t.min) / (t.max - t.min)); if (k === 'ui.t') K.head(); K.draw(); }
  else if (t.type === 'search') K.render(); else if (/text/.test(t.type)) K.draw();
});
document.addEventListener('change', e => { const t = e.target, k = t.dataset.k; if (!k) return; const ui = k.startsWith('ui.');
  K.cur.onchange?.(k, K.cur.d, K.cur.u); if (!ui) K.end(t.type === 'checkbox' ? `${t.dataset.l} ${t.checked ? 'on' : 'off'}` : `${t.dataset.l} changed`, t.type === 'range' || /text/.test(t.type)); if (t.type !== 'search') setTimeout(K.render); });
document.addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'tform') { const q = $('#tq').value.trim(); if (q) K.ask(q); } });
document.addEventListener('keydown', e => { const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'range';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); K.drawer = null; SYS['@drawer']('find'); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? K.redo() : K.undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); SYS['@psave'](); }
  else if (e.key === 'Escape') { if (K.menu) { const m = K.menu; K.menu = null; K.render(); $(`#menu [data-v="${m}"]`)?.focus(); } else if (K.cur.u.modal) SYS['@close'](); else if (K.drawer) SYS['@drawer'](''); }
  else if (K.menu && /^Arrow/.test(e.key)) { e.preventDefault(); const ks = Object.keys(MENUS), dn = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (dn) { const l = $$('#pop button:not([disabled])'), i = l.indexOf(document.activeElement); l[(i + dn + l.length) % l.length]?.focus(); } else { const n = ks[(ks.indexOf(K.menu) + (e.key === 'ArrowRight' ? 1 : -1) + ks.length) % ks.length]; K.menu = null; SYS['@menu'](n); } }
  else if (e.key.toLowerCase() === 'm' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !K.cur.u.modal) SYS['@mk'](e.shiftKey ? 'next' : 'add');
  else if (/^Arrow(Left|Right)$/.test(e.key) && !typing && e.target === document.body && !K.cur.u.modal && K.cur.dur) { e.preventDefault(); SYS['@seek'](e.key === 'ArrowLeft' ? 'p' : 'n'); }
  else if (e.key === ' ' && !typing && !/BUTTON|A/.test(e.target.tagName) && K.cur.dur) { e.preventDefault(); K.play(); }
});
/* menus follow the pointer once one is open, and the bar at the bottom says what the control under the pointer does */
document.addEventListener('pointerover', e => { const m = e.target.closest?.('#menu [data-a="@menu"]'); if (K.menu && m && m.dataset.v !== K.menu) { K.menu = null; SYS['@menu'](m.dataset.v); return; }
  const h = $('#hint2'); if (!h) return; const t = e.target.closest?.('[title],[aria-label],[data-l]'); h.textContent = t ? t.title || t.getAttribute('aria-label') || t.dataset.l || 'Ready' : 'Ready'; });
document.addEventListener('pointerdown', e => { const r = e.target.closest('[data-ruler]'); if (r) { K.stop(1); const mv = x => { const b = r.getBoundingClientRect(); K.cur.u.t = K.clamp((x.clientX - b.left) / b.width, 0, 1) * K.cur.dur(K.cur.d, K.cur.u); K.head(); K.draw(); }; mv(e); K.drag(mv, () => K.render()); return; }
  const c = e.target.closest('[data-drag]'); if (c && K.cur.drag) { const h = K.cur.drag(c.dataset.drag, e, c, K.cur.d, K.cur.u); if (h) { if (h.move) e.preventDefault(); let moved = 0; const x0 = e.clientX, y0 = e.clientY; if (before === null) K.begin(); K.drag(m => { if (moved || Math.hypot(m.clientX - x0, m.clientY - y0) > 2) { moved = 1; h.move?.(m.clientX - x0, m.clientY - y0, m); K.draw(); } }, () => { K.end(typeof h.label === 'function' ? h.label() : h.label, !moved); if (moved) { const stop = ev => ev.stopPropagation(); document.addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => document.removeEventListener('click', stop, true), 0); } if (moved || !h.click) K.render(); }); } } });
K.drag = (mv, up) => { const f = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', f); removeEventListener('pointercancel', f); up(); }; addEventListener('pointermove', mv); addEventListener('pointerup', f); addEventListener('pointercancel', f); };
/* pointer position in canvas or svg units */
K.pos = (e, c, w, h) => { const b = c.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * w, (e.clientY - b.top) / b.height * h]; };

/* ---------- project dialog ---------- */
K.modals.project = () => ({ title: 'Project', body: `<div class="g2"><label class="f">Project name<input class="in" data-pj="name" value="${E(K.proj.name)}"></label><label class="f">Your name<input class="in" data-pj="user" value="${E(K.proj.user)}"></label></div>
  <p class="sub" style="margin:12px 0">Every change is kept in this browser as you work. Save a project file to back it up or move it to another computer. It holds all five pages and ${K.media.items.length} media file${K.media.items.length === 1 ? '' : 's'}.</p>${K.media.note ? `<div class="note warn" style="margin-bottom:12px">${E(K.media.note)}</div>` : ''}
  <div class="row">${btn('Save project file', '@psave', { c: 'g', i: 'save' })}${btn('Open project file…', '@popen')}</div><div class="h" style="margin:18px 0 6px">Start again</div><div class="row">${btn('New empty project', '@pnew')}${btn('Load the sample project', '@psample')}</div><p class="sub" style="margin-top:6px">This replaces the edits on all five pages. Imported media stays in the media panel.</p>` });
document.addEventListener('input', e => { const k = e.target.dataset?.pj; if (k) { K.proj[k] = e.target.value.slice(0, 80); K.saveProj(); } });
document.addEventListener('change', e => { if (e.target.dataset?.pj) K.render(); });

/* ---------- files ---------- */
K.save = async (name, data, type = 'application/octet-stream') => {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (window.claude?.use) { const dl = await claude.use('downloads'); if (!dl) return K.toast('Downloads are not available in this view.'); try { await dl.save({ filename: name, data: blob }); K.toast(`Saved ${name}`); } catch { K.toast('The download was cancelled.'); } return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); K.toast(`Saved ${name}`);
};
K.pick = (accept, cb, multiple) => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = !!multiple; i.onchange = () => i.files.length && cb(multiple ? [...i.files] : i.files[0]); i.click(); };
K.images = {}; /* decoded sample footage */
K.boot = async () => { await Promise.all(Object.entries(ASSETS).map(async ([k, s]) => { const i = new Image(); i.src = s; await i.decode(); K.images[k] = i; }));
  await K.media.open(); const go = () => K.open(location.hash.slice(1)); addEventListener('hashchange', go); addEventListener('resize', () => K.draw()); go(); };
