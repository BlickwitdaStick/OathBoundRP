'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, report, fingerprint } = require('./file-check');

test('names files that are different or missing, whatever their line endings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filecheck-'));
  try {
    fs.mkdirSync(path.join(root, 'gamemode'));
    const put = (f, text) => fs.writeFileSync(path.join(root, 'gamemode', f), text);
    put('a.js', 'one\ntwo\n'); put('b.js', 'new\n'); put('c.js', 'x\n');
    const files = {};
    for (const f of ['a.js', 'b.js', 'c.js']) files[`gamemode/${f}`] = fingerprint(path.join(root, 'gamemode', f));
    const lines = [];
    const logger = { log: (m) => lines.push(m), error: (m) => lines.push(m) };
    assert.equal(report(root, logger), null, 'no list yet');
    put('server-files.json', JSON.stringify({ made: '2026-12-28', files }));
    assert.deepEqual(report(root, logger).problems, []);
    assert.match(lines.at(-1), /OK: all 3/);

    put('a.js', 'one\r\ntwo\r\n'); put('b.js', 'old\n'); fs.unlinkSync(path.join(root, 'gamemode', 'c.js'));
    assert.deepEqual(check(root).problems.map((p) => [p.file, p.problem]), [['gamemode/b.js', 'different'], ['gamemode/c.js', 'missing']]);
    report(root, logger);
    assert.match(lines.join('\n'), /b\.js is DIFFERENT/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
