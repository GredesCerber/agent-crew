import test from 'node:test';
import assert from 'node:assert/strict';
import { total } from '../src/total.js';
test('adds only the numbers', () => assert.equal(total([1, 'x', 2]), 3));
