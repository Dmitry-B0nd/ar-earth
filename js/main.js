// Лаборатория браузерного AR для слабых телефонов: главный поток.
// Камера → кадр в текстуру (для показа) и в фоновый поток (для зрения) → поза → показ кадра, для которого поза уже есть.
import { BUILD } from './build.js?v=0.42';
import { createRenderer } from './render.js?v=0.42';
import { createPoseTrack } from './pose.js?v=0.42';
import { createCard } from './card.js?v=0.42';
import { createUI, reloadMode } from './ui.js?v=0.42';
import { createOrbit3D } from './orbit3d.js?v=0.42';
import { sunECI } from './orbit.js?v=0.42';
import { createFocal, fovOf } from './focal.js?v=0.42';
import { tuneExposure } from './expo.js?v=0.42';

const Q = new URLSearchParams(location.search);
// как отдавать кадр в поток: кадром камеры (MediaStreamTrackProcessor — Chrome на Android) или картинкой (остальные).
// Выбирается один раз при запуске; ?cap=bitmap / ?cap=vf — принудительно.
let CAP = Q.get('cap') || ('MediaStreamTrackProcessor' in window ? 'vf' : 'bitmap');
const CAMW = +Q.get('w') || 640, CAMH = +Q.get('h') || 480;
let CAMFPS = +Q.get('fps') || 30;
// Угол обзора по длинной стороне. По умолчанию 66° (так у большинства камер), затем уточняется по самой метке
// за первые секунды слежения и запоминается для этой камеры (js/focal.js).
// ?fov=89 — задать вручную (тогда только меряем и пишем в журнал); ?fcal=0 — не уточнять; ?fcal=reset — забыть измеренное.
const FOVQ = +Q.get('fov') || 0, FOV0 = FOVQ || 66;
const FCALQ = Q.get('fcal');
const FI = { key: '', src: '', F: null, ch: [], init: 0, ramp: null, sent: 0 };
const FRAMP = 1200;                                        // мс: за сколько угол переходит к новому значению
const MAXDELAY = 160;                                     // мс: дольше кадр не ждёт своей позы
// Опыт (выбирается один раз адресом): ?edge=stable — устойчивый набор краёв (не помог, оставлен для сравнения).
const VOPT = { stableEdges: Q.get('edge') === 'stable' };
// бегущий затвор: по умолчанию время считывания кадра оценивается само и запоминается в браузере (для этой камеры,
// размера кадра и выдержки); ?rs=0 — без поправки, ?rs=-25 или ?rs=-25,0 — задать (мс по x, по y), ?rs=reset — забыть
const RSQ = Q.get('rs');
const RSI = { key: '', init: null, saved: 0, k: null };
const RSDRAW = Q.get('rsdraw') !== '0', RSDT = 30;   // ?rsdraw=0 — поза с поправкой, но сцена рисуется без затвора
// Короткая выдержка (8 мс): если камера разрешает ручную выдержку — по умолчанию (меньше смаз при рывках, выше частота
// кадров). ?exp=0 — оставить автоматику камеры; ?exp=N — своя выдержка, N в единицах 100 мкс.
const EXPQ = Q.get('exp');
let EXP = EXPQ === null ? 80 : +EXPQ || 0;
let camReady = true;                                        // пока выдержка ставится — картинку не показываем
// Земля с текстурами: ?tex=2048 (по умолчанию), ?tex=1024 (облегчённо), ?tex=0 — простая сфера без текстур
// карта: 4096, если памяти телефона не меньше 3 ГБ (или браузер не говорит), иначе 2048; видеокарта, которая не берёт 4096, получит 2048
// версия файлов текстур: меняется только когда меняются сами файлы (иначе каждая сборка заново качает ~2 МБ)
const TEXV = '0.17';
const TEX = Q.get('tex') === null ? (navigator.deviceMemory === undefined || navigator.deviceMemory >= 3 ? 4096 : 2048) : +Q.get('tex') || 0;
// Спутники — по данным основного проекта (data/satellites.json: элементы CelesTrak). Берутся из репозитория
// лаборатории (data/satellites.json), иначе с сайта основного проекта (тот же домен). ?satdata=адрес — свой файл;
// ?sats=N — условный нагрузочный набор из N точек; ?sats=0 — без спутников. ?speed=120 — ускорение времени.
const SATQ = Q.get('sats'), SATS = SATQ === null ? -1 : Math.max(0, +SATQ || 0);
let SPEED = 120;                                          // ускорение времени: из панели «Вид» (запоминается), ?speed=N — задать
const CLK = { t0: Date.now(), w0: performance.now() };
function setSpeed(v) { const t = clock().t; CLK.t0 = t; CLK.w0 = performance.now(); SPEED = v; }   // без скачка времени
const clock = () => ({ t: CLK.t0 + (performance.now() - CLK.w0) * SPEED, speed: SPEED });
const SATINFO = { text: SATS === 0 ? 'нет' : 'грузятся…' };
// Сверка с настоящим SGP4 (satellite.js) на этих данных: где окажется каждый спутник по расчёту лаборатории и по SGP4,
// в пикселях «художественной» шкалы при листе 150 px. Один раз после загрузки, порциями, чтобы не было паузы.
// Спутники, у которых расхождение больше 2 px (обычно сильное торможение у старых данных), дальше ведутся по SGP4.
async function checkSGP4(list) {
  const [{ json2satrec, propagate }, { posECI, artR }] = await Promise.all([import(`../vendor/satellite.mjs?v=${BUILD}`), import(`./orbit.js?v=${BUILD}`)]);
  const t = clock().t, pxPerRe = 0.45 * 150, errs = [], bad = [], recs = [];
  let worst = null;
  const toScene = (p) => { const r = Math.hypot(p[0], p[1], p[2]), k = artR(r) / r * pxPerRe; return [p[0] * k, p[1] * k, p[2] * k]; };
  for (let i = 0; i < list.length; i++) {
    let rec = null, e = Infinity;
    try {
      rec = json2satrec(list[i].omm);
      const sg = propagate(rec, new Date(t)).position;
      if (sg) { const a = toScene(posECI(list[i].el, t)), b = toScene([sg.x, sg.y, sg.z]); e = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
    } catch (x) { /* SGP4 не считает */ }
    if (Number.isFinite(e)) errs.push(e);
    if (!(e <= 2) && rec) { bad.push(i); recs.push(rec); }
    if (Number.isFinite(e) && (!worst || e > worst.e)) worst = { e, i };
    if (i % 60 === 59) await new Promise((r) => setTimeout(r, 0));
  }
  errs.sort((x, y) => x - y);
  if (bad.length && R.sats) R.sats.useSGP(bad, recs, propagate);
  const w = worst ? list[worst.i] : null;
  SATINFO.check = `сверка с SGP4: медиана ${errs[errs.length >> 1].toFixed(1)} px, p99 ${errs[Math.floor(errs.length * 0.99)].toFixed(1)} px, макс ${errs[errs.length - 1].toFixed(1)} px; по SGP4 ведутся ${bad.length}`;
  log(SATINFO.check);
  if (w) log(`худший: ${w.name} — ${worst.e.toFixed(1)} px; оборотов/сут ${w.omm.MEAN_MOTION}, e ${w.omm.ECCENTRICITY}, MEAN_MOTION_DOT ${w.omm.MEAN_MOTION_DOT}, BSTAR ${w.omm.BSTAR}, эпоха ${w.omm.EPOCH}`);
}
// модели известных спутников: ?models=0 — точки, как раньше; ?msize=2 — модели вдвое крупнее
const SOPT = { models: Q.get('models') !== '0', modelScale: +Q.get('msize') || 1, onModels: (n, ms) => log('модели готовы:', n, 'треуг. за', ms.toFixed(0), 'мс (в фоне)') };
async function loadSats() {
  const { fromOMM } = await import(`./orbit.js?v=${BUILD}`);
  const { syntheticList } = await import(`./sats.js?v=${BUILD}`);
  if (SATS > 0) { R.setSats(syntheticList(SATS, Date.now()), { cubesat: { color: '#7dff8a' } }); SATINFO.text = `${SATS} условных`; UI.loaded(); UI.loaded(); afterSats({}); return; }
  const urls = Q.get('satdata') ? [Q.get('satdata')] : ['data/satellites.json', '../ar-earth/data/satellites.json'];
  for (const u of urls) {
    try {
      const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) continue;
      const d = await r.json(), list = []; UI.loaded();
      for (const s of d.sats || []) { try { const el = fromOMM(s.omm); if (Number.isFinite(el.a) && el.e < 0.95) list.push({ name: s.name, key: s.key, group: s.group, cube: !!s.cube, el, omm: s.omm, info: s }); } catch (e) { /* пропуск */ } }
      const tS = performance.now(); const sat = R.setSats(list, d.groups || {}, SOPT);
      log('спутники подготовлены за', (performance.now() - tS).toFixed(0), 'мс');
      // тексты для карточек малых спутников — рядом с данными (satellites-extra.json основного проекта)
      let extra = null;
      try { const re = await fetch(new URL('satellites-extra.json', new URL(u, location.href)), { cache: 'no-cache' }); if (re.ok) extra = await re.json(); } catch (e) { /* нет — запасные тексты */ }
      UI.loaded(); SATLIST = list;
      if (CARD) CARD.setData(list, extra, d.groups || {});
      afterSats(d.groups || {});
      log('карточки:', extra ? 'тексты из satellites-extra.json' : 'satellites-extra.json не найден — короткие тексты');
      const age = d.generated ? Math.round((Date.now() - Date.parse(d.generated)) / 86400000) : '?';
      SATINFO.text = `${list.length} (известных ${sat.nCtx}${sat.models.length ? `, моделей ${sat.models.length}` : ''}), данные ${String(d.generated || '').slice(0, 10)} (${age} сут)`;
      log('спутники:', u, list.length, 'шт., данные', d.generated);
      setTimeout(() => checkSGP4(list).catch((e) => log('сверка SGP4:', e.message)), 3000);
      return;
    } catch (e) { log('спутники: не взял', u, e.message); }
  }
  R.setSats(syntheticList(600, Date.now()), { cubesat: { color: '#7dff8a' } });
  UI.loaded(); UI.loaded(); afterSats({});
  SATINFO.text = 'данных нет — 600 условных';
  log('спутники: данные не найдены, условный набор 600');
}

