'use strict';

const STORE_KEY = 'pjatk.events.v1';
const META_KEY = 'pjatk.meta.v1';
const AUTH_KEY = 'pjatk.auth.v1';
const API_URL = 'https://plan-pjatk.mwieczorek02.workers.dev';
const REFRESH_AFTER = 30 * 60e3;
const TZ = 'Europe/Warsaw';

const load = (k, def) => { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

let events = load(STORE_KEY, []).map(e => ({ ...e, start: new Date(e.start), end: new Date(e.end) }));
let meta = load(META_KEY, {});
let selected = startOfDay(new Date());
let showLogin = false;
let syncing = false;

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function startOfWeek(d) { const x = startOfDay(d); const wd = (x.getDay() + 6) % 7; return addDays(x, -wd); }
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const fmtTime = d => d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

function tzOffset(date, tz = TZ) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).reduce((a, x) => (a[x.type] = x.value, a), {});
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}
function zonedToDate(y, mo, d, h, mi, s, tz = TZ) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let off = tzOffset(new Date(guess), tz);
  let ts = guess - off * 60000;
  const off2 = tzOffset(new Date(ts), tz);
  if (off2 !== off) ts = guess - off2 * 60000;
  return new Date(ts);
}

function unescapeIcs(v) { return v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1'); }

function parseIcsDate(value, params) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) { const d = new Date(value); return isNaN(d) ? null : { date: d, utc: false }; }
  const [, y, mo, d, h = '0', mi = '0', s = '0', z] = m;
  if (z) return { date: new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)), utc: true };
  let tz = TZ;
  if (params.TZID) {
    const cand = params.TZID.replace(/^"|"$/g, '');
    try { new Intl.DateTimeFormat('en', { timeZone: cand }); tz = cand; } catch { }
  }
  return { date: zonedToDate(+y, +mo, +d, +h, +mi, +s, tz), utc: false };
}

function parseIcs(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur) out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const [name, ...paramParts] = line.slice(0, idx).split(';');
    const params = Object.fromEntries(paramParts.map(p => { const i = p.indexOf('='); return [p.slice(0, i).toUpperCase(), p.slice(i + 1)]; }));
    const value = line.slice(idx + 1);
    const key = name.toUpperCase();
    if (key === 'DTSTART' || key === 'DTEND') cur[key] = parseIcsDate(value, params);
    else cur[key] = unescapeIcs(value);
  }
  return out.filter(e => e.DTSTART).map(toEvent);
}

const KINDS = [
  { re: /egzamin|zaliczenie|kolokwium|poprawk/i, label: 'Egzamin', color: 'var(--red)' },
  { re: /wyk[łl]ad/i, label: 'Wykład', color: 'var(--tint)' },
  { re: /[ćc]wiczeni|cw\b|ćw\b/i, label: 'Ćwiczenia', color: 'var(--green)' },
  { re: /lektorat|j[eę]zyk/i, label: 'Lektorat', color: 'var(--orange)' },
  { re: /laboratori|lab\b/i, label: 'Laboratorium', color: 'var(--teal)' },
  { re: /seminari|projekt|proseminari/i, label: 'Seminarium', color: 'var(--purple)' },
  { re: /internet|online|e-?learning/i, label: 'Online', color: 'var(--indigo)' },
];

function parseSummary(summary = '', location = '') {
  const s = summary.replace(/\s+/g, ' ').trim();
  let title = s, code = '', kindText = '', room = location.trim().replace(/^[A-Z]{1,2}, (?=\S)/, '');
  const gakko = /^(?:(\S+) - )?(.+?)(?: \(([^()]+)\))?$/.exec(s);
  const legacy = /^(.+?)\s+(\S+)\s+s\.\s*(.+)$/.exec(s);
  if (/ - /.test(s) || /\([^()]+\)$/.test(s)) {
    code = gakko[1] || '';
    title = gakko[2];
    kindText = gakko[3] || '';
  } else if (/^egzamin\b/i.test(s)) {
    kindText = 'egzamin';
    title = s.replace(/^egzamin\s*/i, '').split(/\s+s\.\s*/)[0].trim();
    const r = /^(.*)\bs\.\s*(\S.*?)\s*$/.exec(s);
    if (!room && r) room = r[2];
  } else if (legacy) {
    [, title, kindText] = legacy;
    if (!room) room = legacy[3];
  }
  const kind = KINDS.find(k => k.re.test(kindText)) || KINDS.find(k => k.re.test(s));
  return { title: title || s || 'Zajęcia', code, room, kind: kind ? kind.label : (kindText || ''), color: kind ? kind.color : 'var(--teal)' };
}

