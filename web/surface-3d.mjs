const day = 86_400_000;
const dateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const signed = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const isPositive = value => Number.isFinite(value) && value > 0;

export function surfaceMesh(contracts, { root, side, spot, expiries = [], interpolate = false }) {
  const series = contracts.filter(point => point?.root === root && point.side === side);
  const dates = [...new Set([...expiries, ...series.map(point => point.expiry)])].sort();
  const start = Date.parse(dates[0]);
  const days = dates.map(date => (Date.parse(date) - start) / day);
  const rows = new Map(dates.map((date, i) => [date, { y: days[i], points: [] }]));
  for (const contract of series) {
    const sampleSpot = isPositive(contract.spot) ? contract.spot : spot;
    if (!isPositive(sampleSpot) || !isPositive(contract.strike)) continue;
    const row = rows.get(contract.expiry);
    row.points.push({ x: contract.strike / sampleSpot - 1, y: row.y, z: contract.iv, contract });
  }
  const points = [];
  const faces = [];
  let previous = [];
  for (const row of rows.values()) {
    row.points.sort((a, b) => a.x - b.x);
    points.push(...row.points.filter(point => isPositive(point.z)));
    const segments = [];
    for (let index = 1; index < row.points.length; index++) {
      const left = row.points[index - 1];
      const right = row.points[index];
      if (isPositive(left.z) && isPositive(right.z) && right.x > left.x) segments.push([left, right]);
    }
    connectRows(previous, segments, faces, interpolate);
    previous = segments;
  }
  return { points, faces, start, duration: days.at(-1) ?? 0 };
}

function connectRows(previous, current, faces, interpolate) {
  const strikePair = segment => segment.map(point => point.contract.strike).join(':');
  const earlier = new Map(previous.map(segment => [strikePair(segment), segment]));
  const shared = new Set();
  for (const segment of current) {
    const key = strikePair(segment);
    const matched = earlier.get(key);
    if (!matched) continue;
    faces.push({ vertices: [...matched, segment[1], segment[0]], estimated: false });
    shared.add(key);
  }
  if (!interpolate) return;
  previous = previous.filter(segment => !shared.has(strikePair(segment)));
  current = current.filter(segment => !shared.has(strikePair(segment)));
  let i = 0;
  let j = 0;
  while (i < previous.length && j < current.length) {
    const [a, b] = previous[i];
    const [c, d] = current[j];
    const left = Math.max(a.x, c.x);
    const right = Math.min(b.x, d.x);
    if (right - left > 1e-9) {
      faces.push({
        vertices: [along(a, b, left), along(a, b, right), along(c, d, right), along(c, d, left)],
        estimated: true,
      });
    }
    if (b.x <= d.x) i++;
    if (d.x <= b.x) j++;
  }
}

function along(a, b, x) {
  return { x, y: a.y, z: a.z + (b.z - a.z) * (x - a.x) / (b.x - a.x) };
}

const near = -.5;
const far = .5;
const defaultView = { angle: -.47, tilt: .57, zoom: 1 };
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function ivRange(points) {
  const values = points.map(point => point.z);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const padding = Math.max((high - low) * .07, .001);
  return [Math.max(0, low - padding), high + padding];
}

function extent(values, minSpan) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const extra = Math.max((max - min) * .03, (minSpan - max + min) / 2);
  return [min - extra, max + extra];
}

function projection(view, width, height) {
  const cos = Math.cos(view.angle);
  const sin = Math.sin(view.angle);
  const up = Math.cos(view.tilt);
  const into = Math.sin(view.tilt);
  const flat = (x, y, z) => {
    const depth = x * sin + y * cos;
    return { x: (x * cos - y * sin) * 1.45, y: -(depth * into + z * up * .85), depth: depth * up - z * into };
  };
  const corners = [near, far].flatMap(x => [near, far].flatMap(y => [near, far].map(z => flat(x, y, z))));
  const xMax = Math.max(...corners.map(point => Math.abs(point.x)));
  const yMax = Math.max(...corners.map(point => Math.abs(point.y)));
  const scale = Math.max(15, Math.min((width - 94) / (2 * xMax), (height - 76) / (2 * yMax))) * view.zoom;
  return (x, y, z) => {
    const point = flat(x, y, z);
    return { x: point.x * scale + width / 2, y: point.y * scale + height / 2, depth: point.depth };
  };
}

function path(ctx, vertices, close = false) {
  ctx.beginPath();
  ctx.moveTo(vertices[0].x, vertices[0].y);
  for (const vertex of vertices.slice(1)) ctx.lineTo(vertex.x, vertex.y);
  if (close) ctx.closePath();
}

