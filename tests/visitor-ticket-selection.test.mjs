import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visitorModule } from './helpers/visitor-module.mjs';
import { EVENT, TICKET } from './helpers/public-event-fixtures.mjs';

const buttons = node => {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!React.isValidElement(node)) return [];
  return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)];
};

test('ticket selection has named touch controls and does not promise inventory or reservation', () => {
  const { module } = visitorModule('components/TicketSelector.tsx', { 'next/navigation': { useRouter: () => ({ push() { throw new Error('Unexpected SSR navigation'); } }) } });
  const html = renderToStaticMarkup(React.createElement(module.default, { eventId: EVENT.id, ticketTypes: [{ ...TICKET, quantity_available: 5 }] }));
  assert.match(html, /aria-label="Increase quantity for Synthetic category"/);
  assert.match(html, /aria-label="Decrease quantity for Synthetic category"/);
  assert.match(html, /does not reserve/);
  assert.doesNotMatch(html, /5 available/);
});

test('explicit ticket selection preserves the existing checkout query contract without creating an order', () => {
  let quantities = {};
  const navigations = [];
  const { module } = visitorModule('components/TicketSelector.tsx', {
    react: { useState: () => [quantities, next => { quantities = typeof next === 'function' ? next(quantities) : next; }], useMemo: fn => fn() },
    'next/navigation': { useRouter: () => ({ push: url => navigations.push(url) }) },
  });
  const render = () => module.default({ eventId: EVENT.id, ticketTypes: [TICKET] });
  const increase = buttons(render()).find(b => b.props['aria-label'] === `Increase quantity for ${TICKET.name}`);
  assert.ok(increase);
  increase.props.onClick();
  const selected = render();
  buttons(selected).find(b => b.props.children === 'Continue to player details').props.onClick();
  assert.equal(navigations.length, 1);
  const target = new URL(navigations[0], 'https://fixture.example.invalid');
  assert.equal(target.pathname, '/checkout');
  assert.equal(target.searchParams.get('event'), EVENT.id);
  assert.equal(target.searchParams.get('items'), TICKET.id + ':1');
});
