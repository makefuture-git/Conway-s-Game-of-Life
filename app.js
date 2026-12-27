const CELL_SIZE = 24;
const PAN_SPEED = 420; // px/sec
const BASE_STEP_INTERVAL_MS = 120; // 1× 기준 세대 진행 간격(ms)
const SPEED_MULTIPLIERS = [0.5, 1, 2, 4, 8];
const MAX_STEPS_PER_FRAME = 8;

const DEAD_COLOR = "#ffffff";
const ALIVE_COLOR = "#000000";
const GRID_LINE_COLOR = "#d4d4d8";
const HOVER_ON_DEAD = "rgba(82, 82, 91, 0.55)";
const HOVER_ON_ALIVE = "rgba(255, 255, 255, 0.55)";

const ARROW_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

const canvas = document.getElementById("gridCanvas");
const ctx = canvas.getContext("2d");
const toggleBtn = document.getElementById("toggleBtn");
const stepBtn = document.getElementById("stepBtn");
const clearBtn = document.getElementById("clearBtn");
const speedBtn = document.getElementById("speedBtn");

let viewportWidth = 0;
let viewportHeight = 0;

// 무한 격자 카메라 위치(월드 픽셀 기준)
let cameraX = 0;
let cameraY = 0;

// 살아 있는(검은색) 셀 좌표 저장: "row,col"
let liveCells = new Set();

let hoveredCell = null;
let lastPointer = null;

let isDragging = false;
let activePointerId = null;
let dragPaintAlive = true;
let lastPaintedCell = null;

let isRunning = false;
let simAccumulatorMs = 0;
let speedIndex = 1; // 기본 1×

const heldKeys = new Set();
let animationFrameId = null;
let lastFrameTime = null;

function cellKey(row, col) {
  return `${row},${col}`;
}

function parseCellKey(key) {
  const sep = key.indexOf(",");
  return {
    row: Number(key.slice(0, sep)),
    col: Number(key.slice(sep + 1)),
  };
}

function getRenderCamera() {
  return {
    x: Math.round(cameraX),
    y: Math.round(cameraY),
  };
}

function setCellState(row, col, alive) {
  const key = cellKey(row, col);
  if (alive) {
    if (liveCells.has(key)) return false;
    liveCells.add(key);
    return true;
  }

  return liveCells.delete(key);
}

// 빠른 드래그에서도 칸이 빠지지 않도록 두 셀 사이를 선형(Bresenham)으로 채움
function paintLine(fromCell, toCell, alive) {
  let x0 = fromCell.col;
  let y0 = fromCell.row;
  const x1 = toCell.col;
  const y1 = toCell.row;

  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let changed = false;

  while (true) {
    if (setCellState(y0, x0, alive)) {
      changed = true;
    }

    if (x0 === x1 && y0 === y1) break;

    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }

  return changed;
}

function paintToCell(cell) {
  if (!cell) return false;
  const changed = lastPaintedCell
    ? paintLine(lastPaintedCell, cell, dragPaintAlive)
    : setCellState(cell.row, cell.col, dragPaintAlive);
  lastPaintedCell = cell;
  return changed;
}

function stopDragging() {
  if (!isDragging) return;
  const pointerId = activePointerId;
  isDragging = false;
  activePointerId = null;
  lastPaintedCell = null;

  if (pointerId !== null && canvas.hasPointerCapture(pointerId)) {
    canvas.releasePointerCapture(pointerId);
  }
}

// 콘웨이의 생명 게임 규칙(B3/S23) 적용
function advanceGeneration() {
  if (liveCells.size === 0) return false;

  const neighborCounts = new Map();

  for (const key of liveCells) {
    const { row, col } = parseCellKey(key);

    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nKey = cellKey(row + dr, col + dc);
        neighborCounts.set(nKey, (neighborCounts.get(nKey) || 0) + 1);
      }
    }
  }

  const nextLiveCells = new Set();

  for (const [key, count] of neighborCounts) {
    if (count === 3 || (count === 2 && liveCells.has(key))) {
      nextLiveCells.add(key);
    }
  }

  liveCells = nextLiveCells;
  return true;
}

