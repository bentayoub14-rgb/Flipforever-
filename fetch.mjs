#!/usr/bin/env node
// FlipForever — collecte du marché de WoW Forever via l'API officielle Blizzard.
// Lancé par GitHub Actions toutes les 30 min : lit l'état précédent (dossier state/),
// récupère les annonces de chaque hôtel des ventes, déduit les ventes, met à jour
// l'historique, puis écrit les fichiers JSON lus par le site (site/data/).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const env = process.env;
const REGION = (env.REGION || 'eu').toLowerCase();
const LOCALE = env.LOCALE || (REGION === 'eu' ? 'fr_FR' : 'en_US');
const ROOT = env.ROOT || process.cwd();
const STATE = path.join(ROOT, env.STATE_DIR || 'state');
const OUT = path.join(ROOT, env.OUT_DIR || 'site/data');
const ONLY = (env.HOUSES || '').split(',').map(s => parseInt(s, 10)).filter(Boolean);
const META_PER_RUN = +(env.META_PER_RUN || 1500);
const API = `https://${REGION}.api.blizzard.com`;
const DAY = 86400, KEEP_DAYS = 21, MAX_SALES = 30, LISTINGS_OUT = 8, CHUNKS = 16;
const QUAL = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 };
const ICON_BASE = /^https:\/\/render\.worldofwarcraft\.com\/[a-z]+\/icons\/56\/(.+)\.jpg$/;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log('[flipforever]', ...a);

// ---- Accès à l'API -------------------------------------------------------------------
let TOKEN = null;
async function login() {
  const id = (env.BLIZZARD_CLIENT_ID || '').trim(), secret = (env.BLIZZARD_CLIENT_SECRET || '').trim();
  if (!id || !secret) throw new Error("BLIZZARD_CLIENT_ID et BLIZZARD_CLIENT_SECRET manquent : ajoutez-les dans Settings > Secrets and variables > Actions.");
  const r = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error(`Battle.net refuse la connexion (${r.status}) : vérifiez l'ID client et le secret.`);
  TOKEN = (await r.json()).access_token;
}

async function api(p, ns, { headers = {}, allow404 = false } = {}) {
  const url = `${API}${p}${p.includes('?') ? '&' : '?'}namespace=${ns}&locale=${LOCALE}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    let r;
    try { r = await fetch(url, { headers: { Authorization: 'Bearer ' + TOKEN, ...headers } }); }
    catch (e) { await sleep(1500 * (attempt + 1)); continue; }
    if (r.status === 304) return { notModified: true };
    if (r.status === 404 && allow404) return null;
    if (r.status === 429 || r.status >= 500) { await sleep(1500 * (attempt + 1)); continue; }
    if (!r.ok) throw new Error(`Erreur ${r.status} sur ${p} (${ns})`);
    return { data: await r.json(), lastModified: r.headers.get('last-modified') };
  }
  throw new Error(`Trop d'échecs sur ${p}`);
}

// Trouve la première liste d'objets {id, name} dans une réponse (le format exact n'est pas documenté)
function findList(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 3) return [];
  for (const v of Object.values(obj)) {
    if (Array.isArray(v) && v.length && typeof v[0] === 'object' && (v[0].id != null || v[0].key)) {
      return v.map(x => ({ id: x.id ?? +(String(x.key?.href || '').match(/\/(\d+)\?/) || [])[1], name: typeof x.name === 'string' ? x.name : (x.name?.fr_FR || x.name?.en_US || '') })).filter(x => x.id);
    }
  }
  for (const v of Object.values(obj)) { const f = findList(v, depth + 1); if (f.length) return f; }
  return [];
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// ---- Fichiers ----------------------------------------------------------------------------
function readJSON(f, gz = false) {
  try { const b = fs.readFileSync(f); return JSON.parse(gz ? zlib.gunzipSync(b).toString() : b.toString()); } catch { return null; }
}
function writeJSON(f, data, gz = false) {
  const s = JSON.stringify(data);
  fs.writeFileSync(f, gz ? zlib.gzipSync(s) : s);
}

// ---- Calculs (mêmes règles que l'addon FlipForever) --------------------------------------
const dayOf = t => Math.floor(t / DAY);

// prix du marché = médiane pondérée des 35 % d'unités les moins chères
function analyze(list) { // list: [[prix, qté, ...]] trié par prix
  if (!list.length) return { lo: null, mkt: null, qty: 0 };
  let total = 0; for (const l of list) total += l[1];
  const target = Math.max(1, total * 0.35);
  let acc = 0; const sub = [];
  for (const [p, q] of list) { const take = Math.min(q, target - acc); sub.push([p, take]); acc += take; if (acc >= target) break; }
  let run = 0, med = sub[0][0];
  for (const [p, q] of sub) { run += q; if (run >= acc / 2) { med = p; break; } }
  return { lo: list[0][0], mkt: med, qty: total };
}

