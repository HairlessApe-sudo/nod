import assert from 'node:assert/strict';
import test from 'node:test';
import { page, oldSession, freshSession, otherSession, ticket, success, flush } from './helpers/claim-page-harness.mjs';

// 06B supersedes the former automatic-claim/automatic-401-recovery assertions.
// Keep the SDK, remount, clear and account-race coverage, with explicit clicks.
test('actual page never automatically recovers a stale 401 after JWT refresh', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession); await flush();
  p.confirm(); await flush();
  p.event('TOKEN_REFRESHED', freshSession);
  p.requests[0].resolve(new Response(null, { status: 401 })); await flush();
  assert.equal(p.requests.length, 1);
  assert.equal(p.states.at(-1).status, 'ready');
  p.confirm(); await flush();
  assert.equal(p.requests.length, 2);
  assert.equal(p.requests[1].init.headers.Authorization, `Bearer ${freshSession.access_token}`);
  p.requests[1].resolve(success()); await flush();
  assert.equal(p.states.at(-1).status, 'success');
});

test('actual page refresh after a completed 401 only restores readiness', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession); await flush();
  p.confirm(); await flush();
  p.requests[0].resolve(new Response(null, { status: 401 })); await flush();
  assert.equal(p.states.at(-1).status, 'auth_required');
  p.event('SIGNED_IN', oldSession); await flush();
  assert.equal(p.states.at(-1).status, 'auth_required', 'rejected credentials must not become valid through repeated events');
  p.event('TOKEN_REFRESHED', freshSession); await flush();
  assert.equal(p.states.at(-1).status, 'ready');
  assert.equal(p.requests.length, 1);
});

for (const mode of ['returned', 'thrown']) {
  test(`actual page recovers ${mode} discovery failure to ready, never claiming`, async t => {
    const p = page(); t.after(p.close);
    if (mode === 'returned') p.initial.resolve({ data: { session: null }, error: new Error('private Auth failure') });
    else p.initial.reject(new Error('private Auth failure'));
    await flush();
    assert.equal(p.states.at(-1).status, 'session_error');
    p.checkSession(); await flush();
    assert.equal(p.requests.length, 0, 'rechecking Auth is not claim confirmation');
    p.event('INITIAL_SESSION', freshSession); await flush();
    assert.equal(p.states.at(-1).status, 'ready');
    assert.equal(p.requests.length, 0);
    p.confirm(); await flush();
    assert.equal(p.requests.length, 1);
    p.requests[0].resolve(success()); await flush();
    assert.equal(p.states.at(-1).status, 'success');
    assert.equal(JSON.stringify(p.states).includes('private Auth'), false);
  });
}

test('actual page ignores a stale Auth discovery failure once explicit claiming starts', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession); await flush();
  p.checkSession();
  p.confirm(); await flush();
  p.initial.reject(new Error('private stale Auth lookup'));
  await flush();
  assert.equal(p.states.at(-1).status, 'claiming');
  assert.equal(p.requests.length, 1);
  p.requests[0].resolve(success()); await flush();
  assert.equal(p.states.at(-1).status, 'success');
});

test('actual page preserves same-user confirmed success through SDK refreshes without replay', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession); await flush();
  p.confirm(); await flush();
  p.event('TOKEN_REFRESHED', freshSession);
  p.requests[0].resolve(success()); await flush();
  const settled = p.states.length;
  p.event('TOKEN_REFRESHED', { ...freshSession, access_token: 'synthetic-third' });
  p.event('SIGNED_IN', freshSession); await flush();
  assert.equal(p.requests.length, 1);
  assert.equal(p.states.length, settled);
  assert.deepEqual(JSON.parse(JSON.stringify(p.states.at(-1).ticket)), ticket);
});

test('actual page SDK lookup and delayed INITIAL_SESSION only become ready', async t => {
  const p = page(); t.after(p.close);
  p.initial.resolve({ data: { session: oldSession }, error: null }); await flush();
  assert.equal(p.states.at(-1).status, 'ready');
  p.event('INITIAL_SESSION', oldSession);
  p.event('TOKEN_REFRESHED', freshSession); await flush();
  assert.equal(p.requests.length, 0);
  p.confirm(); await flush();
  assert.equal(p.requests[0].init.headers.Authorization, `Bearer ${freshSession.access_token}`);
  p.requests[0].resolve(success()); await flush();
});

test('actual page does not roll credentials back to delayed startup snapshots', async t => {
  const p = page(); t.after(p.close);
  p.event('TOKEN_REFRESHED', freshSession);
  p.event('INITIAL_SESSION', oldSession);
  p.initial.resolve({ data: { session: oldSession }, error: null }); await flush();
  assert.equal(p.requests.length, 0);
  p.confirm(); await flush();
  assert.equal(p.requests[0].init.headers.Authorization, `Bearer ${freshSession.access_token}`);
  p.requests[0].resolve(new Response(null, { status: 401 })); await flush();
  assert.equal(p.requests.length, 1);
  assert.equal(p.states.at(-1).status, 'auth_required');
});