function toEvent(raw) {
  const start = raw.DTSTART.date;
  const end = raw.DTEND ? raw.DTEND.date : new Date(start.getTime() + 90 * 60000);
  const p = parseSummary(raw.SUMMARY, raw.LOCATION || '');
  const description = raw.DESCRIPTION || '';
  const group = raw['X-PJATK-GROUP'] || (/^Grupa: (.+)$/m.exec(description) || [])[1] || '';
  const building = (/^Budynek: (.+)$/m.exec(description) || [])[1] || (/^([A-Z]{1,2}), /.exec(raw.LOCATION || '') || [])[1] || '';
  return {
    id: raw.UID || `${start.getTime()}|${raw.SUMMARY}`,
    start, end,
    title: p.title, code: p.code, room: p.room, kind: p.kind, color: p.color,
    group, building,
    summary: raw.SUMMARY || '', description,
  };
}

function mergeEvents(incoming, source) {
  if (!incoming.length) return 0;
  const min = Math.min(...incoming.map(e => startOfDay(e.start).getTime()));
  const max = Math.max(...incoming.map(e => addDays(startOfDay(e.end), 1).getTime()));
  events = events.filter(e => e.start.getTime() < min || e.start.getTime() >= max).concat(incoming);
  events.sort((a, b) => a.start - b.start);
  save(STORE_KEY, events);
  meta = { ...meta, updated: Date.now(), source };
  save(META_KEY, meta);
  return incoming.length;
}

const $ = s => document.querySelector(s);
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function eventsByDay() {
  const map = new Map();
  for (const e of events) { const k = dayKey(e.start); (map.get(k) || map.set(k, []).get(k)).push(e); }
  return map;
}

function updatedLine() {
  const t = meta.lastSync || meta.updated;
  if (!t) return document.createTextNode('');
  const min = Math.round((Date.now() - t) / 60000);
  const ago = min < 1 ? 'przed chwilą' : min < 60 ? `${min} min temu` : min < 1440 ? `${Math.floor(min / 60)} h temu` : new Date(t).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
  return el('div', 'updated', syncing ? 'Aktualizowanie…' : `Zaktualizowano ${ago}`);
}

