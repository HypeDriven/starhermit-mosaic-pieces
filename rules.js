'use strict';

// Mosaic Pieces — rules engine.
// Pure, deterministic, DOM-free. Used by the browser client, the
// authoritative server (server.js) and the test-suite (tests/run_tests.js).

export const SCHEMA_VERSION = 2;
export const CONTENT_VERSION = '1.0.0';
export const RULESET_VERSION = 1;

// ---------- deterministic random ----------
export function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// Shared UTC-day seed for the Daily mode. Immutable once published.
export function dailySeed(utcDateStr) {
  return parseInt(fnv1a('mosaic-daily:' + utcDateStr), 16) >>> 0;
}

export function utcDateStr(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

// ---------- ruleset & level generation ----------

// A ruleset fully describes a puzzle instance.
// { cols, rows, needRotation, moveLimit (0=none), timeLimitSec (0=none), theme, label }
export function normalizeRuleset(rs) {
  if (!rs || typeof rs !== 'object') throw err('BAD_RULESET', 'ruleset missing');
  const cols = int(rs.cols, 2, 8), rows = int(rs.rows, 2, 8);
  const out = {
    cols, rows,
    needRotation: !!rs.needRotation,
    moveLimit: int(rs.moveLimit || 0, 0, 999),
    timeLimitSec: int(rs.timeLimitSec || 0, 0, 3600),
    theme: typeof rs.theme === 'string' ? rs.theme : 'default',
    label: typeof rs.label === 'string' ? rs.label : `${cols}x${rows}`
  };
  if (cols * rows > 64) throw err('BAD_RULESET', 'too many cells');
  if (rs.orderedReveal === true) out.orderedReveal = true;
  if (rs.dailyPicture === true) out.dailyPicture = true;
  if (rs.mystery === true) out.mystery = true; // the goal picture starts covered; tiles uncover it as they land
  if (rs.fixedPicture === true) out.fixedPicture = true; // a retry keeps the seed (Gallery pictures are numbered)
  if (rs.photo != null) out.photo = normalizePhoto(rs.photo, cols * rows);
  return out;
}
// A player's own picture, cut to the board: up to six cell colours (one per tile glyph) and a colour index per cell.
function normalizePhoto(ph, n) {
  const palette = ph && Array.isArray(ph.palette) ? ph.palette : null;
  const cells = ph && Array.isArray(ph.cells) ? ph.cells : null;
  if (!palette || !cells || palette.length < 1 || palette.length > 6 || cells.length !== n
      || !palette.every(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))
      || !cells.every(i => Number.isInteger(i) && i >= 0 && i < palette.length)) throw err('BAD_RULESET', 'bad photo');
  return { palette: palette.map(c => c.toLowerCase()), cells: cells.slice() };
}
// Snaps a canvas's RGBA cell colours (one pixel per cell) to a six-colour palette (a few rounds of k-means).
export function photoFromPixels(rgba, n) {
  const px = Array.from({ length: n }, (_, i) => [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
  const k = Math.min(6, n);
  let cen = Array.from({ length: k }, (_, j) => px[Math.floor((j + 0.5) * n / k)].slice());
  const near = (p) => { let b = 0, bd = Infinity; cen.forEach((c, j) => { const d = (p[0]-c[0])**2 + (p[1]-c[1])**2 + (p[2]-c[2])**2; if (d < bd) { bd = d; b = j; } }); return b; };
  for (let it = 0; it < 8; it++) {
    const sum = cen.map(() => [0, 0, 0, 0]);
    for (const p of px) { const j = near(p); sum[j][0] += p[0]; sum[j][1] += p[1]; sum[j][2] += p[2]; sum[j][3]++; }
    cen = cen.map((c, j) => sum[j][3] ? [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]] : c);
  }
  const hex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  return normalizePhoto({ palette: cen.map(hex), cells: px.map(near) }, n);
}
function int(v, lo, hi) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < lo || n > hi) throw err('BAD_RULESET', 'integer out of bounds');
  return n;
}

// Deterministic mosaic image: palette index per cell, mirrored horizontally
// so the finished picture reads as an authored pattern, not noise.
export const PALETTES = Object.freeze({
  default: ['#8a4fd0', '#cfa9ff', '#ffd166', '#06d6a0', '#ef476f', '#118ab2'],
  forest:  ['#2d6a4f', '#74c69d', '#b7e4c7', '#ffd166', '#95d5b2', '#1b4332'],
  ocean:   ['#0b3d91', '#4fa8d0', '#cfe9ff', '#ffd166', '#118ab2', '#062a52'],
  sunset:  ['#d08a4f', '#ffe1cf', '#ef476f', '#ffd166', '#7a3b2e', '#f4a259'],
  plum:    ['#d04fa8', '#ffdff0', '#8a4fd0', '#cfa9ff', '#ffd166', '#3b2b47']
});

