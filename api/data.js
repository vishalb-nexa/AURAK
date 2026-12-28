// AURAK dashboard data API (Vercel serverless function).
// GET /api/data?id=<dataset>  ->  { updated, cols: [...], rows: [[...], ...] }
// Pulls live data from the Windsor.ai REST API with the WINDSOR_API_KEY environment variable,
// so the key never reaches the browser. Responses are cached at Vercel's edge for 1 hour (CRM leads: 5 minutes).

const META_ACCOUNT = '223669678828377';      // Meta Ads: AURAK OFFICIAL
const GOOGLE_ACCOUNT = '910-087-3362';        // Google Ads: AURAK New Account
const START = '2025-10-01';                   // first date shown in the dashboard
const GA4_FORM = 'American University of Ras Al Khaimah - GA4 (web) website form submit';
const GADS_FORM = 'Gads - Submit lead form';
const SWITCH_DATE = '2026-10-26';             // the account switched form tracking from GA4 to the Google Ads tag on this day
const TZ_OFFSET_HOURS = 4;                    // dates are counted in UAE time (UTC+4)
// Meritto CRM leads (n-google / n-meta), one row per group of identical leads: registration date, source, current stage
// and the GTM/UTM tracking fields Meritto stores. Written daily to Google Sheet "AURAK – Meritto CRM Leads (n-google, n-meta)",
// tab "Lead tracking", and read through Windsor.ai's Google Sheets connector. No names or contact details are in the sheet.
const CRM_SHEET_ACCOUNT = process.env.CRM_SHEET_ACCOUNT || '1Jw9JCEZtPaXjPQr_eLvgNfnLS-rzUiu9yTOcYyRoGwc-489633914';

const ymd = (d) => d.toISOString().slice(0, 10);
const today = () => ymd(new Date(Date.now() + TZ_OFFSET_HOURS * 3600e3));
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function windsor(connector, fields, { from = START, to, filter, account, fresh } = {}) {
  const u = new URL('https://connectors.windsor.ai/' + connector);
  u.searchParams.set('api_key', process.env.WINDSOR_API_KEY);
  u.searchParams.set('fields', fields.join(','));
  u.searchParams.set('date_from', from);
  u.searchParams.set('date_to', to || today());
  u.searchParams.set('select_accounts', account || (connector === 'facebook' ? META_ACCOUNT : GOOGLE_ACCOUNT));
  if (filter) u.searchParams.set('filter', JSON.stringify(filter));
  if (fresh) { u.searchParams.set('refresh_since', '3d'); u.searchParams.set('refresh_interval', '15min'); }
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(u);
    const text = await r.text();
    if (r.status === 429 || r.status >= 500) { await sleep(1500 * (attempt + 1)); continue; }
    let j;
    try { j = JSON.parse(text); } catch { throw new Error(`Windsor.ai ${r.status}: ${text.slice(0, 200)}`); }
    if (!r.ok || j.error) throw new Error(`Windsor.ai ${r.status}: ${JSON.stringify(j.error || j).slice(0, 300)}`);
    return Array.isArray(j) ? j : (j.data || []);
  }
  throw new Error('Windsor.ai is busy (rate limited); try again shortly');
}

// Meta rows: keep fields, metrics as numbers, drop all-zero rows
const metaRows = (rows, keys, mets) => rows.map((r) => {
  const o = {}; keys.forEach((k) => { o[k] = r[k] ?? null; });
  mets.forEach((m) => { o[m] = m === 'spend' ? Math.round(num(r[m]) * 100) / 100 : num(r[m]); });
  return o;
}).filter((o) => mets.some((m) => o[m]));
const META_METS = ['spend', 'impressions', 'clicks', 'actions_lead'];

// Google conversions = website form submissions: GA4 action up to 25 Oct 2026, Google Ads tag from 26 Oct 2026
const FORM_FILTER = [['conversion_action_name', 'eq', GA4_FORM], 'or', ['conversion_action_name', 'eq', GADS_FORM]];
const keepConv = (r) => (r.conversion_action_name === GA4_FORM && r.date < SWITCH_DATE) || (r.conversion_action_name === GADS_FORM && r.date >= SWITCH_DATE);