for (const response of ['success', '401']) {
  test(`actual page suppresses old-account ${response} and requires another account's own click`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession); await flush();
    p.confirm(); await flush();
    p.event('SIGNED_IN', otherSession); await flush();
    assert.equal(p.requests.length, 1, 'account switching is never claim confirmation');
    assert.equal(p.states.at(-1).status, 'ready');
    p.confirm(); await flush();
    assert.equal(p.requests.length, 2, 'different accounts cannot join an earlier claim');
    p.requests[1].resolve(success()); await flush();
    const settled = p.states.length;
    p.requests[0].resolve(response === 'success' ? success() : new Response(null, { status: 401 })); await flush();
    assert.equal(p.states.length, settled);
    assert.equal(p.requests.length, 2);
    assert.equal(p.states.at(-1).status, 'success');
  });

  test(`actual page signout suppresses pending ${response} and delayed startup snapshots`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession); await flush();
    p.confirm(); await flush();
    p.event('SIGNED_OUT', null);
    const settled = p.states.length;
    p.event('INITIAL_SESSION', oldSession);
    p.initial.resolve({ data: { session: oldSession }, error: null });
    p.requests[0].resolve(response === 'success' ? success() : new Response(null, { status: 401 })); await flush();
    assert.equal(p.states.length, settled);
    assert.equal(p.states.at(-1).status, 'auth_required');
    assert.equal(p.requests.length, 1);
  });
}

for (const transition of ['remount', 'signout']) {
  for (const result of ['success', '401', '503', '503-auth-body', 'network', 'timeout']) {
    test(`actual page explicit click coalesces unresolved old JWT after refresh and ${transition}: ${result}`, async t => {
      const p = page(); t.after(p.close);
      p.event('INITIAL_SESSION', oldSession); await flush();
      p.confirm(); await flush();
      p.event('TOKEN_REFRESHED', freshSession);
      if (transition === 'remount') {
        p.remount(); p.event('INITIAL_SESSION', freshSession);
      } else {
        p.event('SIGNED_OUT', null); p.event('SIGNED_IN', freshSession);
      }
      await flush();
      assert.equal(p.requests.length, 1);
      assert.equal(p.states.at(-1).status, 'ready', 'replacement journey requires a new explicit action');
      p.confirm(); await flush();
      assert.equal(p.requests.length, 1, 'explicit second click must join unresolved same-user work');
      assert.equal(p.states.at(-1).status, 'claiming');
      if (result === 'success') p.requests[0].resolve(success());
      if (result === '401') p.requests[0].resolve(new Response(null, { status: 401 }));
      if (result === '503') p.requests[0].resolve(Response.json({ success: false, code: 'TEMPORARY_FAILURE' }, { status: 503 }));
      if (result === '503-auth-body') p.requests[0].resolve(Response.json({ success: false, code: 'AUTH_REQUIRED', error: 'untrusted provider text' }, { status: 503 }));
      if (result === 'network') p.requests[0].reject(new Error('synthetic network failure'));
      if (result === 'timeout') p.timeout();
      await flush();
      assert.equal(p.requests.length, 1, 'no outcome can authorize automatic retry, including 401');
      if (result === 'success') assert.equal(p.states.at(-1).status, 'success');
      else if (result === '401') assert.equal(p.states.at(-1).status, 'ready');
      else assert.equal(p.states.at(-1).status, 'uncertain');
      p.event('TOKEN_REFRESHED', { ...freshSession, access_token: 'synthetic-third' });
      p.event('SIGNED_IN', freshSession); await flush();
      assert.equal(p.requests.length, 1);
    });
  }
}

for (const transition of ['signout', 'account']) {
  test(`actual page clears confirmed participant data immediately on ${transition}`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession); await flush();
    p.confirm(); await flush();
    p.requests[0].resolve(success()); await flush();
    assert.equal(p.states.at(-1).status, 'success');
    p.event(transition === 'signout' ? 'SIGNED_OUT' : 'SIGNED_IN', transition === 'signout' ? null : otherSession);
    assert.equal(p.states.at(-1).status, transition === 'signout' ? 'auth_required' : 'ready');
    assert.equal('ticket' in p.states.at(-1), false);
    p.event('INITIAL_SESSION', oldSession); await flush();
    assert.equal('ticket' in p.states.at(-1), false);
    assert.equal(p.requests.length, 1);
  });
}

for (const result of ['success', '401']) {
  test(`actual page token change suppresses late ${result} without submitting the new link`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession); await flush();
    p.confirm(); await flush();
    p.changeToken('synthetic_different_claim');
    p.event('INITIAL_SESSION', oldSession); await flush();
    assert.equal(p.states.at(-1).status, 'ready');
    assert.equal(p.requests.length, 1);
    const settled = p.states.length;
    p.requests[0].resolve(result === 'success' ? success() : new Response(null, { status: 401 })); await flush();
    assert.equal(p.states.length, settled);
    p.confirm(); await flush();
    assert.equal(p.requests.length, 2);
    assert.equal(JSON.parse(p.requests[1].init.body).token, 'synthetic_different_claim');
    p.requests[1].resolve(success()); await flush();
    assert.equal(p.states.at(-1).status, 'success');
  });
}

test('actual page disposal suppresses late response and unsubscribes Auth', async () => {
  const p = page();
  p.event('INITIAL_SESSION', oldSession); await flush();
  p.confirm(); await flush();
  p.close();
  const count = p.states.length;
  p.requests[0].resolve(success());
  p.initial.resolve({ data: { session: oldSession }, error: null }); await flush();
  assert.equal(p.states.length, count);
});
