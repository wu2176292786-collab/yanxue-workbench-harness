(() => {
  const $ = (selector) => document.querySelector(selector);
  const filters = $("#filters");
  if (filters) {
    const rows = document.querySelectorAll("tr[data-source]");
    if (rows.length) filters.hidden = false;
    for (const button of filters.children)
      button.onclick = () => {
        for (const item of filters.children) item.setAttribute("aria-pressed", String(item === button));
        let shown = 0;
        for (const row of rows) {
          row.hidden = Boolean(button.dataset.filter && row.dataset.source !== button.dataset.filter);
          if (!row.hidden) shown++;
        }
        $("#empty").hidden = shown > 0;
      };
  }
  document.addEventListener("click", (e) => {
    for (const d of document.querySelectorAll(".user-menu[open],.guide[open]"))
      if (!d.contains(e.target)) d.open = false;
  });

  const reduced = matchMedia("(prefers-reduced-motion:reduce)"),
    home = $(".area"),
    veil = $("#veil"),
    canvas = $("#sky"),
    skip = $("#skip");
  const scene = new Image();

  const ctx = canvas.getContext("2d"),
    { sin, cos, PI, min, max, pow } = Math;
  const clamp = (x) => min(1, max(0, x)),
    span = (v, a, b) => clamp((v - a) / (b - a)),
    smooth = (x) => x * x * (3 - 2 * x),
    ramp = (v, a, b) => smooth(span(v, a, b)),
    mix = (a, b, t) => a + (b - a) * t;
  const random = (k) => {
    let x = sin(k * 23.897 + 3) * 5149.259;
    return x - Math.floor(x);
  };
  const ink = "#14201f",
    dark = "#101817",
    pine = "#30473f",
    bronze = "#b38a56",
    light = "#d6bb86";
  function path(d, color, w = 0) {
    const p = typeof d === "string" ? new Path2D(d) : d;
    if (w) {
      ctx.lineWidth = w;
      ctx.strokeStyle = color;
      ctx.stroke(p);
    } else {
      ctx.fillStyle = color;
      ctx.fill(p);
    }
  }
  function dot(x, y, a, b, col, angle = 0) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(x, y, max(a, 0.01), max(0.01, b), angle, 0, 2 * PI);
    ctx.fill();
  }
  function line(x, y, X, Y, color, w) {
    ctx.lineWidth = w;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(X, Y);
    ctx.stroke();
  }
  function limb(x, y, X, Y, a, b, col) {
    const angle = Math.atan2(Y - y, X - x),
      dx = sin(angle),
      dy = -cos(angle);
    let p = new Path2D();
    p.moveTo(x + dx * a, y + dy * a);
    p.lineTo(X + dx * b, Y + dy * b);
    p.lineTo(X - dx * b, Y - dy * b);
    p.lineTo(x - dx * a, y - dy * a);
    p.closePath();
    path(p, col);
    dot(X, Y, b, b, col);
    line(x + dx * a * 0.8, y + dy * a * 0.8, X + dx * b * 0.8, Y + dy * b * 0.8, "#acb9a570", 2);
  }
  // Each strip is drawn between two contour curves. At each distance along it,
  // the wind samples an earlier phase, so free ends move later than the shoulders.
  function fabric(curve, width, palette, folds) {
    let pts = [];
    for (let i = 0; i <= 38; i++) {
      const u = i / 38,
        [x, y] = curve(u);
      pts.push({ x, y, w: width(u) });
    }
    function band(low, high, col) {
      let p = new Path2D();
      for (let i = 0; i <= 38; i++) {
        let a = pts[i];
        p.lineTo(a.x, a.y + low(i / 38) * a.w);
      }
      for (let i = 38; i >= 0; i--) {
        let a = pts[i];
        p.lineTo(a.x, a.y + high(i / 38) * a.w);
      }
      p.closePath();
      path(p, col);
    }
    band(
      () => -1,
      () => 1,
      palette[0],
    );
    for (let k = 0; k < folds; k++) {
      let base = -0.97 + (1.88 * k) / folds;
      let f = (u) => base + sin(u * 6 + k * 3) * 0.12;
      band(
        f,
        (u) => f(u) + (0.4 + 0.6 * sin(u * PI)) * (1.65 / folds) * (0.5 + 0.5 * sin(k + u * 5)),
        palette[1 + (k % (palette.length - 1))],
      );
    }
  }
  function rider(x, y, scale, t, f, q, fal, second) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.translate(-10 * q, 59 * q);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const time = t * 8,
      lean = 0.03 + 0.46 * q + (0.72 - 0.47 * fal) * f;
    for (let k of [-1, 1]) {
      const front = k === 1;
      let kneeX = front ? 49 + 54 * q + 57 * f : -40 + 29 * q - 56 * f;
      let kneeY = front ? 90 - 60 * q - 116 * f : 88 - 30 * q - 49 * f;
      let ankleX = front ? 45 - 20 * f : -47 - 134 * f;
      let ankleY = front ? 188 - 59 * q - 123 * f : 191 - 59 * q - 118 * f;
      limb(k * 17, 0, kneeX, kneeY, 38, 28, front ? "#263430" : ink);
      limb(kneeX, kneeY, ankleX, ankleY, 25, 13, dark);
      ctx.save();
      ctx.translate(ankleX, ankleY);
      ctx.rotate(f * (front ? 0.72 : 1.03));
      path("M-14 -12L12 -16Q11 3 41 4Q45 12 31 15L-16 15Z", "#202421");
      path("M-15 13Q17 17 40 10M-13 -3L12 -13M-12 -12L14 -5", "#927653", 2);
      ctx.restore();
    }
    ctx.save();
    ctx.rotate(lean);
    // Far sleeve extends to balance the second leap.
    ctx.save();
    ctx.translate(-11, -125);
    ctx.rotate(-0.06 - f * (1.15 + 0.34 * second));
    path("M-20 -4Q-3 -34 17 -10L25 41L41 94L4 107L-33 96L-15 77Z", ink);
    path("M-7 14L12 36L24 86L-8 92L6 61Z", pine);
    limb(21, 83, 35, 127, 13, 9, dark);
    dot(36, 134, 9, 13, "#b99a73");
    ctx.restore();
    path("M-48 -125Q-32 -168 24 -150L49 -106L34 -45L42 7L-44 15L-59 -92Z", dark);
    path("M-50 -125Q-24 -163 20 -145L-9 -122L-32 -61L-14 -25L-51 -53Z", pine);
    path("M-33 -122L15 -144L-22 -97L-47 -47Z", "#677669");
    path("M-43 -28L36 -39L39 -20L-44 -9Z", "#483c2c");
    path("M-40 -27L36 -38M-43 -14L36 -24", bronze, 2);
    ctx.restore();
    // The split hem opens over the bent knee.
    ctx.save();
    ctx.rotate(0.58 * f + 0.15 * q);
    ctx.scale(1, 1 - 0.34 * q);
    path(
      "M-42 -32C-56 41 -113 107 -170 137L-118 136L-140 157Q-62 157 -36 133L-51 162Q-13 168 10 134L23 152L58 110L33 -35Z",
      ink,
    );
    path("M-32 -15Q-36 94 -125 143Q-34 129 -5 56Q-13 120 -33 159Q13 134 19 74L22 138L43 117L23 9Z", "#47574f");
    path("M-13 142Q-4 121 15 39L12 130L27 144L3 139Z", "#a9997a");
    ctx.restore();
    // A travelling cloak with three independent tails and dry-brush threads.
    for (let j = 0; j < 3; j++) {
      let X = -26 + sin(lean) * (130 - j * 21),
        Y = -(131 - j * 17) * cos(lean);
      const L = 270 - j * 30 + f * (69 + j * 21);
      const lift = (161 + j * 53) * (1 - 0.24 * q) - f * (129 + j * 39 + 32 * fal);
      const lineAt = (u) => [
        X - L * u + 34 * sin(PI * u),
        Y + lift * (1 - (1 - u) ** 1.8) + u * (16 + j * 3) * sin(9 * u - time - j) + 21 * sin(u * PI * 1.6),
      ];
      fabric(
        lineAt,
        (u) => (29 + j * 4 + 36 * sin(PI * u)) * (1 - u ** 5),
        [j === 1 ? "#14201e" : "#202e2a", pine, dark, "#53655f", "#374846", "#829084", ink],
        12,
      );
      for (let h = 0; h < 7; h++) {
        let a = new Path2D();
        for (let m = 16; m < 40 + (h % 3); m++) {
          let u = m / 38,
            [x, y] = lineAt(u);
          a.lineTo(x, y + (h - 3) * (1 - u + 0.08) * 28);
        }
        path(a, h % 3 ? "#11242195" : "#e6d6ae99", h % 2 ? 1 : 2);
      }
    }
    // Near hand retains the sword. Both pivot at the shoulder.
    ctx.save();
    ctx.rotate(lean);
    ctx.translate(23, -127);
    ctx.rotate(-0.08 + 0.61 * f + 0.28 * q);
    path("M-30 0Q0 -44 21 1L29 58L18 89L-11 103L-41 81L-31 61Z", "#1a2827");
    path("M-27 11Q-13 -35 15 -2L21 55L6 72L15 48L-26 87L-35 72Z", "#415754");
    path("M-27 13Q-21 -21 6 -11M-21 82L7 50L-15 85M-29 87L9 84", "#919c8d", 2);
    limb(0, 82, 16, 133, 16, 11, dark);
    for (let i = 0; i < 4; i++) line(-13 + 4 * i, 101 + 9 * i, 13 + 4 * i, 90 + 9 * i, bronze, 2);
    ctx.translate(18, 137);
    ctx.rotate(0.48 - 0.35 * f + 0.28 * fal * f);
    path("M-7 -78L7 -78L10 185L-9 185Z", dark);
    path("M-6 11L-4 182L6 182L6 11Z", "#725739");
    path("M-9 16L-8 182L8 182L9 16M-8 -76L8 -76M-17 -15L16 -15", light, 3);
    for (let i = 0; i < 13; i++) path("M-6 " + (i * 12 + 17) + "l11 6 -11 6", light, 1.4);
    dot(0, 0, 12, 13, "#be976b");
    ctx.restore();
    // Hair, scarf and straw hat.
    ctx.save();
    ctx.rotate(lean);
    ctx.translate(-2, -150);
    ctx.rotate(-0.66 * lean);
    path("M-31 -36L25 -39L24 -16L32 -8L25 -5L22 5L-21 17L-38 -5Z", dark);
    path("M20 -29L24 -14L32 -8L24 -6L22 3L15 2Z", "#aa8155");
    for (let i = 0; i < 19; i++) {
      let p = new Path2D();
      p.moveTo(-9, -22);
      p.bezierCurveTo(-38, 36, -87, -6 + sin(time + i) * 28, -116 - i * 4, 15 + 28 * sin(time + i * 0.41));
      path(p, i % 3 ? dark : pine, i % 3 === 0 ? 0.8 : 2.1);
    }
    for (let j = 0; j < 2; j++) {
      const len = 324 + j * 67 + f * 40;
      fabric(
        (u) => [
          -len * u,
          3 +
            u * (28 + j * 29 + f * (13 - 116 * fal)) +
            sin(PI * u) * 31 +
            u * (16 + 13 * j) * sin(11 * u - time * 1.46 + j),
        ],
        (u) => (9 + 4 * sin(u * 11 - time)) * (1 - u ** 4),
        ["#a52c17", "#dd5226", "#fa8150", "#631e0c"],
        4,
      );
    }
    path("M-42 3Q-3 -11 27 -1L32 13L-56 27Z", "#a83217");
    path("M-46 12Q9 -10 26 6L-16 10Z", "#df5726");
    ctx.rotate(0.02 + q * 0.06);
    path("M-71 -29L-6 -58L5 -58L69 -29Q13 -16 -71 -29Z", "#241f17");
    path("M-67 -31L-3 -58L3 -58L63 -31Q16 -25 -67 -31Z", "#a28454");
    for (let i = -15; i <= 15; i++)
      line(i / 3, -56, i * 4.35, -28 - i * i * 0.015, i % 2 ? "#493a29" : light, 1.35);
    dot(0, -57, 9, 5, "#382d1e");
    path("M-68 -30Q-3 -23 68 -30M-11 -53Q-3 -50 11 -53", bronze, 1.7);
    ctx.restore();
    ctx.restore();
  }
  const first = 0.28,
    touch = 1.36,
    launch = 1.51,
    end = 2.36,
    duration = 2.98;
  function pose(t) {
    const second = t >= touch;
    const u = second ? span(t, launch, end) : span(t, first, touch);
    const parabola = 4 * u * (1 - u);
    const x = second ? 866 + 252 * u : 410 + 456 * u;
    const y = second ? 519 - 289 * u - 119 * parabola : 606 - 87 * u - 244 * parabola;
    const size = second ? 0.256 * Math.exp(-1.39 * u) : Math.exp(-1.363 * u);
    const f = ramp(u, 0, 0.16) * (second ? 1 : 1 - ramp(u, 0.78, 1));
    const q = second ? sin(span(t, touch, launch) * PI) : ramp(t, 0.07, first) * (1 - ramp(u, 0, 0.095));
    return { x, y, size, f, q, u, second };
  }
  function wake(t, begin, finish, m) {
    if (t <= begin || t > finish + 0.56) return;
    const from = max(begin, t - 0.69),
      to = min(t, finish);
    if (to <= from) return;
    let pts = [];
    for (let i = 0; i <= 38; i++) {
      const a = mix(from, to, i / 38),
        { x, y, size, u } = pose(a);
      pts.push([
        x - (25 + 119 * ramp(u, 0, 0.25) * (1 - ramp(u, 0.77, 1))) * size,
        y + (199 - 134 * ramp(u, 0, 0.24) * (1 - ramp(u, 0.75, 1))) * size,
        size,
      ]);
    }
    const alpha = ramp(t, begin, begin + 0.17) * (1 - ramp(t, finish, finish + 0.49));
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    // The width follows brush pressure, with a feathered tail of unequal bristles.
    for (let k = 0; k < 54; k++) {
      let p = new Path2D(),
        seed = random(k + 231),
        bias = (seed - 0.5) * 75;
      let start = Math.floor(random(k + 32) * 16);
      const core = k < 13;
      for (let side of [-1, 1]) {
        for (let i = side < 0 ? start : 38; side < 0 ? i <= 38 : i >= start; i -= side) {
          let [x, y, s] = pts[i],
            u = (i - start) / (38 - start);
          let a = pts[max(0, i - 1)],
            b = pts[min(38, i + 1)],
            theta = Math.atan2(b[1] - a[1], b[0] - a[0]);
          let jitter = 5 * (random(i * k + 45) - 0.5);
          let dist = (bias + 17 * sin(i * 0.13 + seed * 5 + t * 3) + jitter) * (core ? 0.32 : 1);
          let pressure = pow(sin(PI * u), 0.83) * s;
          let size = (core ? 14 : 1.6) * (0.3 + seed) + jitter * 0.6;
          let off = dist * s * (1.09 - 0.83 * u) + side * size * pressure;
          p.lineTo(x - sin(theta) * off, y + cos(theta) * off);
        }
      }
      ctx.globalAlpha = alpha * (core ? 0.132 : 0.16 + random(89 + k) * 0.46);
      path(p, k % 17 === 0 ? "#9e4424" : k % 3 ? "#193531" : "#4e675b");
    }
    for (let i = 0; i < 280; i++) {
      const at = mix(begin, finish, random(i + 121)),
        age = t - at;
      if (age < 0 || age > 0.69) continue;
      let { x, y, size, u } = pose(at);
      const r = random(i + 34),
        j = random(i + 786);
      ctx.globalAlpha = alpha * (1 - age / 0.69) * (0.2 + j * 0.73);
      const b = (r - 0.5) * 330 * age;
      dot(
        x + (-28 - 119 * ramp(u, 0, 0.25) * (1 - ramp(u, 0.77, 1)) + b) * size,
        y + (199 - 134 * ramp(u, 0, 0.24) * (1 - ramp(u, 0.75, 1)) + b + age * age * 150) * size,
        (1 + 8 * j * j) * size,
        (1 + 5 * j * j) * size,
        i % 14 === 0 ? "#b84722" : ink,
        -0.7,
      );
    }
    ctx.restore();
  }
  function kick(t, x, y, size) {
    if (t < 0 || t > 0.6) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    for (let i = 0; i < 110; i++) {
      const a = random(i) * PI,
        v = 120 + random(i + 235) * 550,
        k = random(i + 92);
      ctx.globalAlpha = (1 - t / 0.6) * (0.25 + k * 0.74);
      const X = cos(a) * v * t - 130 * t,
        Y = -sin(a) * v * t * 0.63 + 250 * t * t;
      dot(X, Y, 1 + k ** 3 * 9, 1 + k * 3, i % 16 ? "#152925" : "#aa301b", a * -1);
      if (i % 5 === 0) line(X * 0.46, Y * 0.46, X, Y, ink, k * 2);
    }
    ctx.restore();
  }
  // Small translucent cloud stamps are reused across all frames.
  const vapor = document.createElement("canvas");
  vapor.width = 448;
  vapor.height = 192;
  const v = vapor.getContext("2d");
  for (let i = 0; i < 100; i++) {
    let x = 60 + random(i + 777) * 328,
      y = 64 + random(i + 555) * 64,
      r = 14 + random(i + 17) * 49;
    let g = v.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "#fffefa88");
    g.addColorStop(1, "#fffdf000");
    v.fillStyle = g;
    v.fillRect(x - r, y - r, r * 2, r * 2);
  }
  let W,
    H,
    left,
    topY,
    X,
    Y,
    pixel,
    active = false,
    raf,
    startAt;
  function layout() {
    const r = $(".paint").getBoundingClientRect(),
      style = getComputedStyle($(".paint"));
    W = innerWidth;
    H = innerHeight;
    pixel = min(devicePixelRatio || 1, 2, 2000 / max(W, H));
    canvas.width = Math.round(W * pixel);
    canvas.height = Math.round(H * pixel);
    X = r.width / 1672;
    Y = r.height / 941;
    if (style.backgroundSize === "cover") X = Y = max(X, Y);
    if (style.backgroundSize === "auto 100%") X = Y;
    left = ((r.width - X * 1672) * parseFloat(style.backgroundPositionX)) / 100;
    topY = r.top + ((r.height - Y * 941) * parseFloat(style.backgroundPositionY)) / 100;
  }
  function render(t) {
    const small = W <= 900;
    const fade = 1 - ramp(t, 2.43, duration);
    veil.style.opacity = fade;
    skip.style.opacity = 1 - ramp(t, 2.05, 2.33);
    const ctxAlpha = ramp(t, 0.01, 0.15);
    canvas.style.opacity = ctxAlpha;
    const cam = ramp(t, 0.24, 2.47),
      zoom = 1 + cam * (small ? 0.42 : 0.22);
    let dx = left - (left + X * 883) * (zoom - 1);
    let dy = topY - (topY + Y * 482) * (zoom - 1);
    if (small) {
      const centerX = left + X * 410;
      const travel = ramp(t, 0.17, 2.47);
      dx = mix(centerX, W * 0.65, travel) - X * zoom * (410 + 665 * travel);
      dx = min(0, max(W - X * 1672 * zoom, dx));
      dy += min(0.22 * H, 230) * ramp(t, 0.14, 1.9);
    }
    ctx.setTransform(pixel, 0, 0, pixel, 0, 0);
    ctx.fillStyle = "#f8efdd";
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate(dx, dy);
    ctx.scale(X * zoom, Y * zoom);
    ctx.drawImage(scene, 0, 0, 1672, 941);
    let hero = pose(t);
    if (small) {
      let g = ctx.createLinearGradient(0, 760, 0, 940);
      g.addColorStop(0, "#f8efdd00");
      g.addColorStop(1, "#f8efdd");
      ctx.fillStyle = g;
      ctx.fillRect(0, 759, 1672, 188);
      if (dy > 0) {
        let a = ctx.createLinearGradient(0, 0, 0, 164);
        a.addColorStop(0, "#f8efdd");
        a.addColorStop(1, "#f8efdd00");
        ctx.fillStyle = a;
        ctx.fillRect(0, -1, 1672, 167);
      }
    }
    for (let i = 0; i < 6; i++) {
      ctx.globalAlpha = ramp(t, 0, 0.6) * (0.18 + 0.09 * (i % 3));
      ctx.drawImage(vapor, 310 + 192 * i - t * (44 + 5 * i), 310 + 66 * (i % 4), 416, 138);
    }
    ctx.globalAlpha = 1;
    wake(t, first, touch, 1);
    wake(t, launch, end, 0.5);
    kick(t - first, 403, 803, 1);
    kick(t - touch, 866, 571, 0.43);
    ctx.globalAlpha = 1 - ramp(t, 2.03, 2.36);
    rider(hero.x, hero.y, hero.size, t, hero.f, hero.q, ramp(hero.u, 0.46, 0.95), +hero.second);
    ctx.restore();
    if (small && H > W * 1.23) {
      const m = min(W / 390, 1.25);
      ctx.save();
      ctx.translate(W * 0.5, H * 0.806);
      ctx.globalAlpha = ramp(t, 0.24, 0.64) * (1 - ramp(t, 1.92, 2.38));
      ctx.fillStyle = "#243e36";
      ctx.textAlign = "center";
      ctx.font = 38 * m + "px Brush";
      ctx.fillText("山 河 开 卷", 0, 0);
      ctx.font = 17 * m + "px Pen";
      ctx.fillText("山河为卷，天地为师", 0, 36 * m);
      for (let k of [-1, 1]) line(88 * m * k, 30 * m, 114 * m * k, 30 * m, "#b59969", 1);
      ctx.restore();
    }
    const fog = ramp(t, 1.84, 2.58);
    if (fog) {
      for (let i = 0; i < 13; i++) {
        ctx.globalAlpha = fog * 0.78;
        ctx.drawImage(
          vapor,
          W * (random(i) - 0.59 + (i % 2 ? 1 : -1) * (1 - fog)),
          H * (random(78 + i) * 1.32 - 0.46),
          1.34 * W,
          0.71 * H,
        );
      }
      ctx.globalAlpha = ramp(t, 2.12, 2.59) * 0.96;
      ctx.fillStyle = "#f9f7ef";
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
    const rise = 1 - ramp(t, 2.42, duration);
    home.style.transform = "translateY(" + 14 * rise + "px)";
  }

  let generation = 0,
    watchdog;
  const replay = $("#replay");
  const header = $("header");
  function finish() {
    generation++;
    cancelAnimationFrame(raf);
    clearTimeout(watchdog);
    active = false;
    veil.hidden = true;
    home.style.transform = "";
    header.inert = home.inert = false;
    canvas.width = canvas.height = 1;
    $(".welcome").focus({ preventScroll: true });
  }
  function tick(ts) {
    if (!active) return;
    if (startAt === null) startAt = ts;
    const t = (ts - startAt) / 1000;
    if (t >= duration) {
      finish();
      return;
    }
    try {
      render(t);
      raf = requestAnimationFrame(tick);
    } catch {
      finish();
    }
  }
  async function start() {
    if (active || reduced.matches || !ctx || document.hidden) return;
    const run = ++generation;
    active = true;
    startAt = null;
    veil.hidden = false;
    veil.style.opacity = "1";
    canvas.style.opacity = "0";
    skip.style.opacity = "1";
    header.inert = home.inert = true;
    window.scrollTo(0, 0);
    skip.focus({ preventScroll: true });
    watchdog = setTimeout(finish, 4500);
    try {
      if (!scene.src) scene.src = "/assets/jianghu-38/clean.webp";
      await scene.decode();
      if (run !== generation) return;
      layout();
      raf = requestAnimationFrame(tick);
    } catch {
      if (run === generation) finish();
    }
  }
  skip.onclick = finish;
  replay.onclick = start;
  replay.hidden = !ctx || reduced.matches;
  document.addEventListener("keydown", (e) => {
    if (active && e.key === "Escape") finish();
  });
  window.addEventListener("resize", () => {
    if (active && startAt !== null && (innerWidth !== W || Math.abs(innerHeight - H) > 100)) finish();
  });
  reduced.addEventListener("change", () => {
    replay.hidden = !ctx || reduced.matches;
    if (active && reduced.matches) finish();
  });
  document.addEventListener("visibilitychange", () => {
    if (active && document.hidden) finish();
  });
  try {
    const elapsed = Date.now() - Number(sessionStorage.getItem("yx.flight"));
    sessionStorage.removeItem("yx.flight");
    if (elapsed >= 0 && elapsed < 60000) start();
  } catch {}
})();