async function googleJoin(dims, extra = [], keyFn) {
  const kf = keyFn || ((r) => JSON.stringify(['date', ...dims].map((d) => r[d] ?? null)));
  const [deliv, conv] = await Promise.all([
    windsor('google_ads', ['date', ...dims, ...extra, 'spend', 'impressions', 'clicks']),
    windsor('google_ads', ['date', ...dims, 'conversion_action_name', 'conversions'], { filter: FORM_FILTER }),
  ]);
  const out = new Map();
  const base = (r) => { const o = {}; ['date', ...dims, ...extra].forEach((d) => { o[d] = r[d] ?? null; }); return Object.assign(o, { spend: 0, impressions: 0, clicks: 0, conversions: 0 }); };
  for (const r of deliv) {
    const k = kf(r); const o = out.get(k) || base(r);
    o.spend += num(r.spend); o.impressions += num(r.impressions); o.clicks += num(r.clicks); out.set(k, o);
  }
  for (const r of conv) {
    if (!keepConv(r)) continue;
    const k = kf(r); const o = out.get(k) || base(r);
    o.conversions += num(r.conversions); out.set(k, o);
  }
  return [...out.values()].map((o) => ({ ...o, spend: Math.round(o.spend * 100) / 100, conversions: Math.round(o.conversions * 1000) / 1000 }))
    .filter((o) => o.spend || o.impressions || o.conversions);
}
const recentOrActive = (rows) => { const cut = addDays(today(), -90); return rows.filter((r) => r.clicks > 0 || r.conversions > 0 || r.date >= cut); };

const META_UAE = { 'Abu Dhabi': 'Abu Dhabi', Dubai: 'Dubai', 'Emirate of Sharjah': 'Sharjah', 'Emirate of Ajman': 'Ajman', Fujairah: 'Fujairah', 'Ras al-Khaimah': 'Ras Al Khaimah', 'Umm al-Quwain': 'Umm Al Quwain' };
const GOOGLE_UAE_FIX = { 'Emirate of Umm Al Quwain': 'Umm Al Quwain' };

// Sheet columns arrive as Windsor field ids: "Registration date" -> registration_date, and so on
const CRM_COLS = {
  registration_date: 'date', lead_source: 'source', utm_medium: 'medium', utm_campaign: 'utm_campaign', stage: 'stage',
  platform: 'platform', campaign: 'campaign', ad_set_or_ad_group: 'ad_group', ad_name_or_ad_id: 'ad', keyword: 'keyword',
  match_type: 'match_type', network: 'network', placement: 'placement', device: 'device', pulled_at: 'pulled_at', leads: 'leads',
};
async function readCrmSheet(attempt = 0) {
  // The sheet is cleared and rewritten on every pull, and Windsor.ai saves the result of each exact request, so a copy taken
  // mid-write keeps coming back. Windsor.ai returns every row of this sheet whatever the dates are, so a start date that
  // changes each minute, and on each retry, makes every request a new one and always reads the current sheet.
  const fields = Object.keys(CRM_COLS);
  const from = addDays(START, -((Math.floor(Date.now() / 60e3) * 3 + attempt) % 6000));
  let rows;
  try {
    rows = await windsor('googlesheets', fields, { from, account: CRM_SHEET_ACCOUNT, fresh: true });
  } catch (e) {
    console.warn('CRM read with refresh settings failed, retrying without them:', String((e && e.message) || e));
    rows = await windsor('googlesheets', fields, { from, account: CRM_SHEET_ACCOUNT });
  }
  return rows;
}

// A pull clears the sheet and writes it back in blocks, oldest leads first, so a read during a pull is cut short.
// Returns the reason when a read looks cut short, otherwise null.
function crmIncomplete(rows, now = Date.now()) {
  const pulled = rows.map((r) => String(r.pulled_at || '').trim()).filter(Boolean).sort().pop();
  if (!pulled) return 'no "Pulled at" time in the sheet';
  const m = pulled.match(/^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2})/);
  if (!m) return null;
  const ageMin = (now - (Date.parse(`${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:00Z`) - TZ_OFFSET_HOURS * 3600e3)) / 60e3;
  const last = rows.map((r) => String(r.registration_date || '').slice(0, 10)).sort().pop();
  // Only just after a pull: later on, a gap is real (for example when campaigns are paused)
  if (ageMin < 90 && last < addDays(m[1], -2)) return `pulled ${m[1]} but the latest lead is ${last}`;
  return null;
}