function getStepIntervalMs() {
  return BASE_STEP_INTERVAL_MS / SPEED_MULTIPLIERS[speedIndex];
}

function updateSpeedButton() {
  const multiplier = SPEED_MULTIPLIERS[speedIndex];
  speedBtn.textContent = `${multiplier}×`;
  speedBtn.setAttribute("aria-label", `배속 ${multiplier}배`);
}

function setSpeedIndex(nextIndex) {
  const clamped = Math.max(0, Math.min(SPEED_MULTIPLIERS.length - 1, nextIndex));
  if (clamped === speedIndex) return;
  speedIndex = clamped;
  simAccumulatorMs = Math.min(simAccumulatorMs, getStepIntervalMs());
  updateSpeedButton();
}

function cycleSpeed() {
  setSpeedIndex((speedIndex + 1) % SPEED_MULTIPLIERS.length);
}

function updateToggleButton() {
  toggleBtn.classList.toggle("is-running", isRunning);
  toggleBtn.setAttribute("aria-pressed", String(isRunning));
  toggleBtn.setAttribute("aria-label", isRunning ? "일시정지" : "재생");
}

function setRunning(nextState) {
  if (isRunning === nextState) return;
  isRunning = nextState;
  simAccumulatorMs = 0;
  updateToggleButton();

  if (isRunning) {
    startLoop();
  }
}

function toggleRunning() {
  setRunning(!isRunning);
}

function stepOnce() {
  if (advanceGeneration()) {
    draw();
  }
}

function clearGrid() {
  setRunning(false);
  if (liveCells.size > 0) {
    liveCells.clear();
    draw();
  }
}

function getCellFromClientPoint(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;

  const scaleX = viewportWidth / rect.width;
  const scaleY = viewportHeight / rect.height;
  const screenX = (clientX - rect.left) * scaleX;
  const screenY = (clientY - rect.top) * scaleY;

  if (
    screenX < 0 ||
    screenX >= viewportWidth ||
    screenY < 0 ||
    screenY >= viewportHeight
  ) {
    return null;
  }

  const cam = getRenderCamera();
  const col = Math.floor((screenX + cam.x) / CELL_SIZE);
  const row = Math.floor((screenY + cam.y) / CELL_SIZE);
  return { row, col };
}

function updateHoveredCell() {
  if (!lastPointer) {
    if (hoveredCell !== null) {
      hoveredCell = null;
      return true;
    }
    return false;
  }

  const cell = getCellFromClientPoint(lastPointer.clientX, lastPointer.clientY);
  const changed =
    (cell === null) !== (hoveredCell === null) ||
    (cell &&
      hoveredCell &&
      (cell.row !== hoveredCell.row || cell.col !== hoveredCell.col));

  if (changed) {
    hoveredCell = cell;
    return true;
  }

  return false;
}

