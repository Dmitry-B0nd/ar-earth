// Обновление данных о спутниках: скачивает свежие орбиты и сведения о спутниках
// и записывает data/satellites.json. Обычно запускается сам на GitHub (.github/workflows/update-data.yml,
// раз в сутки и кнопкой «Run workflow»). Вручную — из папки проекта:
//
//     node tools/update-data.mjs --fresh
//
// Скрипт основного проекта (ar-earth); в лаборатории: путь к satellite.js, проверка результата перед записью
// (файл заменяется, только если спутников достаточно — иначе остаётся прежний), сводка для страницы запуска на GitHub.
//
// Источники:
//   CelesTrak (celestrak.org) — орбитальные элементы (группы «CubeSats», «Space Stations», «Weather»).
//   SatNOGS DB (db.satnogs.org) — статус спутника (работает / нет), страна, оператор, дата запуска.
// CelesTrak просит не скачивать одну и ту же группу чаще раза в 2 часа, поэтому ответы
// кэшируются в tools/cache на 2 часа. Флаг --fresh игнорирует кэш.
// Слой «малых спутников»: всё, что есть в группах CelesTrak «CubeSats» и «SatNOGS» и по базе SatNOGS
// числится работающим (status = alive). Кубсаты из группы «CubeSats» помечаются отдельно.
// Флаг --all-cubesats оставляет и спутники, которых нет в SatNOGS.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { json2satrec, propagate } from '../vendor/satellite.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'tools', 'cache');
const OUT = path.join(ROOT, 'data', 'satellites.json');
const EXTRA = path.join(ROOT, 'data', 'satellites-extra.json');
const FRESH = process.argv.includes('--fresh');
const ALL = process.argv.includes('--all-cubesats');
const MAX_AGE_DAYS = 30;            // орбиты старше этого — устаревшие (спутник, скорее всего, сгорел)
const CACHE_HOURS = 2;
// проверка результата: меньше этого — что-то сломалось у источников, прежний файл не трогаем
const MIN_SMALL = 300, MIN_CONTEXT = 9;
const UA = 'weak-ar-lab/1.0 (daily update, github.com/dmitry-b0nd/weak-ar-lab)';
// статусы SatNOGS, при которых спутник показываем: сейчас база пишет «in orbit», раньше писала «alive»
const ALIVE = new Set(['alive', 'in orbit', 'operational']);

fs.mkdirSync(CACHE, { recursive: true });

