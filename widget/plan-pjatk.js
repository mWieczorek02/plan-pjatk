const API_URL = 'https://plan-pjatk.mwieczorek02.workers.dev';
const APP_URL = 'https://mwieczorek02.github.io/plan-pjatk/';
const TZ = 'Europe/Warsaw';
const KEY_LOGIN = 'plan-pjatk.login';
const KEY_PASSWORD = 'plan-pjatk.password';
const CACHE_FILE = 'plan-pjatk.ics';

const C = {
  bg: Color.dynamic(new Color('#ffffff'), new Color('#1c1c1e')),
  label: Color.dynamic(new Color('#000000'), new Color('#ffffff')),
  label2: Color.dynamic(new Color('#3c3c43', 0.6), new Color('#ebebf5', 0.6)),
  red: Color.dynamic(new Color('#ff3b30'), new Color('#ff453a')),
  blue: Color.dynamic(new Color('#007aff'), new Color('#0a84ff')),
  green: Color.dynamic(new Color('#34c759'), new Color('#30d158')),
  orange: Color.dynamic(new Color('#ff9500'), new Color('#ff9f0a')),
  teal: Color.dynamic(new Color('#30b0c7'), new Color('#40c8e0')),
  purple: Color.dynamic(new Color('#af52de'), new Color('#bf5af2')),
};

const KINDS = [
  [/egzamin|zaliczenie|kolokwium|poprawk/i, 'red'],
  [/wyk[łl]ad/i, 'blue'],
  [/[ćc]wiczeni/i, 'green'],
  [/lektorat|j[eę]zyk/i, 'orange'],
  [/laboratori|lab\b/i, 'teal'],
  [/seminari|projekt/i, 'purple'],
];

function tzOffset(date) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).reduce((a, x) => (a[x.type] = x.value, a), {});
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - date.getTime()) / 60000);
}

function parseDate(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0', z] = m;
  const guess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  if (z) return new Date(guess);
  const first = guess - tzOffset(new Date(guess)) * 60000;
  return new Date(guess - tzOffset(new Date(first)) * 60000);
}

function parseSummary(summary) {
  const s = summary.replace(/\s+/g, ' ').trim();
  let title = s, kind = '', room = '';
  if (/ - /.test(s) || /\([^()]+\)$/.test(s)) {
    const m = /^(?:(\S+) - )?(.+?)(?: \(([^()]+)\))?$/.exec(s);
    title = m[2]; kind = m[3] || '';
  } else if (/^egzamin\b/i.test(s)) {
    kind = 'egzamin';
    title = s.replace(/^egzamin\s*/i, '').split(/\s+s\.\s*/)[0].trim();
    const r = /^(.*)\bs\.\s*(\S.*?)\s*$/.exec(s);
    if (r) room = r[2];
  } else {
    const m = /^(.+?)\s+(\S+)\s+s\.\s*(.+)$/.exec(s);
    if (m) [, title, kind, room] = m;
  }
  const match = KINDS.find(([re]) => re.test(kind) || re.test(s));
  return { title, kind, room, color: C[match ? match[1] : 'teal'] };
}

function parseIcs(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur && cur.DTSTART) out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    cur[line.slice(0, i).split(';')[0].toUpperCase()] = line.slice(i + 1).replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  }
  return out.map(e => {
    const start = parseDate(e.DTSTART);
    const end = e.DTEND ? parseDate(e.DTEND) : new Date(start.getTime() + 90 * 60000);
    const p = parseSummary(e.SUMMARY || '');
    return { start, end, ...p, room: (e.LOCATION || '').replace(/^[A-Z]{1,2}, (?=\S)/, '') || p.room };
  }).filter(e => e.start).sort((a, b) => a.start - b.start);
}

