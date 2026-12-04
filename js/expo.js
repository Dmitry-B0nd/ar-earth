// Ручная выдержка с подбором светочувствительности по яркости кадра.
//
// Зачем. Короткая выдержка (8 мс) убирает смаз, но кадр темнеет. Обычно мы знаем, какую выдержку и ISO держала
// автоматика камеры, и поднимаем ISO во столько же раз, во сколько укоротили выдержку (так было и раньше).
// Но часть камер свою выдержку не сообщает (Redmi Note 11 Pro 4G, телефон на Mali-G615: «была 0»). Тогда ISO
// оставался 100, кадр выходил в 4–6 раз темнее, и в тусклом свете метка не находилась (04.12.2026).
//
// Что делаем для таких камер: меряем яркость кадра при автоматике (Y0), ставим 8 мс и ISO «на глаз», меряем
// яркость снова и подправляем ISO, пока кадр не станет примерно таким же светлым, как при автоматике.
// Если ISO не хватает (или камера его не меняет) — удлиняем выдержку до 16,7 мс. Если и так заметно темнее
// автоматики — возвращаем автоматику: смаз при резких движениях лучше, чем метка, которую не видно.
// Камеры, которые свою выдержку сообщают, идут по старому пути без изменений.
//
// hooks: apply(adv) → Promise<settings>; lum(n) → Promise<медиана яркости n кадров (0…255) или null>;
//        wait(ms); log(...)
export async function tuneExposure({ E, caps, st0, hooks }) {
  const { apply, lum, wait, log } = hooks;
  const isoMin = caps.iso ? caps.iso.min : 0, isoMax = caps.iso ? caps.iso.max : 0;
  const clampIso = (v) => Math.round(Math.min(isoMax, Math.max(isoMin, v)));
  const e0 = st0.exposureTime, i0 = st0.iso;

  // старый путь: автоматика сказала, сколько держала
  if (e0 && i0) {
    const adv = { exposureMode: 'manual', exposureTime: E };
    if (caps.iso) adv.iso = clampIso(i0 * e0 / E);
    const st = await apply(adv);
    log('выдержка: была', e0, 'iso', i0, '→ просили', E, 'iso', adv.iso, '→ стоит', st.exposureMode, st.exposureTime, 'iso', st.iso);
    return { mode: 'по автоматике', E, iso: adv.iso };
  }

  // новый путь: автоматика не сказала — подбираем по яркости
  const Y0 = await lum(8);
  if (!(Y0 > 0)) {                       // яркость измерить не вышло — не рискуем
    log('выдержка: камера не сообщает свою, яркость кадра измерить не вышло — оставляю автоматику');
    return { mode: 'авто', why: 'нет яркости' };
  }
  const T = Y0, ok = (y) => y >= 0.8 * T && y <= 1.3 * T;
  let iso = caps.iso ? clampIso((i0 || 100) * 4) : undefined, e = E, Y = 0, isoWorks = !!caps.iso;
  const set = async () => {
    const adv = { exposureMode: 'manual', exposureTime: e }; if (isoWorks) adv.iso = iso;
    const st = await apply(adv); await wait(300); Y = await lum(6);
    return st;
  };
  log(`выдержка: камера не сообщает свою (была ${e0} iso ${i0}) — подбираю по яркости; при автоматике яркость ${Y0.toFixed(0)}`);
  await set();
  log(`  ${(e / 10).toFixed(1)} мс iso ${iso ?? '—'} → яркость ${Y.toFixed(0)}`);
  // 1) ISO: яркость примерно как степень 1/2,2 от света → множитель (T/Y)^2,2, не больше чем в 4 раза за шаг
  for (let k = 0; k < 4 && isoWorks && !ok(Y); k++) {
    const want = clampIso(iso * Math.min(4, Math.max(0.25, Math.pow(T / Math.max(Y, 1), 2.2))));
    if (want === iso) break;            // упёрлись в предел ISO
    const y0 = Y, up = want / iso; iso = want; await set();
    log(`  ${(e / 10).toFixed(1)} мс iso ${iso} → яркость ${Y.toFixed(0)}`);
    // настройкам камеры не верим (бывают устаревшие) — смотрим на сам кадр: ISO подняли в 1,5+ раза, а светлее не стало
    if (up >= 1.5 && Y < y0 * 1.1) { isoWorks = false; log('  ISO на яркость не влияет — дальше только выдержкой'); }
  }
  // 2) не хватило ISO — удлиняем выдержку, но не дольше 16,7 мс
  if (Y < 0.8 * T) {
    const want = Math.min(167, Math.round(e * Math.min(4, Math.pow(T / Math.max(Y, 1), 2.2))));
    if (want > e) { e = want; await set(); log(`  ${(e / 10).toFixed(1)} мс iso ${isoWorks ? iso : '—'} → яркость ${Y.toFixed(0)}`); }
  }
  // 3) всё равно заметно темнее автоматики — возвращаем автоматику
  if (Y < 0.6 * T) {
    await apply({ exposureMode: 'continuous' });
    log(`выдержка: даже ${(e / 10).toFixed(1)} мс${isoWorks ? ' iso ' + iso : ''} темнее автоматики (${Y.toFixed(0)} против ${T.toFixed(0)}) — возвращаю автоматику`);
    return { mode: 'авто', why: 'темно', Y0, Y };
  }
  log(`выдержка: ${(e / 10).toFixed(1)} мс, iso ${isoWorks ? iso : 'не меняется'}, яркость ${Y.toFixed(0)} (при автоматике ${Y0.toFixed(0)})`);
  return { mode: 'по яркости', E: e, iso: isoWorks ? iso : null, Y0, Y };
}
