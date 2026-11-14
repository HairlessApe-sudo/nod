import assert from 'node:assert/strict';
import * as jsx from 'react/jsx-runtime';
import { loadTsModule } from './load-ts-module.mjs';

export const oldSession = { access_token: 'synthetic-old', user: { id: 'synthetic-user' } };
export const freshSession = { ...oldSession, access_token: 'synthetic-fresh' };
export const otherSession = { access_token: 'synthetic-other', user: { id: 'synthetic-other-user' } };
export const ticket = { ticket_number: 12, event: { name: 'Fixture', starts_at: '2030-01-01T10:00:00Z', ends_at: null }, player: { first_name: 'Fixture', last_name: 'Participant' } };
export const success = () => Response.json({ success: true, ticket });
export const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
function deferred() { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

// Execute the actual page, effect, handler, journey and HTTP client. Only hooks,
// navigation, Auth and transport are synthetic. This is not a browser/React
// scheduler test: remount explicitly replays cleanup/setup; refresh uses a new VM.
export function page() {
  const states = [];
  const requests = [];
  const navigations = [];
  const initial = deferred();
  const timers = new Map();
  let listener;
  let effect;
  let cleanup;
  let view;
  let unsubscribed = false;
  let token = 'synthetic_claim_token';
  const refs = [];
  let refIndex = 0;
  const values = [];
  let stateIndex = 0;
  const { module, logs } = loadTsModule('app/claim-ticket/page.tsx', {
    react: {
      Suspense: 'suspense',
      useState: value => {
        const slot = stateIndex++;
        if (!(slot in values)) values[slot] = value;
        return [values[slot], next => {
          values[slot] = typeof next === 'function' ? next(values[slot]) : next;
          if (values[slot] && typeof values[slot] === 'object' && 'state' in values[slot]) states.push(values[slot].state);
        }];
      },
      useRef: value => { const slot = refIndex++; return refs[slot] ??= { current: value }; },
      useEffect: fn => { effect = fn; },
    },
    'react/jsx-runtime': jsx,
    'next/navigation': { useSearchParams: () => new URLSearchParams({ token }), useRouter: () => ({ push: target => navigations.push(target) }) },
    '@/components/TicketClaimResult': { TicketClaimResult() {} },
    '@/lib/supabase': { supabase: { auth: {
      getSession: () => initial.promise,
      onAuthStateChange: fn => { listener = fn; return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } }; },
    } } },
  }, {
    setTimeout: (fn, ms) => { const id = {}; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: (url, init) => {
      assert.equal(url, '/api/tickets/claim');
      const response = deferred();
      requests.push({ init, ...response });
      return response.promise;
    },
  });
  function renderView() { refIndex = 0; stateIndex = 0; view = module.default().props.children.type(); }
  function render() { renderView(); cleanup = effect(); }
  render();
  return { states, requests, initial, logs, navigations,
    confirm: () => { renderView(); return view.props.onConfirm(); },
    captureConfirm: () => { renderView(); return view.props.onConfirm; },
    checkSession: () => { renderView(); return view.props.onCheckSession(); },
    timeout: () => { assert.equal(timers.size, 1); const timer = [...timers.values()][0]; assert.equal(timer.ms, 15000); timer.fn(); },
    remount: () => { cleanup(); assert.equal(unsubscribed, true); unsubscribed = false; cleanup = effect(); },
    changeToken: value => { cleanup(); unsubscribed = false; token = value; render(); },
    event: (event, session) => listener(event, session),
    close: () => { cleanup(); assert.equal(unsubscribed, true); },
  };
}