const $ = (id) => document.getElementById(id);
const panel = $('panel'), canvas = $('gl'), video = $('video');
const log = (...a) => { console.log(...a); LOGS.push(`[${(performance.now() / 1000).toFixed(1)} с] ` + a.join(' ')); if (LOGS.length > 60) LOGS.shift(); };   // с временем от открытия страницы
const LOGS = [];

let R = null, worker = null, stream = null, track = null;
let vw = 0, vh = 0, f0 = 0;
const T = createPoseTrack();
const REC = { frames: [], det: [], show: [], sel: [] };   // sel: [время, x, y, спутник, расстояние px, попаданий, мс]
let CARD = null; const RECMAX = 40000;
const S = {                                               // счётчики для панели
  frames: 0, raf: 0, drawMs: 0, res: 0, track: 0, blur: 0, acq: 0, none: 0, coarseMs: 0, visMs: 0, grabMs: 0, acqMs: 0, poseMs: 0, mainGrab: 0, sent: 0,
  shown: 0, hidden: 0, delay: 0, draws: 0, lastRes: null, fmt: '', roi: '', camDt: [], maxGap: 0, lastShowT: 0, errs: 0,
};
let busy = false, busySince = 0, frameId = 0, roiNext = null, lastTf = 0, camDtAvg = 50;
let lastAnsTf = -1;                                       // самый поздний кадр, по которому зрение уже ответило (с листом или без)
const sent = new Map();