async function getJson(name, url) {
  const file = path.join(CACHE, name + '.json');
  if (!FRESH && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < CACHE_HOURS * 3600e3) {
    console.log(`  ${name}: из кэша`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  process.stdout.write(`  ${name}: скачиваю… `);
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status} — ${text.slice(0, 200)}`);
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`${name}: сервер вернул не JSON: ${text.slice(0, 200)}`); }
  fs.writeFileSync(file, text);
  console.log('ок');
  return data;
}

// SatNOGS отдаёт список целиком или постранично — поддерживаем оба варианта
async function getSatnogs() {
  const file = path.join(CACHE, 'satnogs.json');
  if (!FRESH && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < CACHE_HOURS * 3600e3) {
    console.log('  satnogs: из кэша');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  process.stdout.write('  satnogs: скачиваю… ');
  let url = 'https://db.satnogs.org/api/satellites/?format=json', all = [];
  for (let page = 0; url && page < 200; page++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!r.ok) throw new Error(`satnogs: HTTP ${r.status}`);
    const d = await r.json();
    if (Array.isArray(d)) { all = all.concat(d); url = null; }
    else { all = all.concat(d.results || []); url = d.next || null; }
  }
  fs.writeFileSync(file, JSON.stringify(all));
  console.log('ок');
  return all;
}

const CT = (q) => `https://celestrak.org/NORAD/elements/gp.php?${q}&FORMAT=json`;

// только поля, нужные для расчёта орбиты (satellite.js json2satrec)
const OMM_KEYS = ['OBJECT_NAME', 'OBJECT_ID', 'EPOCH', 'MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE',
  'ARG_OF_PERICENTER', 'MEAN_ANOMALY', 'EPHEMERIS_TYPE', 'CLASSIFICATION_TYPE', 'NORAD_CAT_ID', 'ELEMENT_SET_NO',
  'REV_AT_EPOCH', 'BSTAR', 'MEAN_MOTION_DOT', 'MEAN_MOTION_DDOT'];
const slim = (o) => Object.fromEntries(OMM_KEYS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const ageDays = (o) => (Date.now() - Date.parse(o.EPOCH + (o.EPOCH.endsWith('Z') ? '' : 'Z'))) / 86400e3;

async function main() {
  console.log('Обновление данных о спутниках');
  const extra = JSON.parse(fs.readFileSync(EXTRA, 'utf8'));

  // ---- 1. Малые спутники: группы CelesTrak «CubeSats» + «SatNOGS», фильтр по статусу в SatNOGS ----
  const cubes = await getJson('celestrak-cubesat', CT('GROUP=cubesat'));
  const snGroup = await getJson('celestrak-satnogs', CT('GROUP=satnogs'));
  const cubeIds = new Set(cubes.map((o) => Number(o.NORAD_CAT_ID)));
  let satnogs = [];
  try { satnogs = await getSatnogs(); }
  catch (e) { console.warn('\n  ! SatNOGS недоступен (' + e.message + '). Оставляю все спутники со свежими орбитами.'); }

  // у одного номера NORAD в SatNOGS может быть несколько записей — «живая» важнее
  const byNorad = new Map();
  const statusCount = {};
  for (const s of satnogs) {
    const st = String(s.status || '').toLowerCase();
    statusCount[st || '(пусто)'] = (statusCount[st || '(пусто)'] || 0) + 1;
    if (!s.norad_cat_id) continue;
    const id = Number(s.norad_cat_id), prev = byNorad.get(id);
    if (!prev || (!ALIVE.has(String(prev.status).toLowerCase()) && ALIVE.has(st))) byNorad.set(id, s);
  }
  if (satnogs.length) {
    console.log('  статусы в SatNOGS:', Object.entries(statusCount).map(([k, v]) => k + ' ' + v).join(', '));
    // диагностика: какие ещё поля есть у записи и какие значения у полей «про состояние»
    const sample = satnogs.find((x) => Number(x.norad_cat_id) === 25544) || satnogs[0];
    console.log('  поля записи SatNOGS:', Object.keys(sample).join(', '));
    for (const k of Object.keys(sample)) {
      if (k === 'status' || !/status|operat|alive|active|dead|state/i.test(k)) continue;
      const vals = {};
      for (const x of satnogs) { const v = JSON.stringify(x[k]); vals[v] = (vals[v] || 0) + 1; }
      const top = Object.entries(vals).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([v, n]) => v + ' ' + n).join(', ');
      console.log(`  поле «${k}»: ${top}`);
    }
  }

  const pool = [...cubes, ...snGroup];
  const stat = { total: 0, stale: 0, notInSatnogs: 0, notAlive: 0 };
  const sats = [];
  const seen = new Set();
  for (const o of pool) {
    const id = Number(o.NORAD_CAT_ID);
    if (seen.has(id)) continue;
    seen.add(id); stat.total++;
    if (ageDays(o) > MAX_AGE_DAYS) { stat.stale++; continue; }
    const sn = byNorad.get(id);
    if (satnogs.length) {
      if (!sn) { stat.notInSatnogs++; if (!ALL) continue; }
      else if (!ALIVE.has(String(sn.status || '').toLowerCase())) { stat.notAlive++; continue; }
    }
    sats.push({
      id, group: 'cubesat', cube: cubeIds.has(id), name: (sn && sn.name) || o.OBJECT_NAME,
      country: sn && sn.countries ? String(sn.countries) : '',
      operator: sn && sn.operator && sn.operator !== 'None' ? sn.operator : '',
      launched: sn && sn.launched ? String(sn.launched).slice(0, 10) : '',
      website: sn && sn.website ? sn.website : '',
      omm: slim(o),
    });
  }

  // ---- 2. Контекстные спутники (МКС, Тяньгун, Хаббл, метеоспутники) ----
  const sources = {};
  for (const c of extra.context) {
    // источник: группа CelesTrak, номер каталога (catnr:12345) или несколько через «|»
    let list = [];
    for (const src of c.source.split('|')) {
      if (!sources[src]) {
        sources[src] = src.startsWith('catnr:')
          ? await getJson('celestrak-' + src.replace(':', '-'), CT('CATNR=' + src.slice(6)))
          : await getJson('celestrak-' + src, CT('GROUP=' + src));
      }
      list = list.concat(sources[src]);
    }
    if (c.match) {
      const re = new RegExp(c.match, 'i');
      list = list.filter((o) => re.test(o.OBJECT_NAME.trim()));
    }
    list = list.filter((o) => ageDays(o) <= MAX_AGE_DAYS);
    if (c.pick === 'highest') {
      // «самый новый» — с наибольшим номером или буквой в названии (NOAA 21 > NOAA 20, FENGYUN 3F > 3E)
      const re = new RegExp(c.match, 'i');
      const key = (o) => String((o.OBJECT_NAME.trim().match(re) || [])[1] || '');
      list.sort((a, b) => key(b).localeCompare(key(a), 'en', { numeric: true }));
    }
    const o = list[0];
    if (!o) { console.warn(`  ! не нашёл «${c.name.replace('{n}', '')}» (${c.source} ${c.match})`); continue; }
    const id = Number(o.NORAD_CAT_ID);
    const i = sats.findIndex((s) => s.id === id);
    if (i >= 0) sats.splice(i, 1);
    const num = c.pick === 'highest' ? (o.OBJECT_NAME.trim().match(new RegExp(c.match, 'i')) || [])[1] : '';
    const title = c.name.includes('{n}') ? c.name.replace('{n}', num || '') : c.name + (num ? '-' + num : '');
    sats.push({
      id, group: 'context', key: c.key, name: title, kind: c.kind, country: c.country || '',
      description: c.description || '', details: c.details || [], omm: slim(o),
    });
    console.log(`  + ${title}  (${o.OBJECT_NAME.trim()}, NORAD ${id})`);
  }

  // ---- 3. Убираем из малых спутников то, что пристыковано к станциям ----
  // Модули и корабли станций (например, модуль «Наука» МКС) числятся в каталоге отдельными
  // объектами и есть в SatNOGS, но летят вместе со станцией. Признак — объект находится ближе
  // 25 км к станции и сейчас, и через полчаса (с запасом на неточность орбитальных данных).
  const posAt = (omm, t) => {
    try { const pv = propagate(json2satrec(omm), t); return pv && pv.position && !Number.isNaN(pv.position.x) ? pv.position : null; }
    catch { return null; }
  };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const stations = sats.filter((s) => s.group === 'context' && (s.key === 'iss' || s.key === 'css'));
  const times = [new Date(), new Date(Date.now() + 30 * 60e3)];
  const stPos = stations.map((st) => ({ st, p: times.map((t) => posAt(st.omm, t)) }));
  const docked = [];
  for (let i = sats.length - 1; i >= 0; i--) {
    const s = sats[i];
    if (s.group !== 'cubesat') continue;
    const p = times.map((t) => posAt(s.omm, t));
    if (!p[0] || !p[1]) continue;
    const near = stPos.find(({ p: q }) => q[0] && q[1] && dist(p[0], q[0]) < 25 && dist(p[1], q[1]) < 25);
    if (near) { docked.push(`${s.name} (у станции ${near.st.name})`); sats.splice(i, 1); }
  }
  if (docked.length) console.log('  убраны объекты, пристыкованные к станциям:', docked.join(', '));

  const out = {
    generated: new Date().toISOString(),
    sources: ['CelesTrak (celestrak.org)', 'SatNOGS DB (db.satnogs.org, CC BY-SA 4.0)'],
    groups: extra.groups,
    sats,
  };
  const nCube = sats.filter((s) => s.group === 'cubesat').length;
  const nTrueCube = sats.filter((s) => s.cube).length;
  const nCtx = sats.length - nCube;
  if (nCube < MIN_SMALL || nCtx < MIN_CONTEXT) {
    throw new Error(`мало спутников: малых ${nCube} (нужно ≥ ${MIN_SMALL}), известных ${nCtx} (нужно ≥ ${MIN_CONTEXT}) — data/satellites.json не трогаю`);
  }
  // сначала во временный файл, потом подмена — чтобы при сбое не остался половинчатый файл
  fs.writeFileSync(OUT + '.tmp', JSON.stringify(out));
  fs.renameSync(OUT + '.tmp', OUT);
  console.log('\nГотово: data/satellites.json');
  console.log(`  малых спутников: ${nCube}, из них из группы «CubeSats»: ${nTrueCube}`);
  console.log(`    (всего кандидатов ${stat.total}; устаревших орбит ${stat.stale}; ` +
    `нет в SatNOGS ${stat.notInSatnogs}${ALL ? ' — оставлены' : ' — убраны'}; не на орбите по SatNOGS ${stat.notAlive})`);
  console.log(`  контекстных: ${sats.length - nCube}`);
  console.log(`  размер файла: ${(fs.statSync(OUT).size / 1024).toFixed(0)} КБ`);
  // сводка на странице запуска (GitHub Actions)
  if (process.env.GITHUB_STEP_SUMMARY) {
    const ctx = sats.filter((s) => s.group === 'context').map((s) => s.name).join(', ');
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '### Данные спутников обновлены', '',
      `- время: ${out.generated}`,
      `- малых спутников: ${nCube} (кубсатов ${nTrueCube})`,
      `- известных: ${nCtx} — ${ctx}`,
      `- размер файла: ${(fs.statSync(OUT).size / 1024).toFixed(0)} КБ`, '',
    ].join('\n'));
  }
}

main().catch((e) => {
  console.error('\nОШИБКА:', e.message);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Данные спутников НЕ обновлены\n\n${e.message}\n\nСайт выложен с прежними данными.\n`);
  process.exit(1);
});
