import { ecef } from './places.js?v=0.33';
import { gmst, sunECI } from './orbit.js?v=0.33';
// Выбор спутника или точки на Земле нажатием и карточка — в виде основного проекта (reference/index.html): снизу
// короткая (вид цветом группы, название, страна, описание), «Подробнее» — почти на весь экран (фото, таблица фактов,
// абзацы). Находки лаборатории: кнопки «рядом» (соседи по нажатию) и связанных спутников, день или ночь на месте.
// Нажатие ищет объект по тому кадру, что сейчас на экране (render.pick); живые сведения спутника — SGP4 для одного
// спутника по времени сцены, считаются только пока карточка развёрнута.

const COUNTRY = {
  US: 'США', RU: 'Россия', CN: 'Китай', JP: 'Япония', DE: 'Германия', FR: 'Франция', GB: 'Великобритания', UK: 'Великобритания',
  IT: 'Италия', ES: 'Испания', IN: 'Индия', KR: 'Южная Корея', BR: 'Бразилия', CA: 'Канада', AU: 'Австралия', NL: 'Нидерланды',
  BE: 'Бельгия', CH: 'Швейцария', AT: 'Австрия', PL: 'Польша', CZ: 'Чехия', SK: 'Словакия', HU: 'Венгрия', FI: 'Финляндия',
  SE: 'Швеция', NO: 'Норвегия', DK: 'Дания', EE: 'Эстония', LT: 'Литва', LV: 'Латвия', UA: 'Украина', BY: 'Беларусь', KZ: 'Казахстан',
  TR: 'Турция', IL: 'Израиль', AE: 'ОАЭ', SA: 'Саудовская Аравия', EG: 'Египет', ZA: 'ЮАР', NG: 'Нигерия', KE: 'Кения',
  MX: 'Мексика', AR: 'Аргентина', CL: 'Чили', PE: 'Перу', CO: 'Колумбия', EC: 'Эквадор', UY: 'Уругвай', BO: 'Боливия',
  SG: 'Сингапур', MY: 'Малайзия', ID: 'Индонезия', TH: 'Таиланд', VN: 'Вьетнам', PH: 'Филиппины', TW: 'Тайвань', PK: 'Пакистан',
  BD: 'Бангладеш', NP: 'Непал', LK: 'Шри-Ланка', MN: 'Монголия', NZ: 'Новая Зеландия', PT: 'Португалия', GR: 'Греция', RO: 'Румыния',
  BG: 'Болгария', SI: 'Словения', HR: 'Хорватия', RS: 'Сербия', LU: 'Люксембург', IE: 'Ирландия', IS: 'Исландия', GT: 'Гватемала',
  CR: 'Коста-Рика', PY: 'Парагвай', JO: 'Иордания', QA: 'Катар', KW: 'Кувейт', BH: 'Бахрейн', TN: 'Тунис', MA: 'Марокко',
  GH: 'Гана', UG: 'Уганда', RW: 'Руанда', ZW: 'Зимбабве', AZ: 'Азербайджан', AM: 'Армения', GE: 'Грузия', UZ: 'Узбекистан', EU: 'Европа',
};
const countryName = (c) => String(c || '').split(/[,;/ ]+/).filter(Boolean).map((x) => COUNTRY[x.toUpperCase()] || x).join(', ');

const SMALL = {   // запасные тексты, если нет satellites-extra.json
  cubeDescription: 'Малый спутник формата CubeSat{year}.',
  otherDescription: 'Малый спутник{year}.',
  details: [],
};