function setupCanvas() {
  const rect = canvas.getBoundingClientRect();
  viewportWidth = Math.max(1, rect.width || window.innerWidth);
  viewportHeight = Math.max(1, rect.height || window.innerHeight);

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(viewportWidth * dpr);
  canvas.height = Math.round(viewportHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  updateHoveredCell();
  draw();
}

function draw() {
  const cam = getRenderCamera();
  const firstCol = Math.floor(cam.x / CELL_SIZE);
  const lastCol = Math.floor((cam.x + viewportWidth) / CELL_SIZE);
  const firstRow = Math.floor(cam.y / CELL_SIZE);
  const lastRow = Math.floor((cam.y + viewportHeight) / CELL_SIZE);

  // 전체 배경(하얀색)
  ctx.fillStyle = DEAD_COLOR;
  ctx.fillRect(0, 0, viewportWidth, viewportHeight);

  // 격자 선
  ctx.strokeStyle = GRID_LINE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();

  for (let col = firstCol; col <= lastCol + 1; col++) {
    const x = col * CELL_SIZE - cam.x + 0.5;
    if (x < -1 || x > viewportWidth + 1) continue;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, viewportHeight);
  }

  for (let row = firstRow; row <= lastRow + 1; row++) {
    const y = row * CELL_SIZE - cam.y + 0.5;
    if (y < -1 || y > viewportHeight + 1) continue;
    ctx.moveTo(0, y);
    ctx.lineTo(viewportWidth, y);
  }

  ctx.stroke();

  // 살아 있는 셀(검은색)
  ctx.fillStyle = ALIVE_COLOR;
  for (const key of liveCells) {
    const { row, col } = parseCellKey(key);

    if (col < firstCol || col > lastCol || row < firstRow || row > lastRow) {
      continue;
    }

    const screenX = col * CELL_SIZE - cam.x;
    const screenY = row * CELL_SIZE - cam.y;
    ctx.fillRect(screenX + 1, screenY + 1, CELL_SIZE - 1, CELL_SIZE - 1);
  }

  // 마우스 오버 표시
  if (hoveredCell) {
    const { row, col } = hoveredCell;
    const screenX = col * CELL_SIZE - cam.x;
    const screenY = row * CELL_SIZE - cam.y;
    const isAlive = liveCells.has(cellKey(row, col));
    ctx.strokeStyle = isAlive ? HOVER_ON_ALIVE : HOVER_ON_DEAD;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      screenX + 1.5,
      screenY + 1.5,
      CELL_SIZE - 2,
      CELL_SIZE - 2
    );
  }
}

function getPanDirection() {
  let dx = 0;
  let dy = 0;
  if (heldKeys.has("ArrowLeft")) dx -= 1;
  if (heldKeys.has("ArrowRight")) dx += 1;
  if (heldKeys.has("ArrowUp")) dy -= 1;
  if (heldKeys.has("ArrowDown")) dy += 1;
  return { dx, dy };
}

function moveCamera(dx, dy, dt) {
  if (dx === 0 && dy === 0) return false;

  if (dx !== 0 && dy !== 0) {
    const inv = 1 / Math.SQRT2;
    dx *= inv;
    dy *= inv;
  }

  cameraX += dx * PAN_SPEED * dt;
  cameraY += dy * PAN_SPEED * dt;
  updateHoveredCell();

  if (isDragging && hoveredCell) {
    paintToCell(hoveredCell);
  }

  return true;
}

function tick(timestamp) {
  if (heldKeys.size === 0 && !isRunning) {
    animationFrameId = null;
    lastFrameTime = null;
    return;
  }

  if (lastFrameTime === null) {
    lastFrameTime = timestamp;
  }

  const dt = Math.min(0.05, Math.max(0, (timestamp - lastFrameTime) / 1000));
  lastFrameTime = timestamp;

  let needsDraw = false;

  if (heldKeys.size > 0) {
    const { dx, dy } = getPanDirection();
    if (moveCamera(dx, dy, dt)) {
      needsDraw = true;
    }
  }

  if (isRunning) {
    const stepIntervalMs = getStepIntervalMs();
    simAccumulatorMs += dt * 1000;
    let steps = 0;
    while (simAccumulatorMs >= stepIntervalMs && steps < MAX_STEPS_PER_FRAME) {
      simAccumulatorMs -= stepIntervalMs;
      steps += 1;
      if (advanceGeneration()) {
        needsDraw = true;
      } else {
        simAccumulatorMs = 0;
        break;
      }
    }
    if (steps === MAX_STEPS_PER_FRAME) {
      simAccumulatorMs = 0;
    }
  }

  if (needsDraw) {
    draw();
  }

  animationFrameId = requestAnimationFrame(tick);
}

function startLoop() {
  if (animationFrameId === null) {
    lastFrameTime = null;
    animationFrameId = requestAnimationFrame(tick);
  }
}