// ---------- камера ----------
async function openCamera() {
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: CAMW }, height: { ideal: CAMH }, frameRate: { ideal: CAMFPS } } });
  track = stream.getVideoTracks()[0];
  video.srcObject = stream; video.muted = true; video.playsInline = true;
  await video.play().catch(() => {});
  const t0 = performance.now();
  while (!video.videoWidth && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 30));
  setSize(video.videoWidth, video.videoHeight);
  // что умеет камера (выдержка, фокус, частота) — в журнал записи
  try {
    const c = track.getCapabilities ? track.getCapabilities() : {};
    const pick = (k) => (c[k] === undefined ? '' : `${k} ${JSON.stringify(c[k])}`);
    CAPS = c;
    log('камера умеет:', ['exposureMode', 'exposureTime', 'exposureCompensation', 'iso', 'focusMode', 'frameRate', 'torch'].map(pick).filter(Boolean).join('; ') || 'ничего не сообщает');
  } catch (e) { log('getCapabilities:', e.message); }
  const canExp = CAPS && CAPS.exposureTime && Array.isArray(CAPS.exposureMode) && CAPS.exposureMode.includes('manual');
  if (EXP && !canExp) { log('ручной выдержки камера не даёт — оставляю автоматику'); EXP = 0; }
  if (!EXP && !Q.get('fps')) try60();                    // выдержку не задаём (камера не даёт или ?exp=0) — пробуем 60 к/с
  if (EXP) { camReady = false; setExposure(EXP).finally(() => setTimeout(() => { camReady = true; }, 250)); }   // в фоне: кадры уже идут
}
// Ручная выдержка (?exp=N, N в единицах 100 мкс: 80 = 8 мс; ?exp=0 — автоматика). Чтобы картинка не потемнела,
// светочувствительность поднимается: по тому, что держала автоматика, а если камера этого не сообщает — по яркости
// кадра (js/expo.js). Пока подбираем, кадры в зрение идут целиком, чтобы яркость мерилась по всему кадру.
const EXPO = { busy: false, q: null, res: null };
function lumOf(n) {                      // медиана яркости следующих n целых кадров (или null, если за 2 с не пришли)
  return new Promise((resolve) => {
    const got = [], done = () => { EXPO.q = null; clearTimeout(to); got.sort((a, b) => a - b); resolve(got.length ? got[got.length >> 1] : null); };
    const to = setTimeout(done, 2000);
    EXPO.q = (y) => { got.push(y); if (got.length >= n) done(); };
  });
}
async function setExposure(E) {
  EXPO.busy = true;
  try {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    EXPO.res = await tuneExposure({ E, caps, hooks: {        // картинка пока скрыта («настраиваю камеру…»)
      apply: (adv) => (Object.keys(adv).length ? track.applyConstraints({ advanced: [adv] }) : Promise.resolve()).then(() => track.getSettings()),
      lum: lumOf, wait: (ms) => new Promise((r) => setTimeout(r, ms)), log, now: () => performance.now() } });
    if (CAMFPS > 20) await track.applyConstraints({ frameRate: { ideal: CAMFPS } }).catch(() => {});
    const st = track.getSettings();
    log('камера стоит:', st.exposureMode, st.exposureTime, 'iso', st.iso, 'к/с', st.frameRate);
  } catch (e) { log('выдержку задать не вышло:', e.message); }
  EXPO.busy = false;
}
let CAPS = null;
// Камера без ручной выдержки (iPhone и др.; на «дурном» так же с ?exp=0 — проверка слабого телефона): автоматика при 30 к/с держит выдержку до 1/30 с, и при быстрых движениях
// кадр смазан. При 60 к/с выдержка не длиннее 1/60 с (iPhone, 0.29: потерь листа при быстрых движениях 11,7 → 0,3 %,
// дрожь вдвое меньше). Просим 60, если камера умеет, и после ~2 с слежения проверяем, тянет ли телефон: зрение
// не дольше 12 мс на кадр, разобрано не меньше 85 % кадров, снятие кадра на главном потоке не дольше 5 мс — иначе 30.
async function try60() {
  const fr = CAPS && CAPS.frameRate;
  if (!fr || !(fr.max >= 55)) return;
  try { await track.applyConstraints({ width: { ideal: CAMW }, height: { ideal: CAMH }, frameRate: { ideal: 60 } }); } catch (e) { log('60 к/с не вышло:', e.message); return; }
  CAMFPS = 60;
  log('выдержки нет — прошу 60 к/с, стоит', (track.getSettings().frameRate || 0).toFixed(0));
  let s0 = null;
  const check = setInterval(async () => {
    if (!s0) { if (S.track > 0) s0 = { ...S, at: performance.now() }; return; }
    if (S.track - s0.track < 120) return;
    clearInterval(check);
    const res = S.res - s0.res, share = res / Math.max(1, S.frames - s0.frames), vis = (S.visMs - s0.visMs) / Math.max(1, res);
    const grab = (S.mainGrab - s0.mainGrab) / Math.max(1, S.sent - s0.sent);
    const fps = (S.frames - s0.frames) / ((performance.now() - s0.at) / 1000);
    // сколько кадров дошло на самом деле: камера может сказать «60», а давать 20 («дурной» с автоматикой, 0.31).
    // Решение от этого не зависит: мало кадров может быть и потому, что телефон не успевает их забирать.
    const ok = share >= 0.85 && vis <= 12 && grab <= 5;
    log(`60 к/с: дошло ${fps.toFixed(0)} к/с, разобрано ${(100 * share).toFixed(0)} %, зрение ${vis.toFixed(1)} мс, снятие ${grab.toFixed(1)} мс —`, ok ? 'оставляю' : 'тяжело, возвращаю 30');
    if (!ok) { try { await track.applyConstraints({ width: { ideal: CAMW }, height: { ideal: CAMH }, frameRate: { ideal: 30 } }); CAMFPS = 30; } catch (e) { log('вернуть 30 к/с не вышло:', e.message); } }
  }, 250);
}
function gpuName() { try { const gl = R.gl, e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch (e) { return ''; } }
function rsOpt(w, h) {
  if (RSQ === '0') return { off: true };
  if (RSQ && RSQ !== 'reset' && RSQ !== 'auto') { const v = RSQ.split(',').map(Number); return { fixed: [v[0] || 0, v[1] || 0] }; }
  const dev = (track && track.getSettings && track.getSettings().deviceId) || '';
  RSI.key = `lab-rs2:${dev.slice(0, 16)}:${w}x${h}:${EXP}`; RSI.init = null;
  try { if (RSQ === 'reset') localStorage.removeItem(RSI.key); else RSI.init = JSON.parse(localStorage.getItem(RSI.key) || 'null'); } catch (e) { }
  if (RSI.init) log('затвор: из памяти', RSI.init.k.map((v) => v.toFixed(0)).join(', '), 'мс, вес', RSI.init.ev.toFixed(2));
  return { init: RSI.init };
}
// угол обзора по метке: решения на среднем расстоянии и вблизи (см. js/focal.js)
function focalStep(m) {
  const r = FI.F.add(m.H, m.tags, m.R);
  if (!r) return;
  const deg = (f) => fovOf(f, vw, vh).toFixed(1) + '°';
  log(`угол обзора: ${r.n} кадров ${r.pool === 'near' ? 'вблизи' : 'на среднем'} — по метке ${deg(r.med)} (фокус ${r.med.toFixed(0)} px, разброс ${(100 * r.iqr).toFixed(0)} %) —`,
    !r.sane ? 'оценки не согласны, не меняю' : FOVQ ? `задан вручную ${deg(f0)}, не меняю` : r.apply ? `ставлю (было ${deg(f0)})` : `оставляю ${deg(f0)}`);
  if (!r.sane || FOVQ) return;
  if (FI.key) try { localStorage.setItem(FI.key, JSON.stringify({ f: +r.f.toFixed(1), pool: r.pool, n: r.n })); } catch (e) { }
  if (!r.apply) return;
  FI.src = 'измерен'; FI.ch.push([+m.tf.toFixed(1), +r.f.toFixed(1)]);
  // переход не скачком, а за FRAMP мс: размер Земли меняется плавно; каждая поза рисуется со своим фокусом
  FI.ramp = { from: f0, to: r.f, t0: performance.now() };
}
function focalRamp(now) {
  const g = FI.ramp; if (!g) return;
  const u = Math.min(1, (now - g.t0) / FRAMP), e = u * u * (3 - 2 * u);
  f0 = g.from + (g.to - g.from) * e;
  if (u >= 1) { f0 = g.to; FI.ramp = null; }
  if (Math.abs(f0 - FI.sent) > 0.1 || !FI.ramp) { FI.sent = f0; worker.postMessage({ type: 'focal', f: f0 }); }
}
function setSize(w, h) {
  if (!w || !h || (w === vw && h === vh)) return;
  vw = w; vh = h; f0 = (Math.max(w, h) / 2) / Math.tan(FOV0 * Math.PI / 360);
  FI.src = FOVQ ? 'задан' : 'принят'; FI.ch = []; FI.ramp = null;
  let mem = null;
  if (!FOVQ && FCALQ !== '0') {
    const dev = (track && track.getSettings && track.getSettings().deviceId) || '';
    FI.key = `lab-f3:${dev.slice(0, 16)}:${w}x${h}`;
    try { if (FCALQ === 'reset') localStorage.removeItem(FI.key); else mem = JSON.parse(localStorage.getItem(FI.key) || 'null'); } catch (e) { }
    if (mem && mem.f > 0 && Math.abs(mem.f / f0 - 1) > 0.01) { f0 = mem.f; FI.src = 'из памяти'; log('угол обзора: из памяти', fovOf(f0, w, h).toFixed(1) + '°, фокус', f0.toFixed(0), 'px'); }
  }
  FI.init = f0; FI.sent = f0;
  FI.F = FCALQ === '0' ? null : createFocal({ W: w, H: h, f: f0 });
  T.reset(); roiNext = null;
  VOPT.rs = rsOpt(w, h);
  worker.postMessage({ type: 'cfg', W: w, H: h, f: f0, opt: VOPT });
  log('кадр', w + '×' + h, 'фокус', f0.toFixed(0), 'px');
}

// ---------- кадры: режим «картинка» (video + requestVideoFrameCallback) ----------
function onVideoFrame(now, md) {
  const pn = performance.now();
  const okT = (v) => typeof v === 'number' && v > pn - 500 && v <= pn + 2;
  const tf = md && okT(md.captureTime) ? md.captureTime : md && okT(md.presentationTime) ? md.presentationTime : now;
  if (video.videoWidth !== vw || video.videoHeight !== vh) setSize(video.videoWidth, video.videoHeight);
  newFrame(tf, pn, video, vw, vh);
  video.requestVideoFrameCallback(onVideoFrame);
}
// ---------- кадры: режим «кадр камеры» (MediaStreamTrackProcessor, ?cap=vf) ----------
async function readFrames() {
  const proc = new MediaStreamTrackProcessor({ track, maxBufferSize: 2 });
  const reader = proc.readable.getReader();
  let first = true;
  for (;;) {
    const { value: fr, done } = await reader.read();
    if (done) break;
    const pn = performance.now();
    const w = fr.displayWidth, h = fr.displayHeight;
    if (first) {
      first = false;
      // кадр камеры должен совпадать по ориентации с видео; иначе (повёрнут) — один раз переходим на картинку
      const rot = fr.rotation || 0, vidPortrait = video.videoHeight > video.videoWidth, frPortrait = h > w;
      log('кадр камеры', fr.format, fr.codedWidth + '×' + fr.codedHeight, 'показ', w + '×' + h, 'поворот', rot);
      if (rot !== 0 || (video.videoWidth && vidPortrait !== frPortrait)) {
        log('кадр камеры повёрнут относительно видео — беру картинку'); fr.close(); reader.cancel(); startBitmap(); return;
      }
      video.pause();                                  // видео-элемент для показа не нужен: кадры рисуются сами
    }
    if (w !== vw || h !== vh) setSize(w, h);
    newFrame(fr.timestamp / 1000, pn, fr, w, h);
    fr.close();
  }
}

function startBitmap() {
  CAP = 'bitmap';
  video.play().catch(() => {});
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) video.requestVideoFrameCallback(onVideoFrame);
  else { log('requestVideoFrameCallback нет — кадры по таймеру'); let lt = -1; setInterval(() => { if (video.currentTime !== lt) { lt = video.currentTime; newFrame(performance.now(), performance.now(), video, vw, vh); } }, 15); }
}

