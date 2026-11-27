import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productionProblems } from '../src/config';

test('produkcija: dev tajne i prekratke tajne zaustavljaju server; razvoj ih dozvoljava', () => {
  const dev = { jwtSecret: 'dev-jwt-secret-promijeni-u-produkciji', adminToken: 'dev-admin' };
  assert.deepEqual(productionProblems(dev, {}), []);
  const p = productionProblems(dev, { NODE_ENV: 'production' });
  assert.equal(p.length, 3);
  assert.deepEqual(productionProblems({ jwtSecret: 'kratko', adminToken: 'x'.repeat(30) }, { NODE_ENV: 'production', DATABASE_URL: 'postgres://x' }), ['JWT_SECRET je prekratak (najmanje 24 znaka)']);
  assert.deepEqual(productionProblems({ jwtSecret: 'a'.repeat(32), adminToken: 'b'.repeat(32) }, { NODE_ENV: 'production', DATABASE_URL: 'postgres://x' }), []);
});
