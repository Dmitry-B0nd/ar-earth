// Угол обзора камеры — по самой метке.
// Код раньше принимал 66° по длинной стороне для всех камер. У части телефонов камера шире
// (на одном Android ≈89°), и тогда вблизи Земля рисуется меньше нужного и «проваливается назад».
//
// Как меряем. Лист — плоскость с известной формой. Гомография H (лист → кадр) с известным центром кадра
// даёт два уравнения на одну неизвестную 1/f² (метод Чжана, упрощённый до одного параметра).
// Каждый годный кадр — своя оценка f, итог — медиана.
//
// Годный кадр: видно ≥ 6 меток, лист ≥ 120 px и не меньше 0,4 фокуса по ширине (≈23°; у камеры 66° это ≥ 200 px —
// около 2,5 ширины листа), наклон к листу ≥ 20° (без наклона f не определяется).
// Почему 0,4 фокуса (0.39): на маленьком листе перспектива слабая, и оценка смещается по-разному в разных сеансах —
// у «дурного» при листе 100–150 px она давала 460–475 вместо ~490, а на листе ≥ 200 px — 481–500.
//
// Когда решаем — только в трёх точках (90, 300, 900 годных кадров), по всем кадрам с начала сеанса,
// а не скользящим окном: окно на записях «дышало» на ±10 %.
// Решение принимается, только если оценки согласны между собой (межквартильный разброс < 10 %)
// и угол в пределах 50…100°. Первая смена — при отличии > 8 %, уточнения — > 3 %.
// Если угол уже есть в памяти для этой камеры, первую точку (90) пропускаем.
// После 900 кадров угол больше не трогаем до конца сеанса.

export function createFocal({ W, H, f, fromMemory = false }) {
  const cx = (W - 1) / 2, cy = (H - 1) / 2, L = Math.max(W, H) / 2;
  const fMin = L / Math.tan(50 * Math.PI / 180), fMax = L / Math.tan(25 * Math.PI / 180);   // 100° … 50°
  const steps = fromMemory ? [[300, 0.03], [900, 0.03]] : [[90, 0.08], [300, 0.03], [900, 0.03]];
  const est = [];
  let cur = f, step = 0;
  const st = { n: 0, last: null, done: false, events: [] };

  // det: H (9 чисел), tags, R (поза, 9 чисел). Возвращает { f, med, iqr, n, apply } в точках решения, иначе null.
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
    const fi = 1 / Math.sqrt(x);
    if (w / fi < 0.4) return null;            // лист меньше ~23° по ширине: перспектива слабая, оценка смещена
    est.push(fi); st.n = est.length;
    if (step >= steps.length || est.length < steps[step][0]) return null;
    const [N, thr] = steps[step++];
    const s = est.slice().sort((u, v) => u - v);
    const med = s[N >> 1], iqr = (s[Math.floor(N * 0.75)] - s[Math.floor(N * 0.25)]) / med;
    const sane = iqr < 0.10 && med >= fMin && med <= fMax;
    const apply = sane && Math.abs(med / cur - 1) > thr;
    if (apply) cur = med;
    if (step >= steps.length) st.done = true;
    const r = { n: N, med, iqr, sane, apply, f: cur };
    st.last = r; st.events.push({ n: N, med: +med.toFixed(1), iqr: +iqr.toFixed(3), sane, apply });
    return r;
  }
  return { add, st, get f() { return cur; } };
}

export const fovOf = (f, W, H) => 2 * Math.atan(Math.max(W, H) / 2 / f) * 180 / Math.PI;
