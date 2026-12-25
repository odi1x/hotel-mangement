import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import apartmentsHandler from '../api/apartments.js';
import dailyCronHandler from '../api/cron/daily.js';

test('consolidated calendar routes load through existing API functions', () => {
  assert.equal(typeof apartmentsHandler, 'function');
  assert.equal(typeof dailyCronHandler, 'function');
});

test('Hobby deployment stays within the 12-function limit', () => {
  const files = readdirSync(new URL('../api', import.meta.url), { recursive: true })
    .filter((file) => String(file).endsWith('.js'));
  assert.ok(files.length <= 12, `Expected at most 12 API functions, found ${files.length}`);
  assert.equal(files.length, 11);
});
