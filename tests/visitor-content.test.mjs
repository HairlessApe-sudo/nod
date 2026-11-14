import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';

test('visitor image sources allow public assets, not credentials, query tokens or active URL schemes', () => {
  assert.ok(fs.existsSync(new URL('../lib/visitor-content.ts', import.meta.url)), 'Visitor asset configuration has not been implemented');
  const { publicImageSource, eventHref } = loadTsModule('lib/visitor-content.ts').module;
  for (const value of ['/events/example.webp', 'https://images.example.invalid/example.jpg']) assert.equal(publicImageSource(value), value);
  for (const value of [null, '', '//external.invalid/image.svg', 'javascript:alert(1)', 'data:image/svg+xml,fixture', '/api/private.jpg',
    '/events/../private.jpg', '/events/%2e%2e/private.jpg', 'https://user:password@example.invalid/image.jpg',
    'https://images.example.invalid/image.jpg?token=private', 'https://images.example.invalid/image.jpg#private', ' http://example.invalid/image.jpg']) {
    assert.equal(publicImageSource(value), null);
  }
  assert.equal(eventHref('event-name'), '/events/event-name');
  assert.equal(eventHref('fixture/escape?query'), '/events/fixture%2Fescape%3Fquery');
});