// вид — как в основном проекте; .chips и .note — дополнения лаборатории в том же стиле
const CSS = `
#card { position: fixed; left: 10px; right: 10px; z-index: 6; bottom: calc(env(safe-area-inset-bottom, 0px) + 10px);
  max-width: 480px; margin: 0 auto; border-radius: 16px; display: flex; flex-direction: column; max-height: 45vh;
  background: rgba(10, 20, 48, .96); color: #eef2fa; box-shadow: 0 8px 30px rgba(0,0,0,.4);
  transform: translateY(130%); transition: transform .25s ease; font-family: -apple-system, system-ui, sans-serif; }
#card.open { transform: none; }
#card.full { top: calc(env(safe-area-inset-top, 0px) + 10px); max-height: none; max-width: 640px; background: rgba(10, 20, 48, .97); }
#card .body { flex: 1 1 auto; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; padding: 16px 18px 12px; }
#card .type { font-size: 12px; letter-spacing: .06em; text-transform: uppercase; font-weight: 600; }
#card h2 { margin: 4px 0 2px; font-size: 20px; line-height: 1.2; padding-right: 36px; }
#card.full h2 { font-size: 24px; }
#card .country { font-size: 14px; opacity: .7; }
#card p { margin: 10px 0 0; font-size: 15px; line-height: 1.5; }
#card:not(.full) .full-only { display: none !important; }
#card img { width: 100%; max-height: 35vh; object-fit: cover; border-radius: 10px; margin-top: 12px; display: block; }
#card .facts { margin: 14px 0 0; display: grid; grid-template-columns: auto 1fr; gap: 6px 14px; font-size: 14px; }
#card .facts dt { opacity: .6; }
#card .facts dd { margin: 0; overflow-wrap: anywhere; }
#card .facts a { color: #8fd8ff; }
#card .details p { margin-top: 12px; }
#card .note { margin-top: 8px; font-size: 12px; opacity: .55; }
#card .chips { margin-top: 12px; }
#card .chips .lbl { font-size: 12px; opacity: .6; margin-bottom: 6px; }
#card .chips .row { display: flex; flex-wrap: wrap; gap: 6px; }
#card .chips button { display: flex; align-items: center; gap: 6px; padding: 7px 10px; border: 0; border-radius: 16px;
  background: rgba(255,255,255,.10); color: #eef2fa; font-size: 14px; }
#card .chips i { flex: none; width: 8px; height: 8px; border-radius: 50%; }
#card .more { flex: none; margin: 0 18px 16px; padding: 11px; border: 0; border-radius: 10px;
  background: rgba(255,255,255,.12); color: #fff; font-size: 15px; font-weight: 600; }
#card .close { position: absolute; z-index: 1; top: 10px; right: 10px; width: 32px; height: 32px; border: 0; border-radius: 50%;
  background: rgba(255,255,255,.12); color: #fff; font-size: 18px; line-height: 32px; padding: 0; }
`;