async function crmLeads() {
  let rows, why;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(6000);
    rows = await readCrmSheet(attempt);
    why = crmIncomplete(rows);
    if (!why) break;
    console.warn('CRM sheet read is incomplete:', why);
  }
  if (why) throw new Error('The CRM sheet is being updated. Please reload in a few minutes.');
  const out = new Map();
  for (const r of rows) {
    const o = {};
    for (const [f, k] of Object.entries(CRM_COLS)) o[k] = r[f] == null ? '' : String(r[f]).trim();
    o.date = o.date.slice(0, 10); o.source = o.source.toLowerCase(); o.stage = o.stage || '(blank)';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date) || !o.source) continue;
    const n = num(r.leads);
    const { leads, pulled_at, ...dims } = o;
    const k = JSON.stringify(dims);
    const cur = out.get(k) || { ...dims, pulled_at: '', leads: 0 };
    cur.leads += n; if (pulled_at > cur.pulled_at) cur.pulled_at = pulled_at; out.set(k, cur);
  }
  return [...out.values()].filter((o) => o.leads > 0);
}

const BUILDERS = {
  crm_leads: crmLeads,
  m_daily: async () => metaRows(await windsor('facebook', ['date', 'campaign', 'spend', 'impressions', 'clicks', 'link_clicks', 'actions_lead']), ['date', 'campaign'], ['spend', 'impressions', 'clicks', 'link_clicks', 'actions_lead']),
  m_ads_daily: async () => metaRows(await windsor('facebook', ['date', 'campaign', 'adset_name', 'ad_name', 'ad_id', 'spend', 'impressions', 'clicks', 'link_clicks', 'actions_lead']), ['date', 'campaign', 'adset_name', 'ad_name', 'ad_id'], ['spend', 'impressions', 'clicks', 'link_clicks', 'actions_lead']),
  m_platform_daily: async () => metaRows(await windsor('facebook', ['date', 'campaign', 'publisher_platform', ...META_METS]), ['date', 'campaign', 'publisher_platform'], META_METS),
  m_device_daily: async () => metaRows(await windsor('facebook', ['date', 'campaign', 'impression_device', ...META_METS]), ['date', 'campaign', 'impression_device'], META_METS),
  m_gender_daily: async () => metaRows(await windsor('facebook', ['date', 'campaign', 'gender', ...META_METS]), ['date', 'campaign', 'gender'], META_METS),

  // Reach is unique people, so it is pulled per preset window rather than per day
  m_reach: async () => {
    const t = today(), y = addDays(t, -1);
    const first = t.slice(0, 8) + '01';
    const lmEnd = addDays(first, -1), lmStart = lmEnd.slice(0, 8) + '01';
    const windows = { 7: [addDays(y, -6), y], 14: [addDays(y, -13), y], 30: [addDays(y, -29), y], 90: [addDays(y, -89), y], mtd: [first <= y ? first : y, y], lm: [lmStart, lmEnd] };
    const levels = { account: ['account_name'], campaign: ['campaign'], adset: ['adset_name'], ad: ['adset_name', 'ad_name'] };
    const jobs = [];
    for (const [w, [from, to]] of Object.entries(windows)) {
      for (const [level, dims] of Object.entries(levels)) {
        jobs.push(windsor('facebook', [...dims, 'reach'], { from, to }).then((rows) => rows.map((r) => {
          const o = { window: w, start: from, end: to, level, reach: num(r.reach) };
          ['campaign', 'adset_name', 'ad_name'].forEach((k) => { if (r[k] != null) o[k] = r[k]; });
          return o;
        })));
      }
    }
    return (await Promise.all(jobs)).flat();
  },

  g_daily: async () => {
    const rows = await googleJoin(['campaign'], ['campaign_type'], (r) => JSON.stringify([r.date, r.campaign]));
    const types = {}; rows.forEach((r) => { if (r.campaign_type) types[r.campaign] = r.campaign_type; });
    rows.forEach((r) => { r.campaign_type = r.campaign_type || types[r.campaign] || null; });
    return rows;
  },
  g_adgroups_daily: async () => {
    const [ag, asg] = await Promise.all([googleJoin(['campaign', 'ad_group_name']), googleJoin(['campaign', 'asset_group_name'])]);
    return [
      ...ag.filter((r) => r.ad_group_name).map((r) => ({ ...r, kind: 'Ad group' })),
      ...asg.filter((r) => r.asset_group_name).map(({ asset_group_name, ...r }) => ({ ...r, ad_group_name: asset_group_name, kind: 'Asset group' })),
    ];
  },
  g_ads_daily: async () => {
    const [ads, asg] = await Promise.all([googleJoin(['campaign', 'ad_group_name', 'ad_id']), googleJoin(['campaign', 'asset_group_name'])]);
    return recentOrActive([
      ...ads.filter((r) => r.ad_id),
      ...asg.filter((r) => r.asset_group_name).map(({ asset_group_name, ...r }) => ({ ...r, ad_group_name: asset_group_name, ad_id: 'ag:' + asset_group_name })),
    ]);
  },
  g_ad_labels: async () => {
    const [ads, asg] = await Promise.all([
      windsor('google_ads', ['campaign', 'ad_group_name', 'ad_id', 'ad_type', 'ad_responsive_search_ad_headlines', 'spend']),
      windsor('google_ads', ['campaign', 'asset_group_name', 'spend']),
    ]);
    const out = new Map();
    for (const r of ads) {
      if (!r.ad_id) continue;
      let label = null;
      try { const h = typeof r.ad_responsive_search_ad_headlines === 'string' ? JSON.parse(r.ad_responsive_search_ad_headlines) : r.ad_responsive_search_ad_headlines; if (h && h.length) label = h.slice(0, 2).map((x) => x.text).join(' | '); } catch { /* keep fallback */ }
      out.set(String(r.ad_id), { ad_id: String(r.ad_id), ad_name: label || String(r.ad_type || 'Ad').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()), ad_type: r.ad_type || null });
    }
    for (const r of asg) if (r.asset_group_name) out.set('ag:' + r.asset_group_name, { ad_id: 'ag:' + r.asset_group_name, ad_name: 'Asset group: ' + r.asset_group_name, ad_type: 'PERFORMANCE_MAX' });
    return [...out.values()];
  },
  g_keywords_daily: async () => recentOrActive((await googleJoin(['campaign', 'ad_group_name', 'keyword_text', 'keyword_match_type'])).filter((r) => r.keyword_text)),
  g_device_daily: async () => googleJoin(['campaign', 'device']),
  g_gender_daily: async () => (await googleJoin(['campaign', 'gender_type'])).filter((r) => r.gender_type),

  // UAE emirates individually; Meta groups everything else as "Outside UAE", Google by country
  m_regions: async () => {
    const [meta, goog] = await Promise.all([
      windsor('facebook', ['date', 'region', 'spend', 'impressions', 'clicks', 'actions_onsite_conversion_lead_grouped']),
      googleJoin(['country', 'region']),
    ]);
    const agg = new Map();
    const put = (key, base, r, resKey, resVal) => {
      const o = agg.get(key) || { ...base, spend: 0, impressions: 0, clicks: 0, [resKey]: 0 };
      o.spend += num(r.spend); o.impressions += num(r.impressions); o.clicks += num(r.clicks); o[resKey] += resVal;
      agg.set(key, o);
    };
    for (const r of meta) {
      const reg = META_UAE[r.region];
      const base = { date: r.date, ch: 'M', country: reg ? 'United Arab Emirates' : 'Outside UAE', region: reg || 'All regions' };
      put(JSON.stringify(base), base, r, 'leads', num(r.actions_onsite_conversion_lead_grouped));
    }
    for (const r of goog) {
      const uae = r.country === 'United Arab Emirates';
      const base = { date: r.date, ch: 'G', country: r.country || 'Unknown', region: uae ? (GOOGLE_UAE_FIX[r.region] || r.region) : 'All regions' };
      put(JSON.stringify(base), base, r, 'conversions', r.conversions);
    }
    return [...agg.values()].map((o) => ({ ...o, spend: Math.round(o.spend * 100) / 100, ...(o.conversions != null ? { conversions: Math.round(o.conversions * 1000) / 1000 } : {}) }))
      .filter((o) => o.spend || o.impressions || o.leads || o.conversions);
  },
};

export default async function handler(req, res) {
  const id = req.query && req.query.id;
  const build = BUILDERS[id];
  if (!build) { res.status(404).json({ error: 'Unknown dataset' }); return; }
  if (!process.env.WINDSOR_API_KEY) { res.status(500).json({ error: 'WINDSOR_API_KEY is not set in the Vercel project' }); return; }
  try {
    const rows = await build();
    const cols = []; const seen = new Set();
    for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); cols.push(k); }
    // CRM leads: 5 minutes and never an expired copy, so the tab follows the sheet closely
    res.setHeader('Cache-Control', id === 'crm_leads' ? 'public, s-maxage=300' : 'public, s-maxage=3600, stale-while-revalidate=86400');
    res.status(200).json({ updated: new Date().toISOString(), cols, rows: rows.map((r) => cols.map((c) => (r[c] === undefined ? null : r[c]))) });
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: String((e && e.message) || e) });
  }
}
