import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visitorModule } from './helpers/visitor-module.mjs';

test('root layout supplies skip navigation, shared shell and safe metadata without nested main', () => {
  const { module } = visitorModule('app/layout.tsx', {
    './globals.css': {},
    'geist/font/sans': { GeistSans: { variable: 'fixture-sans' } }, 'geist/font/mono': { GeistMono: { variable: 'fixture-mono' } },
    '@/components/SiteHeader': { __esModule: true, default: () => React.createElement('header', null, 'Fixture site header') },
    '@/components/SiteFooter': { __esModule: true, default: () => React.createElement('footer', null, 'Fixture site footer') },
  });
  const html = renderToStaticMarkup(React.createElement(module.default, null, React.createElement('main', null, 'Fixture content')));
  assert.match(html, /href="#main-content"/);
  assert.match(html, /id="main-content"/);
  assert.match(html, /Fixture site header/);
  assert.match(html, /Fixture site footer/);
  assert.equal((html.match(/<main[ >]/g) ?? []).length, 1);
  assert.equal(module.metadata.title, 'Nerds of Darts');
  assert.equal(module.metadata.referrer, 'no-referrer');
});

test('secondary-control border meets non-text contrast against the temporary background', () => {
  const css = fs.readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  const color = key => css.split('--' + key + ':')[1]?.match(/#[0-9a-fA-F]{6}/)?.[0];
  const luminance = hex => {
    assert.ok(hex, 'Expected a defined temporary color token');
    const linear = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return linear.reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  };
  const [low, high] = [luminance(color('background')), luminance(color('visitor-border'))].sort((a, b) => a - b);
  assert.ok((high + 0.05) / (low + 0.05) >= 3, 'Interactive border must meet 3:1 contrast');
});

test('visitor styles define keyboard focus, skip-link reveal and touch-friendly controls', () => {
  const css = fs.readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  for (const pattern of [/\.visitor-container/, /:focus-visible/, /\.skip-link:focus/, /min-height:\s*44px/]) assert.match(css, pattern);
  assert.doesNotMatch(css, /overflow-x:\s*hidden/);
});
