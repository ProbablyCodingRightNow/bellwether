import test from 'node:test';
import assert from 'node:assert/strict';

const [first, second, third] = ['2026-12-09', '2026-12-10', '2026-12-14'];
const point = (expiry, strike, iv, extra = {}) => ({ root: 'SPXW', side: 'C', expiry, strike, iv, ...extra });
const options = { root: 'SPXW', side: 'C', spot: 100, expiries: [first, second, third] };

test('uses sample spot and calendar days, preserving separate series and sides', async () => {
  const { surfaceMesh } = await import('../web/surface-3d.mjs');
  const mesh = surfaceMesh([
    point(second, 110, .2, { spot: 110 }),
    point(third, 105, .3),
    point(first, 105, .4, { side: 'P' }),
    point(first, 105, .4, { root: 'SPX' }),
    point(first, 105, null),
  ], options);
  assert.deepEqual(mesh.points.map(({ x, y }) => [Number(x.toFixed(3)), y]), [[0, 1], [.05, 5]]);
  assert.deepEqual(mesh.faces, []);
});

test('interpolation uses only the overlapping strike interval of adjoining rows', async () => {
  const { surfaceMesh } = await import('../web/surface-3d.mjs');
  const points = [
    point(first, 90, .4), point(first, 100, .2),
    point(second, 95, .3), point(second, 105, .25),
  ];
  assert.equal(surfaceMesh(points, options).faces.length, 0);
  const mesh = surfaceMesh(points, { ...options, interpolate: true });
  assert.equal(mesh.faces.length, 1);
  assert.equal(mesh.faces[0].estimated, true);
  assert.deepEqual(mesh.faces[0].vertices.map(({ x, y, z }) =>
    [Number(x.toFixed(3)), y, Number(z.toFixed(3))]), [
    [-.05, 0, .3], [0, 0, .2], [0, 1, .275], [-.05, 1, .3],
  ]);
});

test('keeps gaps for missing IV quotes and entirely missing expiries', async () => {
  const { surfaceMesh } = await import('../web/surface-3d.mjs');
  const settings = { ...options, interpolate: true };
  const row = expiry => [point(expiry, 90, .3), point(expiry, 110, .2)];
  assert.equal(surfaceMesh([...row(first), ...row(third)], settings).faces.length, 0);
  assert.equal(surfaceMesh([
    ...row(first), point(first, 100, null), ...row(second),
  ], settings).faces.length, 0);
});

test('connects four reported corners at shared strikes without estimates', async () => {
  const { surfaceMesh } = await import('../web/surface-3d.mjs');
  const points = [
    point(first, 90, .4), point(first, 100, .2),
    point(second, 90, .3, { spot: 99 }), point(second, 100, .25, { spot: 99 }),
  ];
  const mesh = surfaceMesh(points, options);
  assert.equal(mesh.faces.length, 1);
  assert.equal(mesh.faces[0].estimated, false);
  assert.deepEqual(mesh.faces[0].vertices.map(({ contract }) => contract.iv), [.4, .2, .25, .3]);
  assert.equal(surfaceMesh(points, { ...options, interpolate: true }).faces.length, 1);
});