async function askCredentials() {
  const a = new Alert();
  a.title = 'Plan PJATK';
  a.message = 'Zaloguj się danymi do Gakko. Zostaną zapisane w pęku kluczy iPhone’a.';
  a.addTextField('Login', Keychain.contains(KEY_LOGIN) ? Keychain.get(KEY_LOGIN) : '');
  a.addSecureTextField('Hasło', '');
  a.addAction('Zapisz');
  a.addCancelAction('Anuluj');
  if (await a.presentAlert() === -1) return false;
  Keychain.set(KEY_LOGIN, a.textFieldValue(0).trim());
  Keychain.set(KEY_PASSWORD, a.textFieldValue(1));
  return true;
}

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function loadEvents() {
  const fm = FileManager.local();
  const cachePath = fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
  if (Keychain.contains(KEY_LOGIN) && Keychain.contains(KEY_PASSWORD)) {
    try {
      const now = new Date();
      const req = new Request(API_URL);
      req.method = 'POST';
      req.headers = { 'Content-Type': 'application/json' };
      req.timeoutInterval = 25;
      req.body = JSON.stringify({
        login: Keychain.get(KEY_LOGIN),
        password: Keychain.get(KEY_PASSWORD),
        from: ymd(new Date(now.getTime() - 86400000)),
        to: ymd(new Date(now.getTime() + 21 * 86400000)),
      });
      const text = await req.loadString();
      if (req.response.statusCode === 401) return { error: 'Nieprawidłowy login lub hasło' };
      if (req.response.statusCode === 200 && text.includes('BEGIN:VCALENDAR')) {
        fm.writeString(cachePath, text);
        return { events: parseIcs(text) };
      }
    } catch (e) {}
  } else {
    return { error: 'Otwórz skrypt w Scriptable, żeby się zalogować' };
  }
  if (fm.fileExists(cachePath)) return { events: parseIcs(fm.readString(cachePath)), stale: true };
  return { error: 'Brak połączenia' };
}

const fmtTime = d => d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

function dayLabel(d, now) {
  const a = new Date(d); a.setHours(0, 0, 0, 0);
  const b = new Date(now); b.setHours(0, 0, 0, 0);
  const diff = Math.round((a - b) / 86400000);
  if (diff === 0) return 'Dziś';
  if (diff === 1) return 'Jutro';
  return d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'short' });
}