export function picturePalette(theme, seed, dailyPicture = false, photo = null) {
  if (photo) return photo.palette;
  const base = PALETTES[theme] || PALETTES.default;
  if (!dailyPicture) return base;
  const glaze = makeRng((seed ^ 0x72fc309b) >>> 0);
  return base.map(color => {
    const channels = [1, 3, 5].map(start => {
      const channel = parseInt(color.slice(start, start + 2), 16);
      return Math.min(255, Math.max(0, channel + Math.floor(glaze() * 35) - 17)).toString(16).padStart(2, '0');
    });
    return '#' + channels.join('');
  });
}

export function cellPaletteIndex(seed, cols, rows, x, y, paletteSize) {
  const mx = Math.min(x, cols - 1 - x); // horizontal mirror for authored look
  const h = fnv1a(`img:${seed}:${mx}:${y}`);
  return parseInt(h.slice(0, 4), 16) % paletteSize;
}

// A lighthouse, a mountain pass and an evening sail. The seed varies the
// ceramic glazes inside each part of the picture while keeping its outline.
const DAILY_MOTIFS = [
  ['00010', '22000', '02220', '03330', '45554'],
  ['01210', '02320', '23232', '34543', '45554'],
  ['00010', '00200', '02220', '33333', '45454'],
];
const DAILY_GLAZES = [[1, 0], [3], [2], [4], [5, 0], [0, 5]];

function dailyPictureColors(seed, cols, rows) {
  const rng = makeRng((seed ^ 0xbfa165c3) >>> 0);
  const motif = DAILY_MOTIFS[seed % DAILY_MOTIFS.length];
  const flip = rng() < 0.5;
  return Array.from({length: cols * rows}, (_, cell) => {
    const x = Math.round((cell % cols) * 4 / (cols - 1));
    const y = Math.round(Math.floor(cell / cols) * 4 / (rows - 1));
    const glazes = DAILY_GLAZES[Number(motif[y][flip ? 4 - x : x])];
    return glazes[Math.floor(rng() * glazes.length)];
  });
}

// Pieces are generated from the solved board and shuffled into a tray order.
// ids are stable integers 0..n-1 equal to their home cell index.
export function genPuzzle(seed, ruleset) {
  const rs = normalizeRuleset(ruleset);
  const n = rs.cols * rs.rows;
  const rng = makeRng((seed ^ 0x9e3779b9) >>> 0);
  const palette = PALETTES[rs.theme] || PALETTES.default;
  const picture = rs.photo ? rs.photo.cells : rs.dailyPicture ? dailyPictureColors(seed, rs.cols, rs.rows) : null;
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const x = i % rs.cols, y = Math.floor(i / rs.cols);
    const pi = picture?.[i] ?? cellPaletteIndex(seed, rs.cols, rs.rows, x, y, palette.length);
    // correct rotation is always 0; pieces start scrambled when needRotation
    const startRot = rs.needRotation ? Math.floor(rng() * 4) : 0;
    pieces.push({ id: i, cell: i, x, y, colorIndex: pi, startRot });
  }
  // deterministic tray shuffle (Fisher-Yates on the rules stream)
  const tray = pieces.map(p => p.id);
  for (let i = tray.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [tray[i], tray[j]] = [tray[j], tray[i]];
  }
  // never publish an already-solved tray order for tiny boards
  if (n <= 4 && tray.every((id, idx) => id === idx)) tray.reverse();
  return Object.freeze({ seed: seed >>> 0, ruleset: rs, pieces: Object.freeze(pieces), tray: Object.freeze(tray) });
}

// ---------- state ----------

export function newGame(seed, ruleset, mode = 'practice') {
  const p = genPuzzle(seed, ruleset);
  return freezeState({
    v: SCHEMA_VERSION,
    seed: p.seed,
    mode,
    ruleset: p.ruleset,
    pieces: p.pieces.map(pc => ({ id: pc.id, cell: pc.cell, colorIndex: pc.colorIndex, rot: pc.startRot, placed: false, placedCell: -1, placedRot: 0 })),
    tray: p.tray.slice(),
    occupied: {}, // cellIndex -> pieceId
    tick: 0,
    status: 'active',
    terminalReason: null,
    moves: 0,
    invalidActions: 0,
    hintsUsed: 0,
    undosUsed: 0,
    elapsedMs: 0,
    history: [],
    selected: null,
    commandLog: []
  });
}

