// Режим «без камеры»: своя простая орбитальная камера вокруг Земли (вместо OrbitControls из three.js в оригинале).
// Один палец (или мышь) — вращение, два пальца — приближение, колесо мыши — тоже. Ось Земли — вертикально на экране.
// Отдаёт позу камеры в осях листа — ту же, что дало бы зрение, поэтому сцена, выбор нажатием и карточки работают как в AR.
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => { const n = Math.hypot(v[0], v[1], v[2]); return [v[0] / n, v[1] / n, v[2] / n]; };

export function createOrbit3D(canvas, earth, o = {}) {
  const opt = { dist: 3.25, minDist: 0.9, maxDist: 7, pitch: 0.18, yaw: 0, rotSpeed: 0.6, damping: 0.08, ...o };
  const { c: C, n: N, a: A } = earth;                       // центр Земли, ось на север, направление «к 0° долготы» при spin 0
  const B = cross(N, A);
  let yaw = opt.yaw, pitch = opt.pitch, dist = opt.dist, vy = 0, vp = 0;
  const pts = new Map();
  let pinch0 = 0, dist0 = dist;

  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) { const [p, q] = [...pts.values()]; pinch0 = Math.hypot(p.x - q.x, p.y - q.y); dist0 = dist; }
    vy = vp = 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 1) {
      // как OrbitControls: полный экран по высоте — поворот на 2π × rotSpeed
      const k = 2 * Math.PI * opt.rotSpeed / canvas.clientHeight;
      vy = -dx * k; vp = dy * k;
      yaw += vy; pitch = clamp(pitch + vp, -1.5, 1.5);
    } else if (pts.size === 2 && pinch0 > 0) {
      const [a, b] = [...pts.values()];
      dist = clamp(dist0 * pinch0 / Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), opt.minDist, opt.maxDist);
    }
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch0 = 0; if (pts.size === 1) vy = vp = 0; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); dist = clamp(dist * Math.exp(e.deltaY * 0.001 * 0.8), opt.minDist, opt.maxDist); }, { passive: false });

  // поза камеры (из осей листа в оси камеры: x вправо, y вниз, z вперёд) + плавное затухание вращения
  function pose() {
    if (!pts.size && (Math.abs(vy) > 1e-5 || Math.abs(vp) > 1e-5)) {
      vy *= 1 - opt.damping * 2; vp *= 1 - opt.damping * 2;
      yaw += vy; pitch = clamp(pitch + vp, -1.5, 1.5);
    }
    const cp = Math.cos(pitch), d = [0, 1, 2].map((i) => cp * (Math.cos(yaw) * A[i] + Math.sin(yaw) * B[i]) + Math.sin(pitch) * N[i]);
    const cam = C.map((v, i) => v + dist * d[i]);
    const fwd = d.map((v) => -v), right = norm(cross(fwd, N)), down = cross(fwd, right);
    const R = [...right, ...down, ...fwd];
    const t = [0, 1, 2].map((i) => -(R[3 * i] * cam[0] + R[3 * i + 1] * cam[1] + R[3 * i + 2] * cam[2]));
    return { R, t };
  }
  return { pose, get dist() { return dist; } };
}