function usual(it, today) { // médiane pondérée des 14 derniers jours
  const pts = []; let sw = 0;
  for (const [d, r] of Object.entries(it.d)) {
    const age = today - d;
    if (age >= 0 && age < 14 && r[1] > 0) { const w = 14 - age; pts.push([r[0], w]); sw += w; }
  }
  if (!pts.length) return { v: null, n: 0 };
  pts.sort((a, b) => a[0] - b[0]);
  let run = 0;
  for (const [p, w] of pts) { run += w; if (run >= sw / 2) return { v: Math.round(p), n: pts.length }; }
  return { v: Math.round(pts.at(-1)[0]), n: pts.length };
}

function saleRate(it, today) { // ventes/jour sur les 7 derniers jours complets observés
  let s = 0, n = 0;
  for (const [d, r] of Object.entries(it.d)) { const age = today - d; if (age >= 1 && age <= 7 && r[1] > 0) { s += r[4]; n++; } }
  if (!n) return it.d[today]?.[4] || 0;
  return Math.round(s / n * 10) / 10;
}

function avgLow(it, today) {
  let s = 0, n = 0;
  for (const [d, r] of Object.entries(it.d)) if (today - d < 7 && r[2]) { s += r[2]; n++; }
  return n ? Math.round(s / n) : null;
}

// it.d[jour] = [prix marché moyen, nb relevés, prix le plus bas, qté en vente, qté vendue, or vendu]
function dayRec(it, d) { return (it.d[d] ||= [0, 0, 0, 0, 0, 0]); }

function recordSale(it, t, p, q) {
  const r = dayRec(it, dayOf(t));
  r[4] += q; r[5] += p * q;
  it.s.unshift([t, p, q]);
  if (it.s.length > MAX_SALES) it.s.length = MAX_SALES;
}

// Durée restante minimale garantie par time_left (on ne compte une annonce disparue comme
// vendue que si elle ne pouvait pas expirer entre les deux relevés).
const TL_MIN = { SHORT: 0, MEDIUM: 1800, LONG: 7200, VERY_LONG: 43200 };

function ingest(st, auctions, commodities, t) {
  const cur = new Map();
  const add = (id, p, q, tl, com) => {
    let c = cur.get(id);
    if (!c) { c = { com, m: new Map() }; cur.set(id, c); }
    const e = c.m.get(p) || [0, 0, 0];
    const left = TL_MIN[tl] ?? 0;
    e[0] += q; if (left >= 7200) e[1] += q; if (left >= 43200) e[2] += q;
    c.m.set(p, e);
  };
  let n = 0;
  for (const a of auctions) {
    const id = a.item?.id, q = a.quantity || 1, buy = a.buyout ?? a.unit_price;
    if (!id || !buy) continue;
    add(id, a.unit_price ? a.unit_price : Math.floor(buy / q), q, a.time_left, false); n++;
  }
  for (const a of commodities) {
    const id = a.item?.id;
    if (!id || !a.unit_price || !a.quantity) continue;
    add(id, a.unit_price, a.quantity, a.time_left, true); n++;
  }

  const today = dayOf(t);
  const gap = t - (st.t || 0);
  let sales = 0;
  if (st.t && gap > 0 && gap <= 12 * 3600) {
    for (const [idS, prev] of Object.entries(st.snap)) {
      const id = +idS, c = cur.get(id);
      const it = (st.items[id] ||= { d: {}, s: [] });
      const ref = usual(it, today).v;
      // prix le plus bas d'une annonce déjà présente au relevé précédent et toujours en vente :
      // un acheteur de marchandise l'aurait prise avant toute annonce plus chère
      let keptMin = Infinity;
      if (c) for (const [p, q] of prev.l) { if ((c.m.get(p)?.[0] || 0) > 0) { keptMin = p; break; } }
      for (const [p, q, lg, vl] of prev.l) {
        const gone = q - (c?.m.get(p)?.[0] || 0);
        if (gone <= 0) continue;
        // seules les unités qui ne pouvaient pas expirer comptent : sur Forever beaucoup
        // d'annonces partagent le même prix, on retire donc d'abord celles qui ont pu expirer
        const expirable = q - (gap <= 7200 ? lg : vl);
        let sold = Math.max(0, gone - expirable);
        if (prev.c && p > keptMin) sold = 0;  // marchandise : une annonce moins chère est restée
        if (ref && p > ref * 3) sold = 0;     // 3x trop chère : plutôt annulée qu'achetée
        if (sold > 0) { recordSale(it, t, p, sold); sales += sold; }
      }
    }
  }

  const snap = {};
  for (const [id, c] of cur) {
    const l = [...c.m.entries()].map(([p, e]) => [p, ...e]).sort((a, b) => a[0] - b[0]);
    snap[id] = { c: c.com ? 1 : 0, l };
    const it = (st.items[id] ||= { d: {}, s: [] });
    const a = analyze(l);
    it.min = a.lo; it.mkt = a.mkt; it.qty = a.qty; it.t = t; it.c = c.com ? 1 : 0;
    const r = dayRec(it, today);
    r[0] = (r[0] * r[1] + a.mkt) / (r[1] + 1); r[1]++;
    r[2] = r[2] ? Math.min(r[2], a.lo) : a.lo; r[3] = a.qty;
  }
  for (const [id, it] of Object.entries(st.items)) {
    if (!cur.has(+id)) { it.min = null; it.qty = 0; }
    for (const d of Object.keys(it.d)) if (today - d >= KEEP_DAYS) delete it.d[d];
    if (!cur.has(+id) && !Object.keys(it.d).length) delete st.items[id];
  }
  st.snap = snap; st.t = t;
  return { auctions: n, sales };
}

