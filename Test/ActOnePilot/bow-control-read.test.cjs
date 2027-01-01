'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const bgi = require('../../BetterGenshinImpact/User/JsScript/ActOnePilot/bgi');
const [camp] = require('./fixtures/r77-gate-watchtower.json');

const rows = camp.ocr.filter(r => !/^(R|E|Q|X|Space)$/.test(r.text.trim()));
const key = { text: 'R', x: 1719, y: 1033, w: 11, h: 14 };

test('confirm the sight on the current frame after the OCR checks pass', () => {
    let calls = 0;
    const read = sight => bgi.readBowControlFromScreen([...rows, key], () => {
        calls += 1;
        return sight;
    });
    assert.equal(read(true), true);
    for (const result of [false, null, 'true']) assert.equal(read(result), false);
    assert.equal(calls, 4);
});

test('incomplete, climbing or ambiguous controls still use enlarged OCR', () => {
    const candidates = [
        rows,
        [key],
        [...rows, { ...key, x: 930, y: 540 }],
        [...rows, key, { ...key, x: 1660 }],
        ...['E', 'Q', 'X', 'Space'].map(text => [...rows, key, { ...key, text, x: 1790 }])
    ];
    for (const screen of candidates) {
        assert.equal(bgi.readBowControlFromScreen(screen, () => {
            assert.fail('the ordinary crop is already required');
        }), false);
    }
});

test('an older or unavailable native reader falls back to enlarged OCR', () => {
    assert.equal(bgi.readBowControlFromScreen([...rows, key], () => {
        throw new TypeError('method unavailable');
    }), false);
});