function newFrame(tf, ta, src, w, h) {
  lastCamAt = performance.now();
  if (UI.frozen || paused) { lastTf = 0; return; }        // заморожено или экран повёрнут: кадры не показываем и не разбираем
  if (tf <= lastTf) tf = lastTf + 0.1;
  if (lastTf) { const d = tf - lastTf; camDtAvg += (Math.min(d, 300) - camDtAvg) * 0.1; S.camDt.push(d); if (S.camDt.length > 60) S.camDt.shift(); }
  lastTf = tf;
  S.frames++;
  if (REC.frames.length < RECMAX) REC.frames.push([+tf.toFixed(1), Math.round(ta)]);
  R.upload(src, w, h, tf, ta);
  if (busy && performance.now() - busySince > 2000) busy = false;   // поток завис — не ждём вечно
  if (busy || !vw) return;
  // участок для зрения: где ждём лист (подсказка потока) или весь кадр
  const r = !EXPO.busy && roiNext && roiNext.x + roiNext.w <= w && roiNext.y + roiNext.h <= h ? roiNext : { x: 0, y: 0, w, h };
  const id = ++frameId, t0 = performance.now();
  const msg = { type: 'frame', id, tf, roi: r, dt: camDtAvg };
  busy = true; busySince = t0;
  sent.set(id, { ta, t0 });
  if (CAP === 'vf') {
    const c = src.clone(); msg.frame = c;
    worker.postMessage(msg, [c]);
    S.mainGrab += performance.now() - t0; S.sent++;
  } else {
    createImageBitmap(src, r.x, r.y, r.w, r.h).then((bmp) => { msg.bmp = bmp; worker.postMessage(msg, [bmp]); })
      .catch((e) => { busy = false; S.errs++; log('картинка кадра не получилась:', e.message); });
    S.mainGrab += performance.now() - t0; S.sent++;
  }
}