function drawAxes(ctx, project, xRange, zRange, mesh) {
  const line = (a, b, color = '#d9e2d8') => {
    path(ctx, [project(...a), project(...b)]);
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  const label = (text, position, x = 0, y = 0, align = 'center') => {
    const at = project(...position);
    ctx.textAlign = align;
    ctx.strokeStyle = '#f6f8f4';
    ctx.lineWidth = 3.5;
    ctx.strokeText(text, at.x + x, at.y + y);
    ctx.fillStyle = '#40574a';
    ctx.fillText(text, at.x + x, at.y + y);
    ctx.lineWidth = 1;
  };

  ctx.font = '10px system-ui';
  ctx.textBaseline = 'middle';
  const ySteps = Math.min(mesh.duration, 4);
  for (let i = 0; i <= 4; i++) {
    const fraction = i / 4;
    const shift = near + fraction;
    const vol = zRange[0] + (zRange[1] - zRange[0]) * fraction;
    line([shift, near, near], [shift, far, near]);
    line([near, far, shift], [far, far, shift]);
    label(signed.format(xRange[0] + (xRange[1] - xRange[0]) * fraction), [shift, near, near], 0, 13);
    label(percent.format(vol), [near, far, shift], -6, 0, 'right');
  }
  for (let i = 0; i <= ySteps; i++) {
    const elapsed = ySteps ? Math.round(mesh.duration * i / ySteps) : 0;
    const y = mesh.duration ? elapsed / mesh.duration + near : near;
    line([near, y, near], [far, y, near]);
    label(dateLabel.format(mesh.start + elapsed * day), [far, y, near], 8, 2, 'left');
  }
  const axis = '#6e887a';
  line([near, near, near], [far, near, near], axis);
  line([far, near, near], [far, far, near], axis);
  line([near, far, near], [near, far, far], axis);

  ctx.font = '600 10px system-ui';
  label('Moneyness', [0, near, near], 0, 29);
  label('Expiry', [far, far, near], 8, -13, 'left');
  label('IV', [near, far, far], -6, -15, 'right');
}

/** An orthographic chart. Reported observations remain independently pickable. */
export function surfaceChart(canvas, onPoint) {
  const ctx = canvas.getContext('2d');
  const view = { ...defaultView };
  let mesh;
  let projected = [];
  let active;
  let drag;
  let frame = 0;

  function draw() {
    frame = 0;
    const { width, height } = canvas.getBoundingClientRect();
    if (!ctx || !width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    projected = [];
    if (!mesh?.points.length) return;
    const xRange = extent(mesh.points.map(point => point.x), .025);
    const zRange = ivRange(mesh.points);
    const project = projection(view, width, height);
    const position = point => project(
      (point.x - xRange[0]) / (xRange[1] - xRange[0]) + near,
      mesh.duration ? point.y / mesh.duration + near : near,
      (point.z - zRange[0]) / (zRange[1] - zRange[0]) + near,
    );
    drawAxes(ctx, project, xRange, zRange, mesh);
    const faces = mesh.faces.map(face => {
      const vertices = face.vertices.map(position);
      const depth = vertices.reduce((total, point) => total + point.depth, 0) / 4;
      const iv = face.vertices.reduce((total, point) => total + point.z, 0) / 4;
      return { vertices, depth, iv, estimated: face.estimated };
    }).sort((a, b) => b.depth - a.depth);
    for (const { vertices, iv, estimated } of faces) {
      const level = (iv - zRange[0]) / (zRange[1] - zRange[0]);
      ctx.strokeStyle = estimated ? '#9b774c' : '#649582';
      ctx.fillStyle = estimated ? '#d8ae7790' : 'hsl(151 30% ' + (84 - 35 * level) + '% / .77)';
      path(ctx, vertices, true);
      ctx.fill();
      ctx.stroke();
    }
    projected = mesh.points.map(point => ({ ...position(point), point })).sort((a, b) => b.depth - a.depth);
    for (const { x, y, point } of projected) {
      const selected = point === active;
      ctx.beginPath();
      ctx.arc(x, y, selected ? 5 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#153e30' : '#316e57';
      ctx.fill();
      ctx.strokeStyle = '#f6f8f4';
      ctx.stroke();
    }
  }

  function redraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function select(point) {
    if (active === point) return;
    active = point;
    onPoint(point?.contract);
    redraw();
  }

  function hitTest(event) {
    const rect = canvas.getBoundingClientRect();
    let nearest;
    let best = 11;
    for (const { x, y, point } of projected) {
      const distance = Math.hypot(x - event.clientX + rect.left, y - event.clientY + rect.top);
      if (distance <= best) {
        best = distance;
        nearest = point;
      }
    }
    select(nearest);
  }

  function zoom(factor) {
    view.zoom = clamp(view.zoom * factor, .6, 2.4);
    redraw();
  }

  function reset() {
    Object.assign(view, defaultView);
    select(undefined);
    redraw();
  }

  canvas.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) return hitTest(event);
    if (drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: true };
    view.angle -= dx * .009;
    view.tilt = clamp(view.tilt + dy * .007, .12, 1.34);
    select(undefined);
    redraw();
  });
  canvas.addEventListener('pointerup', event => {
    if (drag?.id === event.pointerId && !drag.moved) hitTest(event);
  });
  canvas.addEventListener('lostpointercapture', () => {
    drag = undefined;
    canvas.classList.remove('dragging');
  });
  canvas.addEventListener('pointerleave', () => { if (!drag) select(undefined); });
  canvas.addEventListener('wheel', event => {
    if (!mesh?.points.length || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    zoom(Math.exp(clamp(-event.deltaY * .002, -.35, .35)));
  }, { passive: false });
  canvas.addEventListener('keydown', event => {
    if (['[', ']'].includes(event.key) && mesh?.points.length) {
      const index = mesh.points.indexOf(active);
      const next = index < 0 ? 0 : clamp(index + (event.key === ']' ? 1 : -1), 0, mesh.points.length - 1);
      select(mesh.points[next]);
    } else {
      switch (event.key) {
        case 'ArrowLeft': view.angle -= .16; break;
        case 'ArrowRight': view.angle += .16; break;
        case 'ArrowUp': view.tilt = clamp(view.tilt + .12, .12, 1.34); break;
        case 'ArrowDown': view.tilt = clamp(view.tilt - .12, .12, 1.34); break;
        case '+': case '=': zoom(1.2); break;
        case '-': zoom(1 / 1.2); break;
        case 'Home': reset(); break;
        default: return;
      }
      redraw();
    }
    event.preventDefault();
  });

  new ResizeObserver(redraw).observe(canvas);
  return {
    zoom,
    reset,
    show(next) {
      mesh = next;
      select(undefined);
      redraw();
    },
  };
}