toggleBtn.addEventListener("click", (event) => {
  toggleRunning();
  if (event.detail > 0) toggleBtn.blur();
});

stepBtn.addEventListener("click", (event) => {
  stepOnce();
  if (event.detail > 0) stepBtn.blur();
});

clearBtn.addEventListener("click", (event) => {
  clearGrid();
  if (event.detail > 0) clearBtn.blur();
});

speedBtn.addEventListener("click", (event) => {
  cycleSpeed();
  if (event.detail > 0) speedBtn.blur();
});

window.addEventListener("keydown", (event) => {
  if (ARROW_KEYS.has(event.key)) {
    event.preventDefault();
    if (heldKeys.has(event.key)) return;
    heldKeys.add(event.key);

    // 아주 짧은 탭에서도 즉시 반응하도록 1프레임만큼 이동
    const { dx, dy } = getPanDirection();
    if (moveCamera(dx, dy, 1 / 60)) {
      draw();
    }
    startLoop();
    return;
  }

  const isButtonFocused = event.target instanceof HTMLButtonElement;

  if (event.code === "Space") {
    if (isButtonFocused) return;
    event.preventDefault();
    if (!event.repeat) {
      toggleRunning();
    }
    return;
  }

  if (event.key === "Enter") {
    if (isButtonFocused) return;
    event.preventDefault();
    if (!event.repeat) {
      stepOnce();
    }
    return;
  }

  if (
    event.code === "KeyC" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    if (!event.repeat) {
      clearGrid();
    }
    return;
  }

  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    if (event.code === "Minus" || event.code === "BracketLeft") {
      if (!event.repeat) {
        setSpeedIndex(speedIndex - 1);
      }
      return;
    }

    if (event.code === "Equal" || event.code === "BracketRight") {
      if (!event.repeat) {
        setSpeedIndex(speedIndex + 1);
      }
    }
  }
});

window.addEventListener("keyup", (event) => {
  if (!ARROW_KEYS.has(event.key)) return;
  heldKeys.delete(event.key);
});

window.addEventListener("blur", () => {
  heldKeys.clear();
  stopDragging();
});

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || isDragging) return;

  const cell = getCellFromClientPoint(event.clientX, event.clientY);
  if (!cell) return;

  event.preventDefault();
  lastPointer = { clientX: event.clientX, clientY: event.clientY };
  hoveredCell = cell;

  // 시작 칸이 하얀색이면 칠하기(검은색), 검은색이면 지우기(하얀색)
  isDragging = true;
  activePointerId = event.pointerId;
  dragPaintAlive = !liveCells.has(cellKey(cell.row, cell.col));
  lastPaintedCell = cell;
  setCellState(cell.row, cell.col, dragPaintAlive);

  canvas.setPointerCapture(event.pointerId);
  draw();
});

canvas.addEventListener("pointermove", (event) => {
  if (isDragging && event.pointerId !== activePointerId) return;

  lastPointer = { clientX: event.clientX, clientY: event.clientY };
  let needsDraw = updateHoveredCell();

  if (isDragging && hoveredCell) {
    if (paintToCell(hoveredCell)) {
      needsDraw = true;
    }
  }

  if (needsDraw) {
    draw();
  }
});

canvas.addEventListener("pointerup", (event) => {
  if (event.pointerId === activePointerId) {
    stopDragging();
  }
});

canvas.addEventListener("pointercancel", (event) => {
  if (event.pointerId === activePointerId) {
    stopDragging();
  }
});

canvas.addEventListener("lostpointercapture", (event) => {
  if (event.pointerId === activePointerId) {
    stopDragging();
  }
});

canvas.addEventListener("pointerleave", () => {
  if (isDragging) return;
  lastPointer = null;
  if (updateHoveredCell()) {
    draw();
  }
});

window.addEventListener("resize", setupCanvas);

updateToggleButton();
updateSpeedButton();
setupCanvas();