const cornersPx = (h) => { const o = []; for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const z = h[6] * x + h[7] * y + h[8]; o.push((h[0] * x + h[1] * y + h[2]) / z, (h[3] * x + h[4] * y + h[5]) / z); } return o; };
function onResult(m) {
  busy = false;
  if (m.type === 'err') { S.errs++; log('поток:', m.msg); return; }
  const now = performance.now(), s = sent.get(m.id); sent.delete(m.id);
  S.res++; S.visMs += m.visMs; S.grabMs += m.grabMs; S.acqMs += m.ms.acq; S.poseMs += m.ms.pose; S.fmt = m.fmt;
  S.roi = m.roi.w + '×' + m.roi.h;
  if (m.mode === 'след') S.track++; else if (m.mode === 'смаз') S.blur++; else if (m.mode === 'поиск') S.acq++; else S.none++;
  S.coarseMs += m.ms.coarse || 0;
  S.lastRes = m; roiNext = m.roiNext;
  if (m.lum) S.lum = m.lum;
  if (EXPO.q && m.lum && m.roi && m.roi.w === vw && m.roi.h === vh) EXPO.q(m.lum);
  if (m.tf > lastAnsTf) lastAnsTf = m.tf;
  if (REC.det.length < RECMAX) REC.det.push({
    tf: +m.tf.toFixed(1), t: Math.round(now), n: m.n, tags: m.tags, err: +(m.err || 0).toFixed(3), mode: m.mode, f: m.f ? +m.f.toFixed(1) : undefined, lum: m.lum ? Math.round(m.lum) : undefined,
    H: m.H ? m.H.map((v) => +v.toPrecision(7)) : null, pts: m.pts ? m.pts.map((v) => +v.toFixed(2)) : null,
    ms: { grab: +m.grabMs.toFixed(1), vis: +m.visMs.toFixed(1), acq: +m.ms.acq.toFixed(1), coarse: +(m.ms.coarse || 0).toFixed(1), q: s ? +(now - s.t0).toFixed(1) : 0 },
    rs: m.rs, roi: [m.roi.x, m.roi.y, m.roi.w, m.roi.h], cell: +(m.cellPx || 0).toFixed(2), used: m.used, found: m.tr && m.tr.edges, vis: m.tr && m.tr.vis, rej: m.tr && m.tr.rej, why: m.why || undefined,
  });
  // углы листа на кадре — для правила «при быстром движении достраивать позу только через короткий промежуток»
  // (с 0.5 их сюда не передавали, и правило на странице не работало — только в прогоне по записям)
  if (m.R) T.add(m.tf, m.R, m.t, m.H ? cornersPx(m.H) : undefined, m.f || f0);   // поза рисуется с тем фокусом, с которым посчитана
  if (m.R && m.H && FI.F) focalStep(m);
  focalRamp(now);
  if (m.rs) {
    RSI.k = m.rs;
    if (RSI.key && m.rs[2] > 0.05 && now - RSI.saved > 3000) { RSI.saved = now; try { localStorage.setItem(RSI.key, JSON.stringify({ k: [m.rs[0], m.rs[1]], ev: Math.min(1, m.rs[2]) })); } catch (e) { } }
  }
}

// ---------- показ ----------
// Кадр показывается с постоянной задержкой D — столько, сколько обычно ждать его позы (поза кадра есть, когда
// пришёл результат зрения по нему или по более позднему кадру). Так видео идёт ровно, без пропусков кадров,
// а сцена приклеена к картинке. D подстраивается по последним кадрам и не больше MAXDELAY.
let shown = null, visible = false, D = 60, lastPose = null, lastCamAt = 0, paused = false;
function loop(now) {
  requestAnimationFrame(loop);
  S.raf++;
  // камера не присылает кадров дольше 6 с (не заморожено, экран вертикально) — «Камера перестала отвечать»
  UI.setStall(lastCamAt > 0 && !paused && now - lastCamAt > 6000);
  UI.tick(now, visible || UI.frozen, camReady && !paused && !document.body.classList.contains('card-open'));
  if (UI.frozen) {                                               // заморожено: тот же кадр и та же поза, время сцены идёт
    if (shown && lastPose) { const td = performance.now(); R.draw(shown, lastPose, lastPose.f || f0, false); S.drawMs += performance.now() - td; S.draws++; S.shown++; }
    return;
  }
  // кадр готов к показу, когда для него есть поза или зрение уже ответило по более позднему кадру (тогда своей позы
  // у него не будет: ждать её до MAXDELAY незачем — при потере листа это давало паузы показа до 134 мс)
  for (const r of R.ring) if (r.n >= 0 && !r.cov && (T.covered(r.tf) || lastAnsTf > r.tf + 0.5)) {
    r.cov = now; const L = Math.min(MAXDELAY, now - r.ta + 6);
    D += (L - D) * (L > D ? 0.3 : 0.03);
  }
  // по порядку: самый старый ещё не показанный кадр старше D; если отстали больше чем на кадр — сразу к свежему готовому
  const ready = (r) => r.cov || now - r.ta >= MAXDELAY;
  let oldest = null, newestReady = null;
  for (const r of R.ring) {
    if (r.n < 0 || (shown && r.n <= shown.n) || now - r.ta < D) continue;
    if (!oldest || r.n < oldest.n) oldest = r;
    if (ready(r) && (!newestReady || r.n > newestReady.n)) newestReady = r;
  }
  if (!oldest) return;
  let pick = ready(oldest) ? oldest : null;
  if (newestReady && now - newestReady.ta > D + camDtAvg) pick = newestReady;
  if (!pick) return;                                             // поза ещё не готова — подождать
  if (shown) { const g = now - S.lastShowT; if (g > S.maxGap) S.maxGap = g; }
  S.lastShowT = now;
  shown = pick;
  let pose = T.poseAt(pick.tf);
  // затвор при рисовании: поза на RSDT мс раньше даёт скорость точек сцены на кадре
  if (pose && RSDRAW && RSI.k && (RSI.k[0] || RSI.k[1])) { const pv = T.poseAt(pick.tf - RSDT); if (pv) pose = { ...pose, prev: pv, rs: { k: RSI.k, dt: RSDT } }; }
  visible = !!pose;
  if (pose) S.shown++; else S.hidden++;
  S.delay += now - pick.ta; S.draws++;
  lastPose = camReady ? pose : null;
  const td = performance.now();
  R.draw(pick, camReady ? pose : null, (pose && pose.f) || f0, !camReady);
  S.drawMs += performance.now() - td;
  if (REC.show.length < RECMAX) REC.show.push([Math.round(now), +pick.tf.toFixed(1), pose ? 1 : 0, +(performance.now() - td).toFixed(1)]);
}

