'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('all inline application scripts parse without syntax errors', () => {
  const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  let checked = 0;
  scripts.forEach((match, index) => {
    if (/\bsrc\s*=/.test(match[1]) || !match[2].trim()) return;
    assert.doesNotThrow(() => new vm.Script(match[2], { filename: 'index.html#script-' + index }),
      'inline script ' + index + ' must parse');
    checked++;
  });
  assert.ok(checked >= 10, 'expected to parse the application script blocks');
});
