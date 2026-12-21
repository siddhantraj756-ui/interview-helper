'use strict';

const MIN_WIDTH = 360;
const MIN_HEIGHT = 340;
const TOOLBAR_HEIGHT = 40;

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, Math.round(n)));
}

// All coordinates are Electron display-independent pixels, including negative
// origins on displays to the left of the primary screen.
function fitHub(bounds, workArea, expanded) {
  const width = clamp(bounds.width, MIN_WIDTH, workArea.width);
  const height = clamp(bounds.height, expanded ? MIN_HEIGHT : TOOLBAR_HEIGHT, workArea.height);
  return {
    width, height,
    x: clamp(bounds.x, workArea.x, workArea.x + workArea.width - width),
    y: clamp(bounds.y, workArea.y, workArea.y + workArea.height - height),
  };
}

// Always start from the bounds at pointer-down so reversing direction after
// reaching a limit doesn't move the opposite edge.
function dragHub(start, edge, dx, dy, area, expanded) {
  const { x, y, width, height } = start;
  let left = x, top = y, right = x + width, bottom = y + height;
  if (edge.includes('w')) left = clamp(x + dx, area.x, right - MIN_WIDTH);
  if (edge.includes('e')) right = clamp(right + dx, x + MIN_WIDTH, area.x + area.width);
  if (expanded && edge.includes('n')) top = clamp(y + dy, area.y, bottom - MIN_HEIGHT);
  if (expanded && edge.includes('s')) bottom = clamp(bottom + dy, y + MIN_HEIGHT, area.y + area.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

module.exports = { MIN_WIDTH, MIN_HEIGHT, TOOLBAR_HEIGHT, fitHub, dragHub };
