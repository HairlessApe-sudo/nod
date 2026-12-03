import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visitorModule } from './helpers/visitor-module.mjs';
import { EVENT } from './helpers/public-event-fixtures.mjs';

function component(path) {
  assert.ok(fs.existsSync(new URL('../' + path, import.meta.url)), 'Visitor component has not been implemented: ' + path);
  return visitorModule(path).module;
}

test('event card renders public date, safe detail navigation and missing-image fallback', () => {
  const { EventCard } = component('components/EventCard.tsx');
  const html = renderToStaticMarkup(React.createElement(EventCard, { event: { ...EVENT, name: '<Synthetic event>', capacity: 100 } }));
  assert.match(html, /&lt;Synthetic event&gt;/);
  assert.match(html, /href="\/events\/synthetic-event"/);
  assert.match(html, /Amsterdam/);
  // Missing event artwork falls back to the clearly generic NOD photo (or the neutral placeholder without assets).
  assert.match(html, /Generic Nerds of Darts gameplay photo|Event image placeholder/);
  assert.match(html, /Location not provided/);
  assert.doesNotMatch(html, /undefined|null|100 available|100 places|<Synthetic/);
});

for (const [state, label] of [[{ status: 'loading' }, 'Loading events'], [{ status: 'error' }, 'Events unavailable'], [{ status: 'success', events: [] }, 'No upcoming events']]) {
  test(`event list displays ${state.status} without invented events or provider diagnostics`, () => {
    const { EventList } = component('components/EventList.tsx');
    const html = renderToStaticMarkup(React.createElement(EventList, { state }));
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /Synthetic event|undefined|supabase|provider/);
    if (state.status === 'error') assert.match(html, /role="alert"/);
    if (state.status === 'loading') assert.match(html, /role="status"/);
  });
}