// ---- Noms, qualité, prix marchand et icône des objets ------------------------------------------
async function fetchMeta(id, known) {
  for (const ns of [`static-forever-${REGION}`, `static-classic1x-${REGION}`, `static-${REGION}`]) {
    let r = null;
    try { r = await api(`/data/wow/item/${id}`, ns, { allow404: true }); } catch { r = null; }
    if (!r?.data?.name) continue;
    const d = r.data;
    let icon = known?.[3] || '';
    if (!icon) {
      try {
        const m = await api(`/data/wow/media/item/${id}`, ns, { allow404: true });
        const a = m?.data?.assets?.find(x => x.key === 'icon');
        if (a) { const k = a.value.match(ICON_BASE); icon = k ? k[1] : a.value; }
      } catch { /* icône facultative */ }
    }
    // [nom, qualité, prix marchand, icône, id catégorie, id sous-catégorie, nom catégorie, nom sous-catégorie]
    return [d.name, QUAL[d.quality?.type] ?? 1, d.sell_price ?? 0, icon,
      d.item_class?.id ?? null, d.item_subclass?.id ?? null, d.item_class?.name || '', d.item_subclass?.name || ''];
  }
  return null;
}

// ---- Programme principal -------------------------------------------------------------------------
export async function main() {
  const t0 = Date.now();
  fs.mkdirSync(STATE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  const dyn = `dynamic-forever-${REGION}`;

  // Si l'API Blizzard ne répond pas, on republie les derniers prix connus au lieu d'échouer.
  let rs = null, houses = null, offline = false;
  try {
    await login();
    const rsList = findList((await api('/data/wow/ruleset/index', dyn)).data);
    rs = rsList[0]?.id;
    if (!rs) throw new Error("aucun ensemble de règles trouvé dans l'API Forever");
    houses = findList((await api(`/data/wow/ruleset/${rs}/auctions/`, dyn)).data).sort((a, b) => a.id - b.id);
    if (!houses.length) throw new Error("aucun hôtel des ventes dans la réponse");
    writeJSON(path.join(STATE, 'houses.json'), { rs, houses });
  } catch (e) {
    const saved = readJSON(path.join(STATE, 'houses.json'));
    if (!saved) throw e;
    log(`API Blizzard indisponible (${e.message}) : on republie les derniers prix connus.`);
    ({ rs, houses } = saved);
    offline = true;
  }
  if (ONLY.length) houses = houses.filter(h => ONLY.includes(h.id));
  log(`${houses.length} hôtels des ventes (ensemble de règles ${rs})`);

  // nom lisible : Alliance / Horde / Flots-Noirs + numéro de groupe
  const seen = {};
  for (const h of houses) {
    const kind = /alliance/i.test(h.name) ? 'Alliance' : /horde/i.test(h.name) ? 'Horde' : 'Flots-Noirs (neutre)';
    seen[kind] = (seen[kind] || 0) + 1;
    h.label = `${kind} · groupe ${seen[kind]}`;
    h.cut = kind.startsWith('Flots') ? 0.15 : 0.05;
  }

  const meta = readJSON(path.join(STATE, 'meta.json')) || {};
  const states = {};
  const index = { v: 2, region: REGION, t: Math.floor(Date.now() / 1000), houses: [] };

  for (const h of houses) {
    const file = path.join(STATE, `h${h.id}.json.gz`);
    const st = readJSON(file, true) || { t: 0, lm: null, snap: {}, items: {} };
    states[h.id] = st;
    let info = { auctions: st.n || 0, sales: 0 };
    if (!offline) try {
      const res = await api(`/data/wow/ruleset/${rs}/auctions/${h.id}`, dyn, { headers: st.lm ? { 'If-Modified-Since': st.lm } : {} });
      if (res.notModified) {
        log(`${h.label} : pas de nouvelles données`);
      } else {
        let com = [];
        if (Array.isArray(res.data.commodities)) com = res.data.commodities;
        else {
          const c = await api(`/data/wow/ruleset/${rs}/auctions/${h.id}/commodities`, dyn, { allow404: true });
          com = c?.data?.auctions || [];
        }
        const t = Math.floor((Date.parse(res.lastModified || '') || Date.now()) / 1000);
        if (t > st.t) {
          info = ingest(st, res.data.auctions || [], com, t);
          st.lm = res.lastModified; st.n = info.auctions;
          writeJSON(file, st, true);
        }
        log(`${h.label} : ${info.auctions} annonces, ${info.sales} ventes détectées`);
      }
    } catch (e) {
      log(`${h.label} : ${e.message}`);
    }
    index.houses.push({ id: h.id, name: h.name, label: h.label, cut: h.cut, t: st.t, auctions: st.n || 0, items: Object.keys(st.snap).length });
  }

  // objets inconnus : on récupère nom, qualité, prix marchand et icône (les plus échangés d'abord)
  const want = new Map();
  for (const st of Object.values(states)) for (const [id, it] of Object.entries(st.items)) {
    const m = meta[id];
    if ((Array.isArray(m) && m.length >= 8) || (m && m.miss >= 3)) continue;
    // fiches inconnues d'abord, puis les anciennes fiches sans catégorie
    const bonus = Array.isArray(m) ? 1 : 1e12;
    want.set(id, (want.get(id) || bonus) + (it.mkt || 0) * (it.qty || 1));
  }
  const todo = offline ? [] : [...want.entries()].sort((a, b) => b[1] - a[1]).slice(0, META_PER_RUN).map(e => e[0]);
  let found = 0;
  await pool(todo, 12, async id => {
    const old = meta[id];
    const m = await fetchMeta(id, Array.isArray(old) ? old : null).catch(() => null);
    if (m) { meta[id] = m; found++; }
    else if (Array.isArray(old)) meta[id] = [...old.slice(0, 4), null, null, '', ''];
    else meta[id] = { miss: (old?.miss || 0) + 1 };
  });
  if (todo.length) log(`fiches objets : ${found} trouvées sur ${todo.length} demandées`);
  writeJSON(path.join(STATE, 'meta.json'), meta);

  // fichiers du site
  for (const h of houses) {
    const st = states[h.id];
    const today = dayOf(st.t || index.t);
    const rows = [], chunks = Array.from({ length: CHUNKS }, () => ({}));
    for (const [idS, it] of Object.entries(st.items)) {
      const id = +idS;
      const recent = it.s.length && st.t - it.s[0][0] < 3 * DAY;
      if (!it.qty && !recent) continue;
      const m = Array.isArray(meta[id]) ? meta[id] : null;
      const u = usual(it, today);
      let sold24 = 0; for (const s of it.s) { if (st.t - s[0] < DAY) sold24 += s[2]; else break; }
      const lst = (st.snap[id]?.l || []).slice(0, LISTINGS_OUT).map(l => [l[0], l[1]]);
      rows.push([id, m ? m[0] : null, m ? m[1] : 1, m ? m[2] : 0, it.min, it.mkt, u.v ?? it.mkt, it.qty || 0,
        saleRate(it, today), it.t, lst, m ? m[3] : '', sold24, avgLow(it, today), u.n, it.c || 0,
        it.d[today - 1]?.[1] ? Math.round(it.d[today - 1][0]) : null, m ? m[4] ?? null : null, m ? m[5] ?? null : null]);
      const days = Object.entries(it.d).filter(([d]) => today - d < 14).sort((a, b) => a[0] - b[0])
        .map(([d, r]) => [+d, r[1] ? Math.round(r[0]) : null, r[2] || null, r[3], r[4], r[5]]);
      chunks[id % CHUNKS][id] = [days, it.s.slice(0, 20)];
    }
    writeJSON(path.join(OUT, `h${h.id}.json`), { id: h.id, label: h.label, cut: h.cut, t: st.t, items: rows });
    chunks.forEach((c, k) => writeJSON(path.join(OUT, `h${h.id}-${k}.json`), c));
  }
  // catégories d'objets (pour les filtres du site)
  const cats = {};
  for (const m of Object.values(meta)) {
    if (!Array.isArray(m) || m[4] == null) continue;
    const c = (cats[m[4]] ||= { n: m[6], s: {} });
    if (m[5] != null) c.s[m[5]] = m[7];
  }
  index.cats = cats;
  writeJSON(path.join(OUT, 'index.json'), index);
  log(`terminé en ${Math.round((Date.now() - t0) / 1000)} s`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error('[flipforever] ÉCHEC :', e.message); process.exit(1); });
}
