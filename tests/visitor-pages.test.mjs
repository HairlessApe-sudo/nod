import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { visitorModule } from './helpers/visitor-module.mjs';
import { EVENT, TICKET, publicClient } from './helpers/public-event-fixtures.mjs';

function page(path, state = { status: 'success', events: [EVENT], past: [] }) {
  assert.ok(fs.existsSync(new URL('../' + path, import.meta.url)), 'Visitor page has not been implemented: ' + path);
  let configReads = 0;
  const result = visitorModule(path, {
    '@/lib/public-events': { loadPublicEvents: async () => state, loadEventDetail: async () => state },
    '@/lib/supabase': { supabase: { from: () => {
      configReads++;
      return { select: () => ({ order: async () => ({ data: [{ key: 'configuration fixture', value: 'private configuration fixture' }], error: null }) }) };
    } } },
    'next/navigation': { notFound: () => { throw new Error('NOT_FOUND'); }, useRouter: () => ({ push() { throw new Error('SSR must not navigate'); } }) },
  });
  return { ...result, configReads: () => configReads };
}

test('homepage presents introduction, events and implemented participation paths without configuration diagnostics', async () => {
  const loaded = page('app/page.tsx');
  const html = renderToStaticMarkup(await loaded.module.default());
  assert.equal(loaded.configReads(), 0, 'public homepage must not read nod_config');
  for (const text of ['Nerds of Darts', 'Find a game day', 'More about NOD', 'Upcoming game days', 'Synthetic event', 'foam-dart', 'Frequently asked questions']) assert.ok(html.includes(text), text);
  assert.match(html, /href="\/events"/);
  assert.match(html, /href="\/about"/);
  assert.doesNotMatch(html, /NODDB|private configuration|Connection successful/);
  assert.equal(loaded.module.dynamic, 'force-dynamic');
});

test('events index renders the public discovery list and meaningful page heading', async () => {
  const loaded = page('app/events/page.tsx');
  const html = renderToStaticMarkup(await loaded.module.default());
  assert.match(html, /<h1[^>]*>Events<\/h1>/);
  assert.match(html, /Synthetic event/);
  assert.match(html, /href="\/events\/synthetic-event"/);
  assert.equal(loaded.module.dynamic, 'force-dynamic');
});

test('about page explains the community without invented history and links to participation', async () => {
  const loaded = page('app/about/page.tsx');
  const html = renderToStaticMarkup(await loaded.module.default());
  assert.match(html, /About NOD/);
  assert.match(html, /foam-dart/);
  assert.match(html, /href="\/events"/);
  assert.match(html, /href="\/signup"/);
  // NOD-19: 'founded in 2023' is stated on NOD's own site (nerdsofdarts.nl/about); invented claims stay forbidden.
  assert.doesNotMatch(html, /thousands|award-winning|best in|number one|\d+\+? (players|members|events)/i);
});

function detail(state = { status: 'success', event: EVENT, tickets: { status: 'success', ticketTypes: [TICKET] } }) {
  const legacy = publicClient({ data: EVENT, error: null }, { data: [TICKET], error: null });
  return visitorModule('app/events/[slug]/page.tsx', {
    '@/lib/public-events': { loadEventDetail: async () => state },
    '@/lib/supabase': { supabase: legacy.client },
    'next/navigation': { notFound: () => { throw new Error('NOT_FOUND'); }, useRouter: () => ({ push() { throw new Error('Unexpected SSR navigation'); } }) },
  }).module;
}

test('event detail provides Amsterdam date/time, imagery, ticket categories and selection anchor', async () => {
  const loaded = detail();
  const html = renderToStaticMarkup(await loaded.default({ params: Promise.resolve({ slug: EVENT.slug }) }));
  for (const text of [EVENT.name, TICKET.name, 'Amsterdam time', 'Choose tickets']) assert.ok(html.includes(text), text);
  assert.match(html, /Generic Nerds of Darts gameplay photo|Event image placeholder/);
  assert.match(html, /href="#tickets"/);
  assert.match(html, /id="tickets"/);
  assert.match(html, /12[.,]50/);
  assert.equal(loaded.dynamic, 'force-dynamic');
});