// ---------- панель ----------
let secT = performance.now();
const P0 = { ...S };
function panelTick() {
  if (MODE3D) { panel3d(); return; }
  const now = performance.now(), dt = (now - secT) / 1000; secT = now;
  const d = (k) => S[k] - (P0[k] || 0);
  const res = d('res') || 1, draws = d('draws') || 1;
  const dts = S.camDt.slice().sort((a, b) => a - b), med = dts.length ? dts[dts.length >> 1] : 0;
  const m = S.lastRes || {}, tr = m.tr || {};
  const sheetPx = m.H ? Math.hypot(...[0, 1].map((k) => { const h = m.H; const p = (x, y) => [(h[0] * x + h[1] * y + h[2]) / (h[6] * x + h[7] * y + h[8]), (h[3] * x + h[4] * y + h[5]) / (h[6] * x + h[7] * y + h[8])]; return p(1, 0.5)[k] - p(0, 0.5)[k]; })) : 0;
  const L = T.last, dist = L ? Math.hypot(...L.t) : 0;
  const set = track && track.getSettings ? track.getSettings() : {};
  panel.textContent = (camReady ? '' : 'настраиваю камеру…\n') +
    `сборка ${BUILD} · захват ${CAP === 'vf' ? 'кадр камеры' : 'картинка'} (${S.fmt || '…'})${VOPT.stableEdges ? ' · края: устойч.' : ''}${EXP ? ' · выдержка ' + ((track && track.getSettings && track.getSettings().exposureMode === 'manual') ? (track.getSettings().exposureTime / 10).toFixed(1) + ' мс, iso ' + track.getSettings().iso : 'не задана') : ''}${S.lum ? ' · яркость ' + S.lum.toFixed(0) : ''}\n` +
    `угол обзора ${vw ? fovOf(f0, vw, vh).toFixed(0) : '?'}° (${FI.src}${FI.F && !FI.F.st.done && !FOVQ ? `, меряю ${FI.F.st.n}/${FI.F.st.nNear}` : ''}) · камера ${vw}×${vh}, заказ ${CAMFPS} к/с (${set.frameRate ? set.frameRate.toFixed(0) : '?'}), факт ${(d('frames') / dt).toFixed(1)} к/с, интервал ${med.toFixed(0)} мс\n` +
    `зрение ${(d('res') / dt).toFixed(1)}/с: след ${d('track')} смаз ${d('blur')} поиск ${d('acq')} нет ${d('none')} · участок ${S.roi}\n` +
    `  поток ${(d('visMs') / res).toFixed(1)} мс (захват ${(d('grabMs') / res).toFixed(1)}, грубо ${(d('coarseMs') / res).toFixed(1)}, поиск ${(d('acqMs') / res).toFixed(1)}, поза ${(d('poseMs') / res).toFixed(1)}), главный ${(d('mainGrab') / Math.max(1, d('sent'))).toFixed(1)} мс\n` +
    `метки ${m.tags || 0}/${tr.vis || 0} · лист ${sheetPx.toFixed(0)} px, клетка ${(m.cellPx || 0).toFixed(1)} px · края ${tr.used || 0}/${tr.edges || 0}, ошибка ${(m.err || 0).toFixed(2)} px` +
    ` · затвор ${RSQ === '0' ? 'без поправки' : RSI.k ? `${RSI.k[0].toFixed(0)}/${RSI.k[1].toFixed(0)} мс` + (VOPT.rs && VOPT.rs.fixed ? ' (задано)' : ` (учтено ${RSI.k[3]}, вес ${RSI.k[2].toFixed(2)})`) : '…'}\n` +
    `показ ${(draws / dt).toFixed(1)} к/с (rAF ${(d('raf') / dt).toFixed(0)}, рисование ${(d('drawMs') / draws).toFixed(1)} мс), задержка ${(d('delay') / draws).toFixed(0)} мс, сцена ${(100 * d('shown') / draws).toFixed(0)}%, пауза max ${S.maxGap.toFixed(0)} мс\n` +
    `расстояние ${dist.toFixed(1)} листа · Земля ${TEX ? (R.tex.day ? R.tex.info : 'грузится…') : 'простая'} · спутники ${SATINFO.text}, время ×${SPEED}${UI.frozen ? ' · ЗАМОРОЖЕНО' : ''}${SATINFO.check ? '\n' + SATINFO.check : ''} · запись ${REC.det.length} · ошибок ${S.errs}` + (m.why ? `\n${m.why}` : '');
  Object.assign(P0, S); S.maxGap = 0;
}