function relative(e, now) {
  if (e.start <= now) return `trwa, do ${fmtTime(e.end)}`;
  const min = Math.round((e.start - now) / 60000);
  if (min < 60) return `za ${min} min`;
  if (min < 12 * 60) return `za ${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim();
  return `${dayLabel(e.start, now)}, ${fmtTime(e.start)}`;
}

function text(stack, value, size, color, weight = 'regular', lines = 1) {
  const t = stack.addText(value);
  t.font = weight === 'bold' ? Font.boldSystemFont(size) : weight === 'semibold' ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  t.textColor = color;
  t.lineLimit = lines;
  t.minimumScaleFactor = 0.8;
  return t;
}

function header(w, now, stale) {
  const h = w.addStack();
  h.centerAlignContent();
  text(h, now.toLocaleDateString('pl-PL', { weekday: 'long' }).toUpperCase(), 11, C.red, 'semibold');
  h.addSpacer();
  if (stale) text(h, 'offline', 10, C.label2);
}

function eventRow(w, e, now, compact) {
  const row = w.addStack();
  row.layoutHorizontally();
  const bar = row.addStack();
  bar.size = new Size(4, compact ? 30 : 36);
  bar.cornerRadius = 2;
  bar.backgroundColor = e.color;
  row.addSpacer(8);
  const col = row.addStack();
  col.layoutVertically();
  text(col, e.title, compact ? 14 : 15, C.label, 'semibold');
  text(col, `${fmtTime(e.start)}–${fmtTime(e.end)}${e.room ? ` · ${e.room}` : ''}`, 12, C.label2);
}

function buildSmall(w, upcoming, now, stale) {
  header(w, now, stale);
  w.addSpacer(6);
  const e = upcoming[0];
  if (!e) { text(w, 'Brak zajęć', 16, C.label, 'semibold'); w.addSpacer(); return; }
  text(w, relative(e, now), 12, e.color, 'semibold');
  w.addSpacer(2);
  text(w, e.title, 17, C.label, 'bold', 2);
  w.addSpacer();
  text(w, fmtTime(e.start) + '–' + fmtTime(e.end), 13, C.label2);
  if (e.room) text(w, e.room, 13, C.label2, 'semibold');
}

function buildList(w, upcoming, now, stale, max) {
  header(w, now, stale);
  w.addSpacer(6);
  if (!upcoming.length) { text(w, 'Brak zajęć w najbliższym czasie 🎉', 15, C.label, 'semibold'); w.addSpacer(); return; }
  text(w, relative(upcoming[0], now), 12, upcoming[0].color, 'semibold');
  w.addSpacer(6);
  let lastDay = dayLabel(upcoming[0].start, now);
  upcoming.slice(0, max).forEach((e, i) => {
    const label = dayLabel(e.start, now);
    if (i > 0 && label !== lastDay) {
      w.addSpacer(4);
      text(w, label, 11, C.label2, 'semibold');
      w.addSpacer(2);
      lastDay = label;
    } else if (i > 0) w.addSpacer(6);
    eventRow(w, e, now, max <= 2);
  });
  w.addSpacer();
}

function buildAccessory(w, upcoming, now, family) {
  const e = upcoming[0];
  if (family === 'accessoryInline') {
    w.addText(e ? `${fmtTime(e.start)} ${e.title}${e.room ? ` · ${e.room}` : ''}` : 'Brak zajęć');
    return;
  }
  if (!e) { w.addText('Brak zajęć'); return; }
  const t1 = w.addText(relative(e, now)); t1.font = Font.semiboldSystemFont(12);
  const t2 = w.addText(e.title); t2.font = Font.boldSystemFont(14); t2.lineLimit = 1;
  const t3 = w.addText(`${fmtTime(e.start)}–${fmtTime(e.end)}${e.room ? ` · ${e.room}` : ''}`); t3.font = Font.systemFont(12);
}

async function createWidget(family) {
  const w = new ListWidget();
  w.url = APP_URL;
  const now = new Date();
  const res = await loadEvents();
  const upcoming = (res.events || []).filter(e => e.end > now);
  const next = upcoming[0];
  w.refreshAfterDate = new Date(Math.min(now.getTime() + 30 * 60000, next ? (next.start > now ? next.start : next.end).getTime() + 60000 : Infinity));

  if (family.startsWith('accessory')) {
    if (res.error) w.addText(res.error); else buildAccessory(w, upcoming, now, family);
    return w;
  }

  w.backgroundColor = C.bg;
  w.setPadding(14, 14, 14, 14);
  if (res.error) {
    header(w, now, false);
    w.addSpacer(6);
    text(w, res.error, 14, C.label, 'semibold', 3);
    w.addSpacer();
    return w;
  }
  if (family === 'small') buildSmall(w, upcoming, now, res.stale);
  else buildList(w, upcoming, now, res.stale, family === 'large' ? 6 : 2);
  return w;
}

if (config.runsInWidget || config.runsInAccessoryWidget) {
  Script.setWidget(await createWidget(config.widgetFamily || 'small'));
} else {
  if (!Keychain.contains(KEY_PASSWORD)) await askCredentials();
  else {
    const a = new Alert();
    a.title = 'Plan PJATK';
    a.addAction('Podgląd: mały');
    a.addAction('Podgląd: średni');
    a.addAction('Podgląd: duży');
    a.addAction('Zmień login i hasło');
    a.addCancelAction('Zamknij');
    const choice = await a.presentSheet();
    if (choice === 3) await askCredentials();
    else if (choice >= 0) {
      const family = ['small', 'medium', 'large'][choice];
      const w = await createWidget(family);
      if (family === 'small') await w.presentSmall();
      else if (family === 'medium') await w.presentMedium();
      else await w.presentLarge();
    }
  }
}
Script.complete();
