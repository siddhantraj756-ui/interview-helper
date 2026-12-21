const test = require('node:test');
const assert = require('node:assert/strict');
const { dragHub, fitHub, MIN_WIDTH, MIN_HEIGHT } = require('../src/core/hub-layout');

const area = { x: -1600, y: 0, width: 1600, height: 900 };
const start = { x: -1400, y: 100, width: 840, height: 520 };

test('all eight handles resize from the selected edge and keep the opposite edge fixed', () => {
  for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
    const result = dragHub(start, edge, 50, 40, area, true);
    assert.equal(result.x, start.x + (edge.includes('w') ? 50 : 0));
    assert.equal(result.y, start.y + (edge.includes('n') ? 40 : 0));
    assert.equal(result.x + result.width, start.x + start.width + (edge.includes('e') ? 50 : 0));
    assert.equal(result.y + result.height, start.y + start.height + (edge.includes('s') ? 40 : 0));
  }
});

test('oversized drags stop at the display work area or a usable minimum', () => {
  assert.deepEqual(dragHub(start, 'se', 3000, 3000, area, true),
    { ...start, width: 1400, height: 800 });
  assert.deepEqual(dragHub(start, 'nw', 3000, 3000, area, true),
    { x: -560 - MIN_WIDTH, y: 620 - MIN_HEIGHT, width: MIN_WIDTH, height: MIN_HEIGHT });
  assert.deepEqual(fitHub({ x: -100, y: 850, width: 800, height: 600 }, area, true),
    { x: -800, y: 300, width: 800, height: 600 });
});

test('the compact bar adjusts horizontally and does not acquire a large empty panel', () => {
  const compact = { ...start, height: 42 };
  assert.deepEqual(dragHub(compact, 'se', -300, 300, area, false),
    { ...compact, width: 540 });
});
