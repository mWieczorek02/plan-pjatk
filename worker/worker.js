const BASE = 'https://planzajec.pjwstk.edu.pl';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const P = 'ctl00$ContentPlaceHolder1$';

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
    if (!login || !password || login.length > 100 || password.length > 200) return reply('Podaj login i hasło', 400);

    const today = new Date();
    const from = parseDay(body.from) || addDays(today, -30);
    const to = parseDay(body.to) || addDays(today, 180);

    try {
      return reply(await fetchSchedule(login, password, from, to), 200, 'text/calendar; charset=utf-8');
    } catch (err) {
      if (err instanceof LoginError) return reply('Nieprawidłowy login lub hasło', 401);
      return reply(`Nie udało się pobrać planu: ${err.message}`, 502);
    }
  },
};

async function fetchSchedule(login, password, from, to) {
  const jar = new Map();
  const req = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('User-Agent', UA);
    if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await fetch(path.startsWith('http') ? path : BASE + path, { ...init, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
    return res;
  };
  const form = body => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });

  const loginPage = await (await req('/Logowanie.aspx')).text();
  const loginRes = await req('/Logowanie.aspx', form({
    ...aspTokens(loginPage),
    [`${P}Login1$UserName`]: login,
    [`${P}Login1$Password`]: password,
    [`${P}Login1$LoginButton`]: 'Zaloguj',
  }));
  if (loginRes.status !== 302) throw new LoginError();
  await loginRes.arrayBuffer();

  const planRes = await req('/TwojPlan.aspx');
  const planPage = await planRes.text();
  if (/Logowanie\.aspx/i.test(planRes.headers.get('location') || '')) throw new LoginError();

  const pick = 'DedykowanyPlanStudenta$';
  const idp = 'ctl00_ContentPlaceHolder1_DedykowanyPlanStudenta_';
  let res = await req('/TwojPlan.aspx', form({
    ...aspTokens(planPage),
    [`${P}${pick}DateRangeFromRadDatePicker$dateInput`]: plDate(from),
    [`${idp}DateRangeFromRadDatePicker_dateInput_ClientState`]: clientState(from),
    [`${P}${pick}DateRangeToRadDatePicker$dateInput`]: plDate(to),
    [`${idp}DateRangeToRadDatePicker_dateInput_ClientState`]: clientState(to),
    [`${P}${pick}CalendarICalExportButton`]: 'Eksportuj do iCalendar',
  }));
  for (let i = 0; i < 3 && res.status >= 300 && res.status < 400; i++) {
    const loc = res.headers.get('location');
    await res.arrayBuffer();
    res = await req(new URL(loc, BASE + '/').toString());
  }
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error(`nie otrzymano pliku iCalendar (HTTP ${res.status})`);
  return text;
}

function aspTokens(html) {
  const get = name => {
    const m = new RegExp(`id="${name}"[^>]*value="([^"]*)"`).exec(html) || new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(html);
    return m ? decodeEntities(m[1]) : undefined;
  };
  const t = { __VIEWSTATE: get('__VIEWSTATE'), __EVENTVALIDATION: get('__EVENTVALIDATION'), __VIEWSTATEGENERATOR: get('__VIEWSTATEGENERATOR') };
  if (!t.__VIEWSTATE) throw new Error('brak __VIEWSTATE na stronie');
  return Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined));
}
const decodeEntities = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const pad = n => String(n).padStart(2, '0');
const plDate = d => `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
const clientState = d => {
  const v = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}-00-00-00`;
  return JSON.stringify({ enabled: true, emptyMessage: '', validationText: v, valueAsString: v, minDateStr: '1980-01-01-00-00-00', maxDateStr: '2099-12-31-00-00-00', lastSetTextBoxValue: plDate(d) });
};
const addDays = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n));
const parseDay = s => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null);