for (const [status, text] of [['error', 'Events unavailable'], ['success', 'No upcoming events']]) {
  for (const path of ['app/page.tsx', 'app/events/page.tsx']) {
    test(`${path} handles ${status} discovery without fabricated event cards`, async () => {
      const loaded = page(path, status === 'error' ? { status } : { status, events: [], past: [] });
      const html = renderToStaticMarkup(await loaded.module.default());
      assert.ok(html.includes(text));
      assert.doesNotMatch(html, /Synthetic event|private configuration/);
    });
  }
}

test('events page lists completed events under Past events with a finished label; homepage teaser stays upcoming-only', async () => {
  const done = { ...EVENT, id: 'done', slug: 'finished-day', name: 'Finished game day', status: 'completed', starts_at: '2029-11-01T10:00:00Z' };
  const state = { status: 'success', events: [], past: [done] };
  const events = renderToStaticMarkup(await page('app/events/page.tsx', state).module.default());
  for (const text of ['No upcoming events', 'Past events', 'Finished game day', 'Event finished']) assert.ok(events.includes(text), text);
  const home = renderToStaticMarkup(await page('app/page.tsx', state).module.default());
  assert.doesNotMatch(home, /Past events|Finished game day/);
});

test('unpublished or missing event detail uses not-found rather than leaking existence', async () => {
  await assert.rejects(() => detail({ status: 'not_found' }).default({ params: Promise.resolve({ slug: 'hidden' }) }), /NOT_FOUND/);
});

for (const state of [{ status: 'error' }, { status: 'success', event: EVENT, tickets: { status: 'error' } },
  { status: 'success', event: EVENT, tickets: { status: 'success', ticketTypes: [] } }]) {
  test(`detail handles ${state.status} / ${state.tickets?.status ?? 'no tickets'} safely`, async () => {
    const html = renderToStaticMarkup(await detail(state).default({ params: Promise.resolve({ slug: EVENT.slug }) }));
    assert.doesNotMatch(html, /undefined|null|private provider| available<\/span>/);
    if (state.status === 'error') assert.match(html, /Event unavailable/);
    else {
      assert.match(html, /Synthetic event/);
      assert.match(html, /Tickets (?:unavailable|currently unavailable)/);
    }
  });
}

test('visitor route fallback files render loading, not-found and safe retry states', async () => {
  for (const path of ['app/loading.tsx', 'app/events/loading.tsx']) {
    const html = renderToStaticMarkup(await page(path).module.default());
    assert.match(html, /role="status"/);
    assert.match(html, /Loading/);
  }
  const missing = renderToStaticMarkup(page('app/events/[slug]/not-found.tsx').module.default());
  assert.match(missing, /Event not found/);
  assert.match(missing, /href="\/events"/);
  const failure = renderToStaticMarkup(page('app/events/error.tsx').module.default({ error: new Error('private provider detail'), retry() {} }));
  assert.match(failure, /Try again/);
  assert.doesNotMatch(failure, /private provider detail/);
});

// NOD-19: event states are labelled and only published events with active online payments can sell.
function detailWith(event, env) {
  const legacy = publicClient({ data: event, error: null }, { data: [TICKET], error: null });
  return visitorModule('app/events/[slug]/page.tsx', {
    '@/lib/public-events': { loadEventDetail: async () => ({ status: 'success', event, tickets: { status: 'success', ticketTypes: event.status === 'published' ? [TICKET] : [] } }) },
    '@/lib/supabase': { supabase: legacy.client },
    'next/navigation': { notFound: () => { throw new Error('NOT_FOUND'); }, useRouter: () => ({ push() {} }) },
  }, env ? { process: { env } } : {}).module;
}
for (const [status, label] of [['cancelled', 'This event is cancelled'], ['completed', 'This event has finished']]) {
  test(`${status} events are labelled and offer no ticket selection`, async () => {
    const html = renderToStaticMarkup(await detailWith({ ...EVENT, status }).default({ params: Promise.resolve({ slug: EVENT.slug }) }));
    assert.ok(html.includes(label)); assert.doesNotMatch(html, /Choose tickets|12[.,]50/);
  });
}
test('production without activated payments says sales open soon instead of offering checkout', async () => {
  const html = renderToStaticMarkup(await detailWith({ ...EVENT, status: 'published' }, { NODE_ENV: 'production', VERCEL_ENV: 'production', PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: 'test_' + 'x'.repeat(30) }).default({ params: Promise.resolve({ slug: EVENT.slug }) }));
  assert.ok(html.includes('Online ticket sales open soon')); assert.doesNotMatch(html, /12[.,]50/);
});