function freezeState(s) {
  return s; // states are treated as immutable by convention; clone on write
}
export function cloneState(s) {
  return {
    ...s,
    ruleset: { ...s.ruleset },
    pieces: s.pieces.map(p => ({ ...p })),
    tray: s.tray.slice(),
    occupied: { ...s.occupied },
    history: s.history.map(h => ({ ...h })),
    commandLog: s.commandLog.slice()
  };
}

// ---------- errors ----------
export function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}
export const INVALID = Object.freeze({
  GAME_OVER: 'GAME_OVER',
  NO_SUCH_PIECE: 'NO_SUCH_PIECE',
  PIECE_PLACED: 'PIECE_PLACED',
  CELL_OCCUPIED: 'CELL_OCCUPIED',
  CELL_OUT_OF_BOUNDS: 'CELL_OUT_OF_BOUNDS',
  WRONG_ROTATION: 'WRONG_ROTATION',
  NOT_PLACED: 'NOT_PLACED',
  NOTHING_TO_UNDO: 'NOTHING_TO_UNDO',
  NO_HINT_AVAILABLE: 'NO_HINT_AVAILABLE',
  BAD_COMMAND: 'BAD_COMMAND'
});

// ---------- legality queries (used by play, tutorial and hints alike) ----------

export function isComplete(state) {
  return state.pieces.every(p => p.placed);
}
export function pieceById(state, id) {
  return state.pieces.find(p => p.id === id) || null;
}
export function isCellRevealed(state, cell) {
  const { cols, rows, orderedReveal } = state.ruleset;
  if (!orderedReveal || cell === 0 || state.occupied[cell] !== undefined) return true;
  const x = cell % cols, y = Math.floor(cell / cols);
  return (x > 0 && state.occupied[cell - 1] !== undefined)
    || (x + 1 < cols && state.occupied[cell + 1] !== undefined)
    || (y > 0 && state.occupied[cell - cols] !== undefined)
    || (y + 1 < rows && state.occupied[cell + cols] !== undefined);
}
export function canPlace(state, pieceId, cell) {
  if (state.status !== 'active') return INVALID.GAME_OVER;
  const p = pieceById(state, pieceId);
  if (!p) return INVALID.NO_SUCH_PIECE;
  if (p.placed) return INVALID.PIECE_PLACED;
  const n = state.ruleset.cols * state.ruleset.rows;
  if (!Number.isInteger(cell) || cell < 0 || cell >= n) return INVALID.CELL_OUT_OF_BOUNDS;
  if (state.occupied[cell] !== undefined) return INVALID.CELL_OCCUPIED;
  if (state.ruleset.orderedReveal && (p.cell !== cell || !isCellRevealed(state, cell))) return 'COVERED_OR_WRONG_CELL';
  if (state.ruleset.needRotation && p.rot !== 0) return INVALID.WRONG_ROTATION;
  return null; // legal
}
export function legalTargetsFor(state, pieceId) {
  const out = [];
  const n = state.ruleset.cols * state.ruleset.rows;
  for (let c = 0; c < n; c++) if (canPlace(state, pieceId, c) === null) out.push(c);
  return out;
}
// A hint is simply the rules engine answering with a legal, correct placement.
export function hintFor(state) {
  if (state.status !== 'active') return null;
  for (const id of state.tray) {
    const p = pieceById(state, id);
    if (!p || p.placed || !isCellRevealed(state, p.cell)) continue;
    if (state.ruleset.needRotation && p.rot !== 0) {
      return { type: 'rotate', piece: id, rotations: (4 - p.rot) % 4 };
    }
    if (canPlace(state, id, p.cell) === null) return { type: 'place', piece: id, cell: p.cell };
  }
  return null;
}
export function markablePiece(state) {
  const isMarkable = (id) => {
    const piece = pieceById(state, id);
    return piece && !piece.placed && state.occupied[piece.cell] === undefined && isCellRevealed(state, piece.cell);
  };
  if (state.status !== 'active') return null;
  return isMarkable(state.selected) ? state.selected : (state.tray.find(isMarkable) ?? null);
}
export function legalActions(state) {
  const out = [];
  if (state.status !== 'active') return Object.freeze(out);
  for (const id of state.tray) {
    const p = pieceById(state, id);
    if (p && !p.placed) {
      out.push({ type: 'rotate', piece: id });
      for (const c of legalTargetsFor(state, id)) out.push({ type: 'place', piece: id, cell: c });
    }
  }
  if (state.history.length > 0) out.push({ type: 'undo' });
  const marked = markablePiece(state);
  if (marked !== null) out.push({ type: 'mark', piece: marked });
  return Object.freeze(out);
}

