// Угол обзора камеры — по самой метке.
// Код раньше принимал 66° по длинной стороне для всех камер. У части телефонов камера шире
// (на одном Android ≈89°), и тогда вблизи Земля рисуется меньше нужного и «проваливается назад».
//
// Как меряем. Лист — плоскость с известной формой. Гомография H (лист → кадр) с известным центром кадра
// даёт два уравнения на одну неизвестную 1/f² (метод Чжана, упрощённый до одного параметра).
// Каждый годный кадр — своя оценка f, итог — медиана.
//
// Годный кадр: видно ≥ 6 меток, лист ≥ 120 px, наклон к листу ≥ 20° (без наклона f не определяется).
//
// Чем крупнее лист в кадре (ширина листа / фокус), тем сильнее перспектива и тем точнее оценка. На средних расстояниях
// оценка у обычных камер смещена вниз на 2–6 % («дурной», iPhone: 473–487 вместо ~493), а вблизи сходится (489–505).
// Ошибка же вредна как раз вблизи: у iPhone фокус 477 вместо ~495 давал Землю в 1,05 раза больше при листе 450–550 px
// и в 1,23 раза при листе 750+ px — сцена «подпрыгивала к камере» (0.39).
// Поэтому два набора кадров:
//   средний (лист ≥ 0,4 фокуса, ≈ 23°): решение в точках 90 / 300 / 900, только если отличие > 8 % —
//     этого хватает для широких камер (+13…+35 %), а смещение обычных (до 6 %) сюда не проходит;
//   ближний (лист ≥ 0,8 фокуса, ≈ 44°): точки 60 / 200 / 600, отличие > 4 %. После первого решения по ближнему
//     средний больше не используется.
// Решение принимается, только если оценки согласны (межквартильный разброс < 10 %) и угол в пределах 50…100°.
// Скользящее окно не взято: на записях оно «дышало» на ±10 %.

export function createFocal({ W, H, f }) {
  const cx = (W - 1) / 2, cy = (H - 1) / 2, L = Math.max(W, H) / 2;
  const fMin = L / Math.tan(50 * Math.PI / 180), fMax = L / Math.tan(25 * Math.PI / 180);   // 100° … 50°
  const pools = {
    mid: { k: 0.4, steps: [90, 300, 900], thr: 0.08, est: [], step: 0 },
    near: { k: 0.8, steps: [60, 200, 600], thr: 0.04, est: [], step: 0 },
  };
  let cur = f, nearUsed = false;
  const st = { n: 0, nNear: 0, last: null, done: false, events: [] };

  function decide(name) {
    const P = pools[name], N = P.steps[P.step++];
    const s = P.est.slice(0, N).sort((u, v) => u - v);
    const med = s[N >> 1], iqr = (s[Math.floor(N * 0.75)] - s[Math.floor(N * 0.25)]) / med;
    const sane = iqr < 0.10 && med >= fMin && med <= fMax;
    const apply = sane && Math.abs(med / cur - 1) > P.thr;
    if (apply) cur = med;
    if (name === 'near' && sane) nearUsed = true;
    if (pools.near.step >= pools.near.steps.length) st.done = true;
    const r = { pool: name, n: N, med, iqr, sane, apply, f: cur };
    st.last = r; st.events.push({ pool: name, n: N, med: +med.toFixed(1), iqr: +iqr.toFixed(3), sane, apply });
    return r;
  }

  // H (9 чисел), tags, R (поза, 9 чисел). Возвращает { f, med, iqr, n, pool, apply } в точках решения, иначе null.
  function add(h, tags, R) {
    if (st.done || !h || !R || (tags || 0) < 6) return null;
    const tilt = Math.acos(Math.min(1, Math.abs(R[8]))) * 180 / Math.PI;
    if (tilt < 20) return null;
    const p = (x, y) => { const z = h[6] * x + h[7] * y + h[8]; return [(h[0] * x + h[1] * y + h[2]) / z, (h[3] * x + h[4] * y + h[5]) / z]; };
    const c = [p(0, 0), p(1, 0), p(1, 1), p(0, 1)];
    const w = Math.max(Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]), Math.hypot(c[2][0] - c[3][0], c[2][1] - c[3][1]));
    if (w < 120) return null;
    // перенос начала координат в центр кадра: N = [[1,0,-cx],[0,1,-cy],[0,0,1]] · H; берём два первых столбца
    const col = (k) => [h[k] - cx * h[6 + k], h[3 + k] - cy * h[6 + k], h[6 + k]];
    const h1 = col(0), h2 = col(1);
    const a0 = h1[0] * h2[0] + h1[1] * h2[1], a1 = h1[0] * h1[0] + h1[1] * h1[1] - h2[0] * h2[0] - h2[1] * h2[1];
    const c0 = h1[2] * h2[2], c1 = h1[2] * h1[2] - h2[2] * h2[2];
    const x = -(a0 * c0 + a1 * c1) / (a0 * a0 + a1 * a1);
    if (!(x > 0)) return null;
    const fi = 1 / Math.sqrt(x), k = w / fi;
    let r = null;
    if (k >= pools.near.k) {
      const P = pools.near; P.est.push(fi); st.nNear = P.est.length;
      if (P.step < P.steps.length && P.est.length >= P.steps[P.step]) r = decide('near');
    }
    if (!r && k >= pools.mid.k && !nearUsed) {
      const P = pools.mid; P.est.push(fi); st.n = P.est.length;
      if (P.step < P.steps.length && P.est.length >= P.steps[P.step]) r = decide('mid');
    }
    return r;
  }
  return { add, st, get f() { return cur; } };
}

export const fovOf = (f, W, H) => 2 * Math.atan(Math.max(W, H) / 2 / f) * 180 / Math.PI;
