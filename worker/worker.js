const GAKKO = 'https://gakko.pjwstk.edu.pl';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DEFAULT_ORIGINS = ['https://mwieczorek02.github.io', 'http://localhost:8000'];

class LoginError extends Error {}

export default {
  async fetch(request, env) {
    const origins = env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map(o => o.trim()) : DEFAULT_ORIGINS;
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': origins.includes(origin) ? origin : origins[0],
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const reply = (body, status = 200, type = 'text/plain; charset=utf-8') =>
      new Response(body, { status, headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'no-store' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return reply('Method not allowed', 405);
    if (origin && !origins.includes(origin)) return reply('Forbidden', 403);

    let body;
    try { body = await request.json(); } catch { return reply('Nieprawidłowe zapytanie', 400); }
    const login = typeof body.login === 'string' ? body.login.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!login || !password || login.length > 100 || password.length > 128) return reply('Podaj login i hasło', 400);

    const today = new Date();
    const from = mondayOf(parseDay(body.from) || addDays(today, -14));
    const to = parseDay(body.to) || addDays(today, 150);

    try {
      const req = await signIn(login, password);
      const entries = await fetchWeeks(req, from, to);
      return reply(toIcs(entries), 200, 'text/calendar; charset=utf-8');
    } catch (err) {
      if (err instanceof LoginError) return reply(err.message || 'Nieprawidłowy login lub hasło', 401);
      return reply(`Nie udało się pobrać planu: ${err.message}`, 502);
    }
  },
};

function createClient() {
  const jars = new Map();
  const jarFor = host => jars.get(host) || jars.set(host, new Map()).get(host);
  return async function req(url, init = {}) {
    const u = new URL(url);
    const jar = jarFor(u.host);
    const headers = new Headers(init.headers);
    headers.set('User-Agent', UA);
    headers.set('Accept-Language', 'pl-PL,pl;q=0.9');
    if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await fetch(u.toString(), { ...init, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || /expires=thu, 01[- ]jan[- ]1970/i.test(c)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
}

async function follow(req, res, url, limit = 8) {
  while (res.status >= 300 && res.status < 400 && limit-- > 0) {
    const loc = res.headers.get('location');
    await res.arrayBuffer();
    url = new URL(decode(loc), url).toString();
    res = await req(url);
  }
  return { res, url };
}

const decode = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const formBody = fields => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});

function hiddenInputs(html) {
  const out = {};
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/type=["']?hidden/i.test(tag)) continue;
    const name = /name=["']([^"']+)["']/i.exec(tag);
    const value = /value=["']([^"']*)["']/i.exec(tag);
    if (name) out[decode(name[1])] = value ? decode(value[1]) : '';
  }
  return out;
}

async function signIn(login, password) {
  const req = createClient();
  const userName = /[@\\]/.test(login) ? login : `${login}@pjwstk.edu.pl`;
  const start = `${GAKKO}/`;

  let { res, url } = await follow(req, await req(start), start);
  if (!new URL(url).host.startsWith('adfs.')) throw new Error(`nie znaleziono strony logowania (HTTP ${res.status} z ${new URL(url).host}${new URL(url).pathname})`);
  const loginPage = await res.text();
  const action = /<form[^>]+id=["']loginForm["'][^>]*action=["']([^"']+)["']/i.exec(loginPage)
    || /<form[^>]+action=["']([^"']+)["'][^>]*id=["']loginForm["']/i.exec(loginPage);
  if (!action) throw new Error('zmienił się formularz logowania');
  const actionUrl = new URL(decode(action[1]), url).toString();

  res = await req(actionUrl, formBody({ UserName: userName, Password: password, AuthMethod: 'FormsAuthentication' }));
  ({ res, url } = await follow(req, res, actionUrl));
  const page = await res.text();

  const post = /<form[^>]+action=["'](https?:\/\/[^"'?]+\/signin-oidc)["']/i.exec(page);
  const fields = hiddenInputs(page);
  if (!post || !(fields.id_token || fields.code)) {
    if (/errorText|passwordInput/i.test(page)) throw new LoginError('Nieprawidłowy login lub hasło');
    throw new LoginError('Konto wymaga dodatkowego potwierdzenia logowania, którego aplikacja nie obsługuje');
  }
  const signinUrl = new URL(decode(post[1]), url).toString();
  res = await req(signinUrl, formBody(fields));
  ({ res } = await follow(req, res, signinUrl));
  await res.arrayBuffer();
  return req;
}

async function fetchWeeks(req, from, to) {
  const weeks = [];
  for (let d = from; d <= to; d = addDays(d, 7)) weeks.push(ymd(d));
  const entries = [];
  for (let i = 0; i < weeks.length; i += 6) {
    const batch = await Promise.all(weeks.slice(i, i + 6).map(async w => {
      const res = await req(`${GAKKO}/apiv2/api/student-schedule/week?weekStartDate=${w}`, { headers: { Accept: 'application/json' } });
      if (res.status === 401 || (res.status >= 300 && res.status < 400)) throw new LoginError('Nie udało się zalogować do Gakko');
      if (!res.ok) throw new Error(`Gakko zwróciło ${res.status}`);
      return res.json();
    }));
    for (const list of batch) entries.push(...list);
  }
  return entries;
}

const esc = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
const icsTime = (date, time) => `${date.slice(0, 10).replace(/-/g, '')}T${time.slice(0, 8).replace(/:/g, '')}`;
const hex = n => Number(n).toString(16).padStart(2, '0');

function toIcs(entries) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//plan-pjatk//PL', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Plan PJATK'];
  const seen = new Set();
  for (const e of entries) {
    const uid = `${e.scheduleEntryId}-${icsTime(e.date, e.startTime)}@plan-pjatk`;
    if (seen.has(uid)) continue;
    seen.add(uid);
    const title = [e.subjectCode, e.subjectName].filter(Boolean).join(' - ') || (e.isReservation ? 'Rezerwacja' : 'Zajęcia');
    const desc = [e.classType, e.groupName && `Grupa: ${e.groupName}`, e.building && `Budynek: ${e.building}`].filter(Boolean).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Europe/Warsaw:${icsTime(e.date, e.startTime)}`,
      `DTEND;TZID=Europe/Warsaw:${icsTime(e.date, e.endTime)}`,
      `SUMMARY:${esc(e.classType ? `${title} (${e.classType})` : title)}`,
      `LOCATION:${esc(e.room || '')}`,
      `DESCRIPTION:${esc(desc)}`,
    );
    if (e.groupName) lines.push(`X-PJATK-GROUP:${esc(e.groupName)}`);
    if (e.backgroundRed != null) lines.push(`X-PJATK-COLOR:#${hex(e.backgroundRed)}${hex(e.backgroundGreen)}${hex(e.backgroundBlue)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const addDays = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n));
const mondayOf = d => addDays(d, -((d.getUTCDay() + 6) % 7));
const parseDay = s => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null);