// ---------- command application ----------

// Mutating helper used internally on a cloned state.
function snapshotForUndo(s) {
  return {
    pieces: s.pieces.map(p => ({ ...p })),
    tray: s.tray.slice(),
    occupied: { ...s.occupied },
    moves: s.moves,
    status: s.status,
    terminalReason: s.terminalReason
  };
}
function checkTerminal(s) {
  if (s.status !== 'active') return;
  if (isComplete(s)) {
    s.status = 'complete';
    s.terminalReason = 'completed';
    return;
  }
  if (s.ruleset.moveLimit > 0 && s.moves >= s.ruleset.moveLimit) {
    s.status = 'failed';
    s.terminalReason = 'move-limit';
  }
}

// Returns a NEW state. Throws err(code) for illegal commands when
// opts.strict, otherwise records an invalid action and returns state.
export function applyCommand(prev, cmd, opts = {}) {
  if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') throw err(INVALID.BAD_COMMAND, 'malformed command');
  if (cmd.id !== undefined && (typeof cmd.id !== 'string' || cmd.id.length > 64)) throw err(INVALID.BAD_COMMAND, 'bad command id');
  const s = cloneState(prev);
  s.tick += 1;
  const invalid = (code) => {
    if (opts.strict) throw err(code, code);
    s.invalidActions += 1;
    // Rejected commands are logged too: a replay must reproduce the same
    // invalid-action count, otherwise validated score submissions mismatch.
    s.commandLog.push(stripCmd(cmd));
    return s;
  };

  switch (cmd.type) {
    case 'place': {
      const code = canPlace(s, cmd.piece, cmd.cell);
      if (code) return invalid(code);
      s.history.push(snapshotForUndo(s));
      const p = pieceById(s, cmd.piece);
      p.placed = true;
      p.placedCell = cmd.cell;
      p.placedRot = p.rot;
      s.occupied[cmd.cell] = p.id;
      s.moves += 1;
      s.selected = null;
      delete s.markedCell;
      s.commandLog.push(stripCmd(cmd));
      checkTerminal(s);
      return s;
    }
    case 'rotate': {
      const p = pieceById(s, cmd.piece);
      if (s.status !== 'active') return invalid(INVALID.GAME_OVER);
      if (!p) return invalid(INVALID.NO_SUCH_PIECE);
      if (p.placed) return invalid(INVALID.PIECE_PLACED);
      const r = cmd.rotations === undefined ? 1 : Math.floor(Number(cmd.rotations));
      if (!Number.isFinite(r)) throw err(INVALID.BAD_COMMAND, 'bad rotations');
      p.rot = ((p.rot + r) % 4 + 4) % 4;
      s.commandLog.push(stripCmd(cmd));
      return s;
    }
    case 'select': {
      const p = pieceById(s, cmd.piece);
      if (s.status !== 'active') return invalid(INVALID.GAME_OVER);
      if (!p) return invalid(INVALID.NO_SUCH_PIECE);
      if (p.placed) return invalid(INVALID.PIECE_PLACED);
      if (s.selected !== cmd.piece) delete s.markedCell;
      s.selected = cmd.piece;
      return s;
    }
    case 'mark': {
      const piece = pieceById(s, cmd.piece);
      if (s.status !== 'active' || !piece || piece.placed || s.occupied[piece.cell] !== undefined || !isCellRevealed(s, piece.cell)) return invalid(INVALID.NO_HINT_AVAILABLE);
      s.hintsUsed += 1;
      s.selected = piece.id;
      s.markedCell = piece.cell;
      s.commandLog.push(stripCmd(cmd));
      return s;
    }
    // Keep the original action for existing saved replays.
    case 'hint': {
      if (s.status !== 'active') return invalid(INVALID.GAME_OVER);
      const h = hintFor(s);
      if (!h) return invalid(INVALID.NO_HINT_AVAILABLE);
      s.hintsUsed += 1;
      s.commandLog.push(stripCmd(cmd));
      // apply the hinted action as part of the hint command
      if (h.type === 'rotate') {
        pieceById(s, h.piece).rot = 0;
      } else {
        s.history.push(snapshotForUndo(s));
        const p = pieceById(s, h.piece);
        p.placed = true; p.placedCell = h.cell; p.placedRot = p.rot;
        s.occupied[h.cell] = p.id;
        s.moves += 1;
        checkTerminal(s);
      }
      return s;
    }
    case 'undo': {
      if (s.mode === 'daily' || s.mode === 'challenge') return invalid(INVALID.NOTHING_TO_UNDO); // ranked modes: no undo
      if (s.history.length === 0) return invalid(INVALID.NOTHING_TO_UNDO);
      const snap = s.history.pop();
      s.pieces = snap.pieces;
      s.tray = snap.tray;
      s.occupied = snap.occupied;
      s.moves = snap.moves;
      s.status = snap.status;
      s.terminalReason = snap.terminalReason;
      s.undosUsed += 1;
      s.selected = null;
      delete s.markedCell;
      s.commandLog.push(stripCmd(cmd));
      return s;
    }
    case 'timeup': {
      // authoritative clock (hosted play) declares the time limit reached
      if (s.status !== 'active') return s;
      if (s.ruleset.timeLimitSec > 0) {
        s.status = 'failed';
        s.terminalReason = 'time-limit';
        s.commandLog.push(stripCmd(cmd));
      }
      return s;
    }
    case 'elapsed': {
      const ms = Math.floor(Number(cmd.ms));
      if (!Number.isFinite(ms) || ms < 0 || ms > 24 * 3600 * 1000) throw err(INVALID.BAD_COMMAND, 'bad elapsed');
      s.elapsedMs = ms;
      return s;
    }
    default:
      throw err(INVALID.BAD_COMMAND, 'unknown command type: ' + cmd.type);
  }
}
function stripCmd(cmd) {
  const { id, ...rest } = cmd;
  void id;
  return rest;
}