// режим «без камеры»: своя камера вокруг Земли, кадр каждый rAF
let MODE3D = false;                                     // включается кнопкой «Смотреть без камеры» или ?mode=3d
const VSLOT = { virtual: true, fov: 45 };
let ORB = null;
function loop3d(now) {
  requestAnimationFrame(loop3d);
  S.raf++;
  const td = performance.now();
  R.draw(VSLOT, ORB.pose(), 0, false);
  const dm = performance.now() - td; S.drawMs += dm; S.draws++; S.shown++;
  if (S.lastShowT) { const g = now - S.lastShowT; if (g > S.maxGap) S.maxGap = g; }
  S.lastShowT = now;
  if (REC.show.length < RECMAX) REC.show.push([Math.round(now), 0, 1, +dm.toFixed(1)]);
}
function panel3d() {
  const now = performance.now(), dt = (now - secT) / 1000; secT = now;
  const d = (k) => S[k] - (P0[k] || 0), draws = d('draws') || 1;
  panel.textContent = `сборка ${BUILD} · без камеры\n` +
    `показ ${(draws / dt).toFixed(1)} к/с (rAF ${(d('raf') / dt).toFixed(0)}, рисование ${(d('drawMs') / draws).toFixed(1)} мс), пауза max ${S.maxGap.toFixed(0)} мс\n` +
    `расстояние ${ORB.dist.toFixed(2)} · Земля ${TEX ? (R.tex.day ? R.tex.info : 'грузится…') : 'простая'} · спутники ${SATINFO.text}, время ×${SPEED}${SATINFO.check ? '\n' + SATINFO.check : ''} · запись ${REC.show.length} · ошибок ${S.errs}`;
  Object.assign(P0, S); S.maxGap = 0;
}

// ---------- запись ----------
function recordJSON() {
  const set = track && track.getSettings ? track.getSettings() : {};
  return JSON.stringify({ build: BUILD, engine: 'lab', cap: CAP, fmt: S.fmt, opt: { ...VOPT, sopt: SOPT, lights: R && R.opt ? R.opt.lights : null, rsq: RSQ, rsKey: RSI.key, rsInit: RSI.init, exp: EXP, tex: TEX, sats: SATS, speed: SPEED, satinfo: SATINFO.text }, gpu: gpuName(), caps: CAPS, camNow: track && track.getSettings ? track.getSettings() : null, ua: navigator.userAgent, at: new Date().toISOString(),
    cam: [vw, vh], f: f0, fov: vw ? +fovOf(f0, vw, vh).toFixed(2) : FOV0, expo: EXPO.res, fcal: { src: FI.src, q: FOVQ || FCALQ || null, init: FI.init, ch: FI.ch, ev: FI.F ? FI.F.st.events : [] }, camSettings: { w: set.width, h: set.height, fps: set.frameRate, req: [CAMW, CAMH, CAMFPS] },
    screen: [innerWidth, innerHeight, devicePixelRatio], cores: navigator.hardwareConcurrency, mem: navigator.deviceMemory, logs: LOGS,
    mode: MODE3D ? '3d' : 'ar', raw: { frames: REC.frames, det: REC.det, show: REC.show, sel: REC.sel, o: [], m: [] } });
}
async function shareFile(name, blob, type) {
  const file = new File([blob], name, { type });
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; } } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
}
async function saveRecord() {
  const name = `lab-${BUILD}-${new Date().toISOString().slice(5, 19).replace(/[:T]/g, '-')}.json`;
  await shareFile(name, new Blob([recordJSON()], { type: 'application/json' }), 'application/json');
}
function clearRecord() { REC.frames.length = 0; REC.det.length = 0; REC.show.length = 0; REC.sel.length = 0; log('запись очищена'); }
// видео с камеры (для разбора кадров у себя): 10 с
async function recordVideo(btn) {
  if (!window.MediaRecorder) { log('MediaRecorder недоступен'); return; }
  const types = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(new MediaStream([track]), { mimeType: mime, videoBitsPerSecond: 6e6 });
  const chunks = []; rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const startT = performance.now(), mark = REC.frames.length;
  rec.start();
  btn.disabled = true; let left = 10;
  const iv = setInterval(() => { btn.textContent = `Видео… ${--left}`; }, 1000);
  await new Promise((r) => setTimeout(r, 10000));
  await new Promise((r) => { rec.onstop = r; rec.stop(); });
  clearInterval(iv); btn.disabled = false; btn.textContent = 'Видео 10 с';
  log('видео', mime, 'начато', startT.toFixed(0), 'кадр записи', mark);
  const ext = mime.includes('mp4') ? 'mp4' : 'webm';
  await shareFile(`lab-${BUILD}-video.${ext}`, new Blob(chunks, { type: mime || 'video/webm' }), mime || 'video/webm');
}

// ---------- запуск ----------
// Сцена, спутники и текстуры грузятся сразу при открытии страницы (строка «Загружено N из M»), камера — по кнопке.
const DEV = Q.get('dev') === '1';
if (DEV) document.body.classList.add('dev');
const UI = createUI({ onView });
if (Q.get('speed')) UI.view.speed = +Q.get('speed');
SPEED = UI.view.speed;
function applyView() {
  if (R.sats && R.sats.setView) R.sats.setView({ small: UI.view.small, context: UI.view.context });
  if (R.places) R.places.visible = UI.view.poi;
  if (CARD) CARD.checkHidden();
}
function onView(v, key) {
  if (key === 'speed') { setSpeed(v.speed); log('скорость времени ×' + v.speed); }
  else if (key === 'now') { CLK.t0 = Date.now(); CLK.w0 = performance.now(); log('время сцены — текущее'); }
  else if (key === 'mode') reloadMode(MODE3D ? null : '3d');
  else { applyView(); log('вид:', JSON.stringify(v)); }
}
// легенда: виды точек на Земле (только те, что есть в списке) и группы спутников
let satGroups = {};
function legend() {
  const P = R.places, used = P ? new Set(P.points.map((q) => q.type)) : new Set();
  UI.setLegend([...(P ? Object.entries(P.types).filter(([k]) => used.has(k)).map(([, t]) => [t.label, t.color]) : []),
    ...Object.values(satGroups).filter((g) => g.label).map((g) => [g.label, g.color])]);
}
function afterSats(groups) {
  applyView();
  if (R.sats) UI.setCounts({ small: R.sats.nSmall || 0, cube: R.sats.nCube || 0 });
  satGroups = groups; legend();
}
// точки на Земле: data/poi.json лаборатории (основной список), иначе — список основного проекта; ?poidata=адрес — свой
async function loadPOI() {
  const urls = Q.get('poidata') ? [Q.get('poidata')] : ['data/poi.json', '../ar-earth/data/poi.json'];
  try {
    for (const u of urls) {
      try {
        const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) continue;
        const d = await r.json();
        R.places.setData(d); legend();
        const by = {}; for (const q of R.places.points) by[q.type] = (by[q.type] || 0) + 1;
        log('точки на Земле:', u, R.places.n, 'шт.', JSON.stringify(by));
        return;
      } catch (e) { log('точки на Земле: не взял', u, e.message); }
    }
    log('точки на Земле: poi.json не найден — без точек');
  } finally { UI.loaded(); }
}
UI.canFreeze = () => visible;
UI.onFreeze = (on) => {
  log(on ? 'заморожено' : 'продолжаю');
  if (!on) { T.reset(); roiNext = null; busy = false; }          // после паузы поза набирается заново, а не тянется со старой
};
function onOrient() {
  const land = matchMedia('(orientation: landscape) and (max-height: 600px)').matches;
  if (land === paused) return;
  paused = land; log(land ? 'экран горизонтально — пауза' : 'экран вертикально — продолжаю');
  if (!land) { T.reset(); roiNext = null; busy = false; }
}
addEventListener('resize', () => setTimeout(onOrient, 250));