export function createCard({ R, canvas, clock, log, rec, speed: speedOf = () => 1 }) {
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
  const el = document.createElement('div'); el.id = 'card';
  el.innerHTML = `<button class="close" aria-label="Закрыть">✕</button>
    <div class="body"><div class="type"></div><h2></h2><div class="country"></div><img class="full-only" alt="">
      <p class="summary"></p><div class="chips links"></div><dl class="facts full-only"></dl><div class="note full-only"></div>
      <div class="details full-only"></div><div class="chips near"></div></div>
    <button class="more">Подробнее</button>`;
  document.body.appendChild(el);
  const q$ = (c) => el.querySelector(c);
  const body = q$('.body'), img = q$('img'), facts = q$('.facts'), moreBtn = q$('.more');
  // выбранное: { kind: 'sat' | 'place', k } или null; near — соседи по нажатию (такие же объекты)
  let list = [], extra = SMALL, ctxText = {}, groups = {}, cur = null, info = null, sat = null, timer = 0, near = [];
  const same = (a, b) => a && b && a.kind === b.kind && a.k === b.k;
  const place = (k) => R.places.points[k] || {};
  const nameOf = (h) => (h.kind === 'place' ? place(h.k).name : list[h.k] ? list[h.k].name : String(h.k));
  const colorOf = (h) => (h.kind === 'place' ? (R.places.types[place(h.k).type] || {}).color : (groups[(list[h.k] || {}).group] || {}).color) || '#fff';

  function setData(l, ex, gr) {
    list = l; groups = gr || {};
    if (ex && ex.smallSat) extra = ex.smallSat;
    if (ex && Array.isArray(ex.context)) ctxText = Object.fromEntries(ex.context.map((c) => [c.key, c]));
    // прогрев: карточка собирается один раз невидимой (вёрстка, шрифты), SGP4 считается один раз — первое нажатие без фриза
    const k = list.findIndex((q) => q.group !== 'context');
    if (k >= 0) setTimeout(() => {
      if (cur) return; const w = { kind: 'sat', k }; cur = w; info = describe(w); fill(); el.classList.add('full');
      live(true).then(() => { if (cur === w) { cur = null; info = null; sat = null; el.classList.remove('full'); } });
    }, 1500);
  }

  // --- нажатие ---
  let down = null, last = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down) return; const d = down; down = null;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14 || performance.now() - d.t > 700) return;   // это не нажатие
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const t0 = performance.now(), hits = R.pick(x, y, 36), ms = performance.now() - t0;
    if (rec) rec.push([Math.round(t0), Math.round(x), Math.round(y), hits.length ? (hits[0].kind === 'place' ? 'p' + hits[0].k : hits[0].k) : -1, hits.length ? +hits[0].d.toFixed(1) : -1, hits.length, +ms.toFixed(2)]);
    if (!hits.length) { select(null); return; }
    // ближе 28 px: сначала известные спутники, потом точки на Земле, потом остальные; повторное нажатие туда же — следующий
    const pri = (h) => (h.d < 28 ? (h.kind === 'sat' && list[h.k] && list[h.k].group === 'context' ? 0 : h.kind === 'place' ? 1 : 2) : 3);
    let order = hits.slice().sort((a, b) => pri(a) - pri(b) || a.d - b.d).map((h) => ({ kind: h.kind, k: h.k }));
    const again = last && Math.hypot(x - last.x, y - last.y) < 24 && performance.now() - last.t < 8000 && order.some((h) => same(h, cur));
    if (again) { const i = order.findIndex((h) => same(h, cur)); order = order.slice(i + 1).concat(order.slice(0, i + 1)); }
    last = { x, y, t: performance.now() };
    near = order.slice(1, 5);
    select(order[0]);
  });

  // --- описание объекта (как в основном проекте): вид, цвет, название, страна, описание, фото, факты, абзацы ---
  const ruDate = (s) => { const d = new Date(s); return Number.isFinite(+d) ? d.toLocaleDateString('ru-RU') : s; };
  function describe(h) {
    if (h.kind === 'place') {
      const p = place(h.k), t = R.places.types[p.type] || {};
      const deg = (x, a, b) => Math.abs(x).toFixed(2).replace('.', ',') + '° ' + (x >= 0 ? a : b);
      return { color: t.color, typeLabel: t.label, name: p.name, sub: p.country, description: p.description, image: p.image,
        facts: { ...(p.facts || {}), 'Координаты': deg(p.lat, 'с. ш.', 'ю. ш.') + ', ' + deg(p.lon, 'в. д.', 'з. д.') },
        details: p.details, links: (p.sats || []).map(findSat).filter((k) => k >= 0) };
    }
    const s = list[h.k] || {}, inf = s.info || {}, g = groups[s.group] || {};
    if (s.group === 'context') {
      const t = { ...inf, ...(ctxText[s.key] || {}) };              // свежие тексты из satellites-extra.json
      return { color: g.color, typeLabel: t.kind || g.label, name: s.name, sub: t.country, description: t.description,
        image: t.image, details: t.details, facts: { ...(t.facts || {}), 'Номер NORAD': inf.id || (s.omm && s.omm.NORAD_CAT_ID) } };
    }
    const year = (inf.launched || '').slice(0, 4);
    const tpl = (s.cube ? extra.cubeDescription : extra.otherDescription) || SMALL.otherDescription;
    return { color: g.color, typeLabel: s.cube ? 'Кубсат' : 'Малый спутник', name: s.name,
      sub: [countryName(inf.country), inf.operator].filter(Boolean).join(' · '),
      description: tpl.replace('{year}', year ? `, запущен в ${year} году` : ''), details: extra.details || [],
      facts: { 'Страна': countryName(inf.country), 'Оператор': inf.operator, 'Запущен': inf.launched ? ruDate(inf.launched) : '',
        'Номер NORAD': inf.id || (s.omm && s.omm.NORAD_CAT_ID), 'Сайт': inf.website ? { link: inf.website } : '' } };
  }
  // спутник сцены по короткому имени («GOES» → GOES-19)
  const findSat = (nm) => list.findIndex((q) => q.group === 'context' && (q.name === nm || q.name.startsWith(nm)));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const factsHtml = (obj) => Object.entries(obj).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${
    typeof v === "object" && v.link ? `<a href="${esc(v.link)}" target="_blank" rel="noopener">${esc(v.link.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>` : esc(v)}</dd>`).join('');
  let liveRows = [];                                                 // живые строки — первыми в таблице
  const drawFacts = () => { facts.innerHTML = factsHtml(Object.fromEntries(liveRows)) + factsHtml(info.facts || {}); };
  const chip = (h, attr) => `<button ${attr}><i style="background:${esc(colorOf(h))}"></i>${esc(nameOf(h))}</button>`;

  function fill() {
    const t = q$('.type'); t.textContent = info.typeLabel || ''; t.style.color = info.color || '#fff';
    q$('h2').textContent = info.name || '—';
    q$('.country').textContent = info.sub || '';
    q$('.summary').textContent = info.description || '';
    if (info.image) { img.src = info.image; img.style.display = ''; } else { img.removeAttribute('src'); img.style.display = 'none'; }
    const paras = Array.isArray(info.details) ? info.details : info.details ? String(info.details).split(/\n\s*\n/) : [];
    q$('.details').innerHTML = paras.map((p) => `<p>${esc(p)}</p>`).join('');
    liveRows = []; drawFacts();
    q$('.note').textContent = cur.kind === 'sat' ? `Сведения — по времени сцены${speedOf() > 1 ? ` (идёт в ${speedOf()} раз быстрее)` : ''}.` : '';
    const L = info.links || [];
    q$('.links').innerHTML = L.length ? `<div class="lbl">Спутники сцены, связанные с этим местом</div><div class="row">${L.map((k) => chip({ kind: 'sat', k }, `data-s="${k}"`)).join('')}</div>` : '';
    q$('.near').innerHTML = near.length ? `<div class="lbl">Рядом (ещё нажатие туда же — следующий)</div><div class="row">${near.map((h, i) => chip(h, `data-i="${i}"`)).join('')}</div>` : '';
    q$('.near').style.display = near.length ? '' : 'none'; q$('.links').style.display = L.length ? '' : 'none';
    moreBtn.style.display = cur.kind === 'sat' || info.image || paras.length || Object.keys(info.facts || {}).length ? '' : 'none';
    el.querySelectorAll('.near button').forEach((b) => { b.onclick = () => { const h = near[+b.dataset.i]; near = near.filter((q) => q !== h).concat(cur ? [cur] : []); select(h); }; });
    el.querySelectorAll('.links button').forEach((b) => { b.onclick = () => { near = cur ? [cur] : []; select({ kind: 'sat', k: +b.dataset.s }); }; });
  }
  function setFull(on) {
    el.classList.toggle('full', on); moreBtn.textContent = on ? 'Свернуть' : 'Подробнее'; body.scrollTop = 0;
    if (on) live();
  }
  q$('.close').onclick = () => select(null);
  moreBtn.onclick = () => setFull(!el.classList.contains('full'));

  function select(h) {
    cur = h; sat = null;
    if (R.sats) R.sats.select(h && h.kind === 'sat' ? h.k : -1);
    if (R.places) R.places.select(h && h.kind === 'place' ? h.k : -1);
    clearInterval(timer);
    if (!h) { info = null; setFull(false); el.classList.remove('open'); document.body.classList.remove('card-open'); return; }
    info = describe(h); fill(); setFull(false);
    el.classList.add('open'); document.body.classList.add('card-open');
    timer = setInterval(live, 500);
    log('выбран:', nameOf(h), near.length ? `(рядом ещё ${near.length})` : '');
  }
  // живые сведения (только в развёрнутой карточке): у спутника — SGP4 (satellite.js грузится один раз),
  // у точки — день или ночь там сейчас по времени сцены
  let lib = null;
  async function live(force) {
    if (!cur || !info || (!force && !el.classList.contains('full'))) return;
    const h = cur;
    try {
      if (h.kind === 'place') {
        const p = place(h.k), t = clock().t, g = gmst(t), e = ecef(p.lat, p.lon);
        const v = [e[0] * Math.cos(g) - e[1] * Math.sin(g), e[0] * Math.sin(g) + e[1] * Math.cos(g), e[2]], su = sunECI(t);
        const elev = Math.asin(Math.max(-1, Math.min(1, v[0] * su[0] + v[1] * su[1] + v[2] * su[2]))) * 180 / Math.PI;
        const state = elev > 0 ? 'день' : elev > -6 ? 'сумерки' : 'ночь';
        liveRows = [['Сейчас там (по сцене)', `${state}, Солнце ${Math.abs(Math.round(elev))}° ${elev >= 0 ? 'над' : 'под'} горизонтом`]];
        drawFacts(); return;
      }
      if (!lib) lib = await import('../vendor/satellite.mjs?v=0.33');
      if (h !== cur) return;
      const s = list[h.k]; if (!sat && s && s.omm) sat = lib.json2satrec(s.omm);
      if (!sat) return;
      const date = new Date(clock().t), pv = lib.propagate(sat, date);
      if (!pv || !pv.position) { liveRows = [['Положение', 'не считается (сошёл с орбиты?)']]; drawFacts(); return; }
      const p = pv.position, v = pv.velocity, g = lib.eciToGeodetic(p, lib.gstime(date));
      const lat = g.latitude * 180 / Math.PI, lon = ((g.longitude * 180 / Math.PI + 540) % 360) - 180;
      const deg = (x, a, b) => Math.abs(x).toFixed(1).replace('.', ',') + '° ' + (x >= 0 ? a : b);
      const per = 2 * Math.PI / sat.no;   // минут
      liveRows = [
        ['Высота', Math.round(g.height).toLocaleString('ru-RU') + ' км'],
        ['Скорость', Math.hypot(v.x, v.y, v.z).toFixed(2).replace('.', ',') + ' км/с'],
        ['Виток', per < 120 ? Math.round(per) + ' мин' : (per / 60).toFixed(1).replace('.', ',') + ' ч'],
        ['Наклонение орбиты', (sat.inclo * 180 / Math.PI).toFixed(1).replace('.', ',') + '°'],
        ['Сейчас над точкой', deg(lat, 'с. ш.', 'ю. ш.') + ', ' + deg(lon, 'в. д.', 'з. д.')],
      ];
      drawFacts();
    } catch (e) { liveRows = [['Сведения', 'ошибка: ' + e.message]]; drawFacts(); }
  }
  // после смены «Вида»: если выбранное скрыто — карточку закрыть
  function checkHidden() {
    if (!cur) return;
    if ((cur.kind === 'sat' && R.sats && !R.sats.shown(cur.k)) || (cur.kind === 'place' && R.places && !R.places.visible)) select(null);
  }
  return { setData, select, checkHidden, get selected() { return cur; } };
}
