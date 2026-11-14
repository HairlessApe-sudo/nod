import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTsModule } from './helpers/load-ts-module.mjs';

function view(state, extra = {}) {
  assert.ok(fs.existsSync(new URL('../components/TicketClaimResult.tsx', import.meta.url)), 'Typed claim result view has not been implemented');
  const { module } = loadTsModule('components/TicketClaimResult.tsx', {
    'react/jsx-runtime': jsx,
    'next/link': { __esModule: true, default: ({ children, ...props }) => { delete props.prefetch; return React.createElement('a', props, children); } },
  });
  return renderToStaticMarkup(React.createElement(module.TicketClaimResult, { state, onAuthenticate() {}, onConfirm() {}, onCheckSession() {}, ...extra }));
}
test('uncertain claim view explains possible success, history check and explicit Try again', () => {
  const html = view({ status: 'uncertain' });
  assert.match(html, /Claim outcome uncertain/);
  assert.match(html, /previous request may have succeeded/);
  assert.match(html, /ticket history before trying again/);
  assert.match(html, /Try again/);
  assert.match(html, /href="\/account"/);
});

test('active claim view is busy and its submission button is disabled', () => {
  const html = view({ status: 'claiming' });
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /button[^>]*disabled/);
  assert.doesNotMatch(html, />Claim ticket</);
});

test('session discovery failure offers a read-only sign-in check, not mutation retry', () => {
  const html = view({ status: 'session_error' });
  assert.match(html, /Could not check sign-in/);
  assert.match(html, /Check sign-in again/);
  assert.doesNotMatch(html, /Try again|previous request may have succeeded/);
});

test('real view buttons wire Claim/Try again to confirmation and sign-in check to observation only', () => {
  const { module } = loadTsModule('components/TicketClaimResult.tsx', {
    'react/jsx-runtime': jsx,
    'next/link': { __esModule: true, default: 'a' },
  });
  let confirmations = 0;
  let checks = 0;
  const onConfirm = () => { confirmations++; };
  const onCheckSession = () => { checks++; };
  const props = { onConfirm, onCheckSession, onAuthenticate() {} };
  const buttons = node => {
    if (Array.isArray(node)) return node.flatMap(buttons);
    if (!React.isValidElement(node)) return [];
    return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)];
  };
  for (const [status, label] of [['ready', 'Claim ticket'], ['uncertain', 'Try again']]) {
    const action = buttons(module.TicketClaimResult({ ...props, state: { status } })).find(b => b.props.children === label);
    assert.ok(action);
    assert.equal(action.props.onClick, onConfirm);
    action.props.onClick();
  }
  const authButtons = buttons(module.TicketClaimResult({ ...props, state: { status: 'auth_required' } }));
  authButtons.find(b => b.props.onClick === onCheckSession).props.onClick();
  assert.equal(confirmations, 2);
  assert.equal(checks, 1);
});

const ticket = { ticket_number: 12, event: { name: 'Fixture event', starts_at: '2030-01-01T10:00:00Z', ends_at: null }, player: { first_name: 'Fixture', last_name: 'Participant' } };

test('claim view renders the nested event, ticket and participant confirmation', () => {
  const html = view({ status: 'success', receipt: 'claimed', ticket });
  for (const text of ['Fixture event', 'Fixture Participant', '#12', 'Ticket claimed']) assert.ok(html.includes(text));
  assert.equal(html.includes('undefined'), false);
  assert.equal(html.includes('claim_token'), false);
});

test('claim view escapes untrusted event and participant markup', () => {
  const html = view({ status: 'success', receipt: 'claimed', ticket: {
    ...ticket, event: { ...ticket.event, name: '<script>synthetic()</script>' },
    player: { first_name: '<img src=x onerror=synthetic()>', last_name: 'Fixture' },
  } });
  assert.equal(html.includes('<script>synthetic'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('&lt;script&gt;'));
});

test('claim view explains same-session successful repeats without implying a new claim', () => {
  assert.match(view({ status: 'success', receipt: 'already_claimed_self', ticket }), /Already claimed in this session/);
});

test('claim view offers both authentication paths without embedding claim tokens in links', () => {
  const html = view({ status: 'auth_required' });
  assert.match(html, /Log in/);
  assert.match(html, /Create account/);
  assert.equal(html.includes('token='), false);
});

test('blocked return storage keeps the original tab and provides a noreferrer authentication fallback', () => {
  const html = view({ status: 'auth_required' }, { authInNewTab: true });
  assert.match(html, /Keep this original ticket tab open/);
  assert.match(html, /href="\/login"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.equal(html.includes('token='), false);
});

for (const [code, title] of [['INVALID_OR_USED', 'Invalid or used claim link'], ['EXPIRED', 'Claim link expired'], ['ALREADY_CLAIMED', 'Ticket already claimed'], ['PARTICIPANT_LINK_CONFLICT', 'Participant linked to another account'], ['TEMPORARY_FAILURE', 'Claim could not be confirmed']]) {
  test(`claim view displays safe ${code} state, not provider text or another participant`, () => {
    const html = view({ status: 'error', failure: { success: false, code, error: 'synthetic private other participant detail' } });
    assert.ok(html.includes(title));
    assert.equal(html.includes('private other participant'), false);
  });
}
