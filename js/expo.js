// Ручная выдержка с проверкой яркости кадра.
//
// Зачем. Короткая выдержка (8 мс) убирает смаз, но кадр темнеет; светочувствительность (ISO) поднимаем, чтобы
// кадр остался примерно таким же светлым, как при автоматике камеры.
//
// История.
// 0.40: ISO считался только по выдержке и ISO автоматики. Redmi Note 11 Pro 4G и Mali-G615 их не сообщают
//   («была 0 iso 100») → ISO 100 → кадр в 4–6 раз темнее, в полумраке метка не находилась.
// 0.41: для таких камер ISO подбирался по яркости. На Redmi (Яндекс Браузер): первый запуск — чёрный экран,
//   закончился на 8 мс ISO 6400 (подбор, видимо, завис на следующей команде камере); при перезапуске камера
//   «сообщила» как свою выдержку 8 мс ISO 6400 — это были настройки прошлого запуска, — и пошёл старый путь без
//   проверки: яркость кадра ≈ 10 из 255, шум, при рывке метка терялась на 2,5 с.
// 0.42:
//   — сначала явно возвращаем автоматику и ждём, и только потом читаем её настройки и меряем яркость (Y0);
//   — сообщённые настройки — только первая догадка; яркость проверяется всегда;
//   — каждая команда камере — не дольше 1,5 с, весь подбор — не дольше 7 с; не ответила — оставляем как есть;
//   — в полутьме сначала ISO до 1600, потом выдержка до 16,7 мс, и только потом ISO выше (меньше шума вблизи);
//   — всё равно заметно темнее автоматики — возвращаем автоматику.
//
// hooks: apply(adv) → Promise<settings>; lum(n) → Promise<медиана яркости n кадров (0…255) или null>;
//        wait(ms); log(...); now() → мс
export async function tuneExposure({ E, caps, hooks, settle = 1200 }) {
  const { lum, wait, log } = hooks, now = hooks.now || (() => Date.now());
  const t0 = now(), BUDGET = 7000, CMD = 1500;
  const isoMin = caps.iso ? caps.iso.min : 0, isoMax = caps.iso ? caps.iso.max : 0;
  const clampIso = (v, hi = isoMax) => Math.round(Math.min(hi, Math.max(isoMin, v)));
  let timedOut = false;
  const apply = (adv) => Promise.race([hooks.apply(adv), new Promise((r) => setTimeout(() => r(null), CMD))])
    .then((st) => { if (!st) timedOut = true; return st; });
  const toAuto = async (why) => { await apply({ exposureMode: 'continuous' }); log('выдержка:', why, '— возвращаю автоматику'); return { mode: 'авто', why }; };

  // 1) автоматика: вернуть явно (камера могла остаться в ручном режиме с прошлого запуска), дать ей выставить свет
  await apply({ exposureMode: 'continuous' });
  await wait(settle);
  const st0 = (await hooks.apply({})) || {};               // пустая команда — просто прочитать текущие настройки
  const Y0 = await lum(8);
  if (!(Y0 > 0)) return toAuto('яркость кадра измерить не вышло');
  const e0 = st0.exposureTime, i0 = st0.iso;
  const sane = e0 > 0 && i0 > 0 && e0 !== E;               // ровно наша же выдержка — подозрительно: старые настройки
  // первая догадка: по автоматике (если ей верим) или «в 4 раза выше», но не выше 1600 — дальше решит яркость
  let iso = caps.iso ? clampIso(sane ? i0 * e0 / E : (i0 || 100) * 4, Math.max(1600, isoMin)) : undefined;
  let e = E, Y = 0, isoWorks = !!caps.iso;
  log(`выдержка: автоматика ${sane ? `${e0} iso ${i0}` : `не сообщает свою (${e0} iso ${i0})`}, яркость ${Y0.toFixed(0)}`);
  const T = Y0, ok = (y) => y >= 0.8 * T && y <= 1.3 * T;
  const set = async () => {
    const adv = { exposureMode: 'manual', exposureTime: e }; if (isoWorks) adv.iso = iso;
    const st = await apply(adv); if (!st) return false;
    await wait(300); Y = (await lum(6)) || 0;
    log(`  ${(e / 10).toFixed(1)} мс iso ${isoWorks ? iso : '—'} → яркость ${Y.toFixed(0)}`);
    return true;
  };
  const late = () => timedOut || now() - t0 > BUDGET;
  const isoStep = async (cap) => {           // поднять/опустить ISO к цели, не выше cap
    for (let k = 0; k < 4 && isoWorks && !ok(Y) && !late(); k++) {
      const want = clampIso(iso * Math.min(4, Math.max(0.25, Math.pow(T / Math.max(Y, 1), 2.2))), Math.max(cap, isoMin));
      if (want === iso) break;
      const y0 = Y, up = want / iso; iso = want;
      if (!(await set())) return;
      // настройкам камеры не верим — смотрим на кадр: ISO подняли в 1,5+ раза, а светлее не стало
      if (up >= 1.5 && Y < y0 * 1.1) { isoWorks = false; log('  ISO на яркость не влияет — дальше только выдержкой'); }
    }
  };

  if (!(await set())) return toAuto('камера не ответила');
  await isoStep(1600);                                       // 2) ISO до 1600
  if (Y < 0.8 * T && !late()) {                              // 3) выдержка до 16,7 мс
    const want = Math.min(167, Math.round(e * Math.min(4, Math.pow(T / Math.max(Y, 1), 2.2))));
    if (want > e) { e = want; if (!(await set())) return toAuto('камера не ответила'); }
  }
  if (Y < 0.8 * T && !late()) await isoStep(isoMax);          // 4) ISO выше 1600
  if (timedOut) return toAuto('камера не ответила');
  if (Y < 0.6 * T) return toAuto(`даже ${(e / 10).toFixed(1)} мс${isoWorks ? ' iso ' + iso : ''} темнее автоматики (${Y.toFixed(0)} против ${T.toFixed(0)})`);
  log(`выдержка: ${(e / 10).toFixed(1)} мс, iso ${isoWorks ? iso : 'не меняется'}, яркость ${Y.toFixed(0)} (при автоматике ${Y0.toFixed(0)})${late() ? ', время подбора вышло' : ''}`);
  return { mode: sane ? 'по автоматике + проверка' : 'по яркости', E: e, iso: isoWorks ? iso : null, Y0: Math.round(Y0), Y: Math.round(Y) };
}