function render() {
  const byDay = eventsByDay();
  const today = startOfDay(new Date());
  const ws = startOfWeek(selected);

  $('#navTitle').textContent = selected.toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' });
  $('#todayBtn').style.visibility = sameDay(selected, today) ? 'hidden' : 'visible';

  const wd = $('#weekDays'); wd.innerHTML = '';
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i);
    const b = el('button', 'wd' + (sameDay(d, today) ? ' today' : '') + (sameDay(d, selected) ? ' selected' : ''));
    b.type = 'button';
    b.setAttribute('aria-label', d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' }));
    const has = byDay.has(dayKey(d));
    b.innerHTML = `<span class="wd-name">${d.toLocaleDateString('pl-PL', { weekday: 'short' }).replace('.', '').slice(0, 3)}</span><span class="wd-num">${d.getDate()}</span><span class="wd-dot${has ? '' : ' none'}"></span>`;
    b.onclick = () => { selected = d; render(); };
    wd.appendChild(b);
  }

  const title = $('#dayTitle');
  const rel = sameDay(selected, today) ? 'Dziś' : sameDay(selected, addDays(today, 1)) ? 'Jutro' : sameDay(selected, addDays(today, -1)) ? 'Wczoraj' : null;
  const dateStr = selected.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
  title.innerHTML = rel ? `${rel}<small>${esc(dateStr)}</small>` : esc(dateStr);

  const list = $('#dayList'); list.innerHTML = '';
  if (!events.length || showLogin) {
    list.appendChild($('#emptyTpl').content.cloneNode(true));
    const auth = load(AUTH_KEY, null);
    if (auth) $('#loginUser').value = auth.login;
    $('#loginForm').addEventListener('submit', onLogin);
    return;
  }

  const dayEvents = byDay.get(dayKey(selected)) || [];
  if (!dayEvents.length) {
    const next = events.find(e => e.start >= addDays(selected, 1));
    const free = el('div', 'free', `<div class="big">☕️</div><p><b>Brak zajęć</b></p>`);
    if (next) {
      const p = el('p'); const a = el('a', null, `Następne: ${esc(next.start.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' }))}`);
      a.href = '#'; a.onclick = ev => { ev.preventDefault(); selected = startOfDay(next.start); render(); };
      p.appendChild(a); free.appendChild(p);
    }
    list.appendChild(free);
    list.appendChild(updatedLine());
    return;
  }

  const now = new Date();
  dayEvents.forEach((e, i) => {
    if (i > 0) {
      const gapMin = Math.round((e.start - dayEvents[i - 1].end) / 60000);
      if (gapMin >= 15) list.appendChild(el('div', 'gap', `Przerwa ${gapMin >= 60 ? `${Math.floor(gapMin / 60)} h ${gapMin % 60 ? (gapMin % 60) + ' min' : ''}` : gapMin + ' min'}`));
    }
    const b = el('button', 'event' + (e.end < now ? ' past' : '') + (e.start <= now && now < e.end ? ' now' : ''));
    b.type = 'button';
    b.style.setProperty('--c', e.color);
    b.innerHTML = `
      <div class="ev-time"><span class="ev-start">${fmtTime(e.start)}</span><span class="ev-end">${fmtTime(e.end)}</span></div>
      <div class="ev-bar"></div>
      <div class="ev-body">
        <div class="ev-title">${esc(e.title)}</div>
        <div class="ev-meta">${e.room ? `<span>📍 ${esc(e.room)}</span>` : ''}${e.group ? `<span>👥 ${esc(e.group)}</span>` : ''}</div>
        ${e.kind ? `<span class="ev-tag">${esc(e.kind)}</span>` : ''}
      </div>`;
    b.onclick = () => openDetail(e);
    list.appendChild(b);
  });
  list.appendChild(updatedLine());
}

function openSheet(id) {
  $('#sheetBackdrop').hidden = false; $(id).hidden = false;
  if (id === '#sheet') fillSettings();
}
function closeSheets() { $('#sheetBackdrop').hidden = true; $('#sheet').hidden = true; $('#detail').hidden = true; }

function fillSettings() {
  $('#statCount').textContent = events.length;
  $('#statUpdated').textContent = meta.updated ? new Date(meta.updated).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const auth = load(AUTH_KEY, null);
  $('#accountIn').hidden = !auth;
  $('#accountOut').hidden = !!auth;
  if (auth) $('#accountName').textContent = auth.login;
  $('#syncState').textContent = syncing ? 'Pobieranie…' : '';
}

function openDetail(e) {
  const dur = Math.round((e.end - e.start) / 60000);
  const rows = [
    ['Godziny', `${fmtTime(e.start)} – ${fmtTime(e.end)} (${dur} min)`],
    ['Sala', e.room],
    ['Budynek', e.building],
    ['Grupa', e.group],
    ['Kod', e.code],
    ['Typ', e.kind],
  ].filter(([, v]) => v);
  $('#detailBody').innerHTML = `
    <div class="detail-head">
      ${e.kind ? `<span class="ev-tag" style="--c:${e.color}">${esc(e.kind)}</span>` : ''}
      <h3>${esc(e.title)}</h3>
      <p>${esc(e.start.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' }))}</p>
    </div>
    <div class="group">${rows.map(([k, v]) => `<div class="row"><span class="row-label">${k}</span><span class="row-value">${esc(v)}</span></div>`).join('')}</div>`;
  openSheet('#detail');
}

let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

async function importText(text, source) {
  if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('To nie wygląda na plik iCalendar (.ics).');
  const parsed = parseIcs(text);
  if (!parsed.length) throw new Error('Plik nie zawiera żadnych zajęć.');
  const n = mergeEvents(parsed, source);
  const upcoming = events.find(e => e.end >= new Date());
  if (upcoming && !(eventsByDay().get(dayKey(selected)))) selected = startOfDay(upcoming.start);
  render();
  return n;
}

async function fetchPlan(login, password) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login, password }),
      cache: 'no-store',
    });
  } catch {
    throw new Error('Brak połączenia z serwerem.');
  }
  const text = await res.text();
  if (res.status === 401) { const e = new Error('Nieprawidłowy login lub hasło.'); e.auth = true; throw e; }
  if (!res.ok) throw new Error(text || `Serwer zwrócił ${res.status}.`);
  return text;
}