// ---------- scoring ----------

export function scoreComponents(state) {
  const placedCount = state.pieces.filter(p => p.placed).length;
  const n = state.pieces.length;
  const placement = placedCount * 100;
  const completion = state.status === 'complete' ? n * 50 : 0;
  // par: perfect play needs exactly n placements; every extra move costs
  const efficiency = state.status === 'complete' ? Math.max(0, (n - state.moves) * 0) + Math.max(0, (2 * n - state.moves)) * 10 : 0;
  const hintCost = state.hintsUsed * 75;
  const undoCost = state.undosUsed * 25;
  const invalidPenalty = state.invalidActions * 10;
  const total = Math.max(0, placement + completion + efficiency - hintCost - undoCost - invalidPenalty);
  return Object.freeze({ placement, completion, efficiency, hintCost, undoCost, invalidPenalty, total });
}
export function score(state) { return scoreComponents(state).total; }

// Tie-break order: completion, fewer invalid actions, lower elapsed time, stable session id.
export function compareResults(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  if ((b.completed ? 1 : 0) !== (a.completed ? 1 : 0)) return (b.completed ? 1 : 0) - (a.completed ? 1 : 0);
  if (a.invalidActions !== b.invalidActions) return a.invalidActions - b.invalidActions;
  if (a.elapsedMs !== b.elapsedMs) return a.elapsedMs - b.elapsedMs;
  return String(a.sessionId).localeCompare(String(b.sessionId));
}

// ---------- serialization / replay ----------

export function serialize(state) {
  return JSON.stringify({ v: SCHEMA_VERSION, state });
}
export function deserialize(json) {
  const doc = JSON.parse(json);
  if (doc.v > SCHEMA_VERSION) throw err('BAD_VERSION', 'state from newer version');
  if (doc.v < SCHEMA_VERSION) return migrate(doc);
  return doc.state;
}
function migrate(doc) {
  // v1 stub prototype had no real puzzle state; start a fresh game instead of guessing.
  const s = newGame(doc.seed || 1, { cols: 3, rows: 3 }, 'practice');
  return s;
}
export function stateHash(state) {
  const core = {
    seed: state.seed, tick: state.tick, status: state.status,
    pieces: state.pieces.map(p => [p.id, p.placed ? p.placedCell : -1, p.rot]),
    moves: state.moves, inv: state.invalidActions, hints: state.hintsUsed, undos: state.undosUsed,
    score: score(state)
  };
  return fnv1a(JSON.stringify(core));
}

// Replay envelope: schema version, content version, seed, initial hash,
// ordered commands, periodic hashes, terminal result.
export function replay(seed, ruleset, mode, commands) {
  let state = newGame(seed, ruleset, mode);
  const initialHash = stateHash(state);
  const hashes = [initialHash];
  const seenIds = new Set();
  for (const cmd of commands) {
    if (cmd.id) {
      if (seenIds.has(cmd.id)) continue; // duplicate commands rejected idempotently
      seenIds.add(cmd.id);
    }
    state = applyCommand(state, cmd);
    hashes.push(stateHash(state));
  }
  return Object.freeze({ state, initialHash, hashes: Object.freeze(hashes), finalHash: stateHash(state), score: score(state) });
}