let texErr = null, SATLIST = [];
function prepare() {
  R = createRenderer(canvas, { maxDpr: +Q.get('dpr') || 2, halo: Q.get('halo') !== '0', frame: Q.get('frame') ? Q.get('frame') !== '0' : DEV, clock, places: Q.get('places') !== '0', ...(Q.get('lights') ? { lights: +Q.get('lights') } : {}) });
  CARD = createCard({ R, canvas, clock, log, rec: REC.sel, speed: () => SPEED });
  window.LAB = { R, CARD, UI, CARD_list: () => SATLIST };                                                            // для проверок из консоли
  if (R.places) { UI.expect(1); loadPOI(); } else log('точки на Земле: выключены');
  if (TEX) {
    UI.expect(3);
    R.loadEarth(`tex/`, TEX >= 4096 ? 4096 : TEX >= 2048 ? 2048 : 1024, log, TEXV, () => UI.loaded()).then(() => log('текстуры Земли', R.tex.info, `(${R.tex.kb} КБ) за`, R.tex.ms.toFixed(0), 'мс, передача в видеокарту (самая долгая)', R.tex.up.toFixed(0), 'мс; предел', R.tex.maxSize, R.tex.hp ? 'highp есть' : 'highp НЕТ'))
      .catch((e) => {
        S.errs++; texErr = e; log('текстуры не загрузились:', e.message || e);
        UI.showError('Не найдены текстуры Земли.<br>Папка <b>tex</b> должна лежать рядом с index.html.');
      });
  }
  if (SATS !== 0) { UI.expect(2); loadSats().catch((e) => { S.errs++; log('спутники:', e.message || e); }); }
}

async function start() {
  UI.starting();
  try {
    worker = new Worker(`js/worker.js?v=${BUILD}`, { type: 'module' });
    worker.onmessage = (e) => onResult(e.data);
    worker.onerror = (e) => { S.errs++; log('ошибка потока:', e.message || e); };
    try { await openCamera(); } catch (e) { e.cam = true; throw e; }
    if (CAP === 'vf' && !('MediaStreamTrackProcessor' in window)) { log('MediaStreamTrackProcessor нет — беру картинку'); CAP = 'bitmap'; }
    if (CAP === 'vf') { readFrames().catch((e) => { S.errs++; log('чтение кадров:', e.message); }); }
    else startBitmap();
    UI.started(); onOrient();
    log('камера включена');
    requestAnimationFrame(loop);
    setInterval(panelTick, 1000);
    try { await navigator.wakeLock?.request('screen'); } catch (e) { /* не страшно */ }
  } catch (e) {
    S.errs++; log('ошибка запуска:', e.name || '', e.message || e);
    if (worker) { worker.terminate(); worker = null; }
    const denied = e.cam && (e.name === 'NotAllowedError' || e.name === 'SecurityError' || e.name === 'NotFoundError' || e.name === 'OverconstrainedError' || !navigator.mediaDevices);
    UI.showError(denied || (e.cam && e.name === 'TypeError')
      ? `Нет доступа к камере.<br>Разрешите доступ (${/iPhone|iPad|iPod/.test(navigator.userAgent) ? '«Настройки → Safari → Камера»' : 'значок слева от адреса сайта → «Камера»'}) и нажмите «Попробовать снова» — или смотрите без камеры.`
      : `Что-то пошло не так.<br><small>${String(e.message || e).replace(/[<&]/g, '')}</small>`);
    panel.textContent = `сборка ${BUILD}\nОшибка запуска: ${e.message}\n` + LOGS.join('\n');
  }
}
async function start3d() {
  MODE3D = true;
  UI.starting(false);
  // начальный вид — на освещённую сторону, чуть сбоку от полудня, чтобы был виден терминатор (как дневная Земля в оригинале)
  const su = sunECI(clock().t);
  ORB = createOrbit3D(canvas, R.earthFrame(), { yaw: Math.atan2(su[1], su[0]) - 0.5 });
  UI.started(false); window.LAB.ORB = ORB;
  log('режим без камеры');
  requestAnimationFrame(loop3d);
  setInterval(panelTick, 1000);
}
UI.startBtn.onclick = start;
UI.btn3d.style.display = '';
UI.btn3d.onclick = start3d;
$('save').onclick = saveRecord;
$('clear').onclick = clearRecord;
$('vid').onclick = () => recordVideo($('vid'));
$('hide').onclick = () => { panel.classList.toggle('off'); };
panel.textContent = `сборка ${BUILD}\nНажмите «Включить камеру» и наведите камеру на лист с метками.`;
try { prepare(); } catch (e) {
  S.errs++; log('подготовка:', e.message || e);
  UI.showError(`Что-то пошло не так.<br><small>${String(e.message || e).replace(/[<&]/g, '')}</small>`);
}
if (Q.get('mode') === '3d' && R) start3d();                     // ссылка сразу в режим без камеры (как в оригинале)
