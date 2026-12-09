// Simule l'API Blizzard de Forever (4 jours, un relevé par heure) pour tester scripts/fetch.mjs hors ligne.
import fs from 'node:fs';
process.env.BLIZZARD_CLIENT_ID = 'x'; process.env.BLIZZARD_CLIENT_SECRET = 'y';
process.env.ROOT = new URL('..', import.meta.url).pathname;
process.env.STATE_DIR = 'test/state'; process.env.OUT_DIR = 'site/data';
fs.rmSync(process.env.ROOT + 'test/state', { recursive: true, force: true });
fs.rmSync(process.env.ROOT + 'site/data', { recursive: true, force: true });

let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const ITEMS = [[2592,'Étoffe de laine','COMMON',33,1600,60,'inv_fabric_wool_01'],[4306,'Étoffe de soie','COMMON',150,4200,45,'inv_fabric_silk_01'],[4338,'Tisse-mage','COMMON',250,9800,40,'inv_fabric_mageweave_01'],[14047,'Étoffe runique','COMMON',400,16500,70,'inv_fabric_purple_01'],[2770,'Minerai de cuivre','COMMON',5,950,55,'inv_ore_copper_01'],[3858,'Minerai de mithril','COMMON',250,9000,35,'inv_ore_mithril_02'],[4304,'Cuir épais','COMMON',150,6800,42,'inv_misc_leatherscrap_08'],[10940,'Poussière étrange','COMMON',0,3900,50,'inv_enchant_duststrange'],[12363,'Cristal arcanique','UNCOMMON',0,420000,3,'inv_misc_gem_crystal_01'],[13468,'Lotus noir','UNCOMMON',0,950000,2,'inv_misc_herb_blacklotus'],[9999,'Lame noire du pillard','UNCOMMON',6500,45000,0.6,'inv_sword_05']];
const HOUSES = [[110,'Alliance Auction House'],[111,'Horde Auction House'],[112,'Blackwater Auction House']];
const TL = ['SHORT','MEDIUM','LONG','VERY_LONG'];
const book = {}; // house -> id -> [{id, p, q, tl}]
let aid = 1, clock = Math.floor(Date.now() / 1000) - 4 * 86400; const start = clock; const simSold = {}; let simExpired = 0;
for (const [h] of HOUSES) { book[h] = {}; for (const [id,,,, p] of ITEMS) book[h][id] = []; }
function tick() {
  for (const [h] of HOUSES) for (const [id,,,, p, rate] of ITEMS) {
    const L = book[h][id];
    // achats : les moins chers partent
    let buy = Math.round(rate / 24 * (0.5 + rnd())); if (clock > start + 3 * 86400 && clock <= start + 4 * 86400) simSold[h + ':' + id] = (simSold[h + ':' + id] || 0);
    L.sort((a, b) => a.p - b.p);
    while (buy > 0 && L.length) { const take = Math.min(buy, L[0].q); L[0].q -= take; buy -= take; simSold[h + ':' + id] = (simSold[h + ':' + id] || 0) + take; if (!L[0].q) L.shift(); }
    // nouvelles annonces (parfois bradées)
    const newQ = Math.max(1, Math.round(rate / 24 / 3 + rnd()));
    for (let k = 0; k < 3; k++) { const cheap = rnd() < 0.08; L.push({ id: aid++, p: Math.round(p * (cheap ? 0.55 : 0.9 + rnd() * 0.4) * (h === 112 ? 1.1 : 1)), q: id === 9999 ? 1 : newQ, exp: clock + [8, 24][Math.round(rnd())] * 3600 }); }
    for (let k = L.length - 1; k >= 0; k--) if (L[k].exp <= clock + 3600) { simExpired += L[k].q; L.splice(k, 1); }
    for (const a of L) { const left = a.exp - clock - 3600; a.tl = left < 1800 ? 'SHORT' : left < 7200 ? 'MEDIUM' : left < 43200 ? 'LONG' : 'VERY_LONG'; }
  }
  clock += 3600;
}
const json = (o, lm) => new Response(JSON.stringify(o), { status: 200, headers: lm ? { 'last-modified': new Date(lm * 1000).toUTCString() } : {} });
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (u.hostname === 'oauth.battle.net') return json({ access_token: 'tok' });
  const p = u.pathname, ns = u.searchParams.get('namespace');
  if (p === '/data/wow/ruleset/index') return json({ rulesets: [{ key: { href: 'x' }, id: 2, name: 'Normal' }] });
  if (p === '/data/wow/ruleset/2/auctions/') return json({ auctions: HOUSES.map(([id, name]) => ({ key: { href: 'x' }, id, name })) });
  let m = p.match(/^\/data\/wow\/ruleset\/2\/auctions\/(\d+)(\/commodities)?$/);
  if (m) {
    const h = +m[1], com = !!m[2], out = [];
    for (const [id] of ITEMS) for (const a of book[h][id]) {
      if ((id === 9999) === com) continue;
      out.push(com ? { id: a.id, item: { id }, quantity: a.q, unit_price: a.p, time_left: a.tl } : { id: a.id, item: { id }, buyout: a.p * a.q, quantity: a.q, time_left: a.tl });
    }
    return json(com ? { auctions: out } : { id: h, auctions: out, commodities: { href: 'x' } }, clock);
  }
  m = p.match(/^\/data\/wow\/(item|media\/item)\/(\d+)$/);
  if (m) {
    const it = ITEMS.find(x => x[0] === +m[2]);
    if (!it || (it[0] === 9999 && ns.startsWith('static-forever'))) return new Response('', { status: 404 });
    if (m[1] === 'item') return json({ id: it[0], name: it[1], quality: { type: it[2] }, sell_price: it[3] });
    return json({ assets: [{ key: 'icon', value: `https://render.worldofwarcraft.com/eu/icons/56/${it[6]}.jpg` }] });
  }
  return new Response('', { status: 404 });
};
const { main } = await import('../scripts/fetch.mjs');
const log = console.log; console.log = () => {};
for (let i = 0; i < 96; i++) { tick(); await main(); }
console.log = log;
const idx = JSON.parse(fs.readFileSync('site/data/index.json'));
console.log('index', JSON.stringify(idx.houses));
const h = JSON.parse(fs.readFileSync('site/data/h110.json'));
for (const r of h.items) console.log(r[1].padEnd(22), 'usuel', r[6], 'ventes/j détectées', r[8], 'réelles/j', ((simSold['110:' + r[0]] || 0) / 4).toFixed(1), 'vendus24h', r[12], 'icône', r[11]);
console.log('quantité expirée (ne doit pas compter):', simExpired);
const c = JSON.parse(fs.readFileSync('site/data/h110-' + (4306 % 16) + '.json'));
console.log('historique soie', JSON.stringify(c[4306][0]).slice(0, 200), 'ventes', c[4306][1].length);
console.log('taille h110', fs.statSync('site/data/h110.json').size, 'état', fs.statSync('test/state/h110.json.gz').size);
