import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { visitorModule } from './helpers/visitor-module.mjs';

test('Carlo asset slots resolve to small local placeholders and documented directories', () => {
  const { VISITOR_ASSETS } = visitorModule('lib/visitor-content.ts').module;
  assert.equal(VISITOR_ASSETS.logo, null, 'no unapproved permanent logo');
  for (const path of [VISITOR_ASSETS.hero, VISITOR_ASSETS.eventPlaceholder]) {
    const file = new URL('../public' + path, import.meta.url);
    assert.ok(fs.existsSync(file), 'Missing placeholder: ' + path);
    const svg = fs.readFileSync(file, 'utf8');
    assert.match(svg, /placeholder/i);
    assert.doesNotMatch(svg, /<script|https?:\/\/(?!www\.w3\.org)|<image|onload=/i);
    assert.ok(fs.statSync(file).size < 4096, 'placeholders must stay lightweight');
  }
  for (const directory of ['branding', 'events', 'illustrations']) assert.ok(fs.existsSync(new URL('../public/' + directory + '/README.md', import.meta.url)));
});
