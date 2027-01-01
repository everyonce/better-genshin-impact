const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi.js'), 'utf8'), ctx);

// Two reads of the same frame at Katheryne. The account number is synthetic.
// Full-screen rows use native pixels. Corner rows use pixels from the 3x crop.
const screen = [
  ["123456789",1730,1046,136,34]
];
const clipped = [
  ["E",508,129,55,63],
  ["Q",845,121,104,86],
  ["UID:123456789",481,201,540,39]
];
const aligned = [
  ["Q",843,72,107,91],
  ["E",507,83,57,63],
  ["UID:123456789",482,154,537,69]
];

// Bounding rectangles of white components relative to the account region.
const outlines = [
  [46,15,3,3],
  [46,8,3,3],
  [166,3,12,16],
  [157,3,5,16],
  [143,3,12,16],
  [130,3,11,16],
  [114,3,12,16],
  [99,3,11,16],
  [85,3,11,16],
  [72,3,11,16],
  [59,3,11,16],
  [30,3,13,15],
  [21,3,6,16],
  [5,3,13,16]
];

const guildExit = { step: 'explorationWaypointRelook', lookTowardGuildExit: true };
const img = { srcMat: { width: 1920, height: 1080 } };
const rows = data => data.map(([text, x, y, width, height]) => ({ text, x, y, width, height }));
const accounts = result => result.filter(row => /\d{9}/.test(row.text)).length;

// Exercise the read that the live adapter calls. Count OCR and pixel checks separately.
function read(request, { full = screen, bottom = aligned, shapes = outlines } = {}) {
  let checks = 0;
  const dispose = () => {};
  ctx.OpenCvSharp={OpenCvSharp:{
    Mat:function(){return {dispose,inRange(){checks++;return {dispose,findContoursAsArray:()=>shapes}}}},
    Scalar:function(){},Rect:function(){},
    Cv2:{boundingRect:([x,y,width,height])=>({x,y,width,height})},
    RetrievalModes:{},ContourApproximationModes:{}
   }};
  const crops = [];
  const result = ctx.actOneReadSkillPrompts(img, rows(full), request, (source, ...rect) => {
    assert.equal(source, img);
    crops.push(rect);
    return rows(rect[1] === 1000 ? bottom : clipped);
  });
  return { result, crops, checks };
}

test('read both skills and confirm one account at guild exit from a single strip', () => {
  const { result, crops, checks } = read(guildExit);
  assert.deepEqual(crops, [[1520, 1000, 390, 80]]);
  for (const key of ['E', 'Q']) {
    assert.ok(result.some(row => row.text === key && row.y >= 1020 && row.y < 1045), key);
  }
  assert.equal(checks, 1);
  assert.equal(accounts(result), 1);
});

test('leave other control reads unchanged, including their pixel cost', () => {
  for (const request of [
    undefined, { step: guildExit.step }, { ...guildExit, step: 'explorationWalk' }
  ]) {
    const { crops, checks, result } = read(request);
    assert.deepEqual(crops, [[1520, 985, 390, 80]]);
    assert.equal(checks, 0);
    assert.equal(accounts(result), 2);
  }
});

test('skip pixel verification when there is only one account row', () => {
  const { checks, result } = read(guildExit, { full: [] });
  assert.equal(accounts(result), 1);
  assert.equal(checks, 0);
});

test('preserve ambiguity if the outlines are missing or the numbers disagree', () => {
  const missing = read(guildExit, { shapes: [] });
  assert.equal(accounts(missing.result), 2);
  const full = screen.map(([text, ...rect]) => [text.replace('123456789', '123456780'), ...rect]);
  const conflict = read(guildExit, { full });
  assert.equal(accounts(conflict.result), 2);
  assert.equal(conflict.checks, 0);
});

// Later on the same route both reads included the prefix. The two boxes
// still contained all the ink. The background added a white mark 21 px
// beyond the end of the printed number.
function readWithMarks(shapes) {
  return read(guildExit, {
    full: [["UID: 123456789",1679,1044,187,33]],
    bottom: [["UID:123456789",484,158,535,64]],
    shapes
  });
}

test('allow a distant speck while still verifying every glyph', () => {
  const dusk = [...outlines, [199, 8, 1, 5]];
  for (const shapes of [dusk, [...dusk].reverse()]) {
    const { result, checks, crops } = readWithMarks(shapes);
    assert.equal(accounts(result), 1);
    assert.equal(checks, 1);
    assert.equal(crops.length, 1);
  }
});

test('keep both reads when nearby ink could belong to the text', () => {
  const end = Math.max(...outlines.map(([x, , w]) => x + w));
  const extra = [
    [[80, 3, 1, 1]],  // Inside both boxes.
    [[1, 3, 1, 5]],  // Left of the number.
    [[end + 3, 3, 5, 15]],  // Another digit.
    [[end + 30, 3, 5, 15]],  // Distant, but digit-sized.
    [[end + 18, 3, 1, 1]],  // Last pixel of another digit.
    [[end + 21, 3, 1, 5], [end + 4, 3, 1, 1]],  // One mark too close.
    [[end + 21, 3, 1, 5], [end + 23, 3, 1, 10]]  // Could form a full glyph.
  ];
  for (const marks of extra) {
    const { result } = readWithMarks([...marks, ...outlines]);
    assert.equal(accounts(result), 2, JSON.stringify(marks));
  }

  const missingLast = outlines.filter(([x, , width]) => x + width !== end);
  assert.equal(accounts(readWithMarks([...missingLast, [end + 21, 3, 1, 1]]).result), 2);
});