async function syncNow({ silent = false } = {}) {
  const auth = load(AUTH_KEY, null);
  if (!auth || syncing) return;
  syncing = true;
  render();
  if (!$('#sheet').hidden) fillSettings();
  try {
    const n = await importText(await fetchPlan(auth.login, auth.password), 'sync');
    meta = { ...meta, lastSync: Date.now() }; save(META_KEY, meta);
    if (!silent) toast(`Zaktualizowano: ${n} zajęć`);
  } catch (err) {
    if (err.auth) { localStorage.removeItem(AUTH_KEY); showLogin = true; render(); }
    if (!silent || err.auth) toast(err.message);
  } finally {
    syncing = false;
    render();
    if (!$('#sheet').hidden) fillSettings();
  }
}

async function onLogin(ev) {
  ev.preventDefault();
  const login = $('#loginUser').value.trim();
  const password = $('#loginPass').value;
  if (!login || !password) return;
  const btn = $('#loginBtn');
  btn.disabled = true; btn.textContent = 'Logowanie…';
  try {
    const text = await fetchPlan(login, password);
    save(AUTH_KEY, { login, password });
    showLogin = false;
    const n = await importText(text, 'sync');
    meta = { ...meta, lastSync: Date.now() }; save(META_KEY, meta);
    toast(`Wczytano ${n} zajęć`);
  } catch (err) {
    toast(err.message);
    btn.disabled = false; btn.textContent = 'Zaloguj';
  }
}

function autoRefresh() {
  if (load(AUTH_KEY, null) && (!meta.lastSync || Date.now() - meta.lastSync > REFRESH_AFTER)) syncNow({ silent: true });
}

document.addEventListener('click', ev => {
  const a = ev.target.closest('[data-action]');
  if (!a) return;
  if (a.dataset.action === 'import') $('#fileInput').click();
  if (a.dataset.action === 'login') { closeSheets(); showLogin = true; render(); }
});

$('#fileInput').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = '';
  if (!f) return;
  try { const n = await importText(await f.text(), 'file'); closeSheets(); toast(`Wczytano ${n} zajęć`); }
  catch (err) { toast(err.message); }
});

$('#todayBtn').onclick = () => { selected = startOfDay(new Date()); render(); };
$('#prevWeek').onclick = () => { selected = addDays(selected, -7); render(); };
$('#nextWeek').onclick = () => { selected = addDays(selected, 7); render(); };
$('#settingsBtn').onclick = () => openSheet('#sheet');
$('#sheetDone').onclick = closeSheets;
$('#detailDone').onclick = closeSheets;
$('#sheetBackdrop').onclick = closeSheets;
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') closeSheets();
  if (ev.target.matches?.('input')) return;
  if (!$('#sheet').hidden || !$('#detail').hidden) return;
  if (ev.key === 'ArrowLeft') { selected = addDays(selected, -1); render(); }
  if (ev.key === 'ArrowRight') { selected = addDays(selected, 1); render(); }
});

$('#syncNow').onclick = () => syncNow();
$('#logoutBtn').onclick = () => {
  if (!confirm('Wylogować się i usunąć zapisany plan z tego urządzenia?')) return;
  localStorage.removeItem(AUTH_KEY);
  events = []; meta = {}; save(STORE_KEY, events); save(META_KEY, meta); closeSheets(); render();
};
$('#clearData').onclick = () => {
  if (!confirm('Usunąć zapisany plan z tego urządzenia?')) return;
  events = []; meta = {}; save(STORE_KEY, events); save(META_KEY, meta); closeSheets(); render();
};

function swipe(node, onLeft, onRight) {
  let x0 = null, y0 = null;
  node.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  node.addEventListener('touchend', e => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx < 0 ? onLeft : onRight)();
  }, { passive: true });
}
swipe($('#week'), () => { selected = addDays(selected, 7); render(); }, () => { selected = addDays(selected, -7); render(); });
swipe($('#main'), () => { selected = addDays(selected, 1); render(); }, () => { selected = addDays(selected, -1); render(); });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  render();
  autoRefresh();
});

render();
autoRefresh();
setInterval(() => { if (!document.activeElement?.matches('input')) render(); }, 60000);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

