import assert from 'node:assert/strict';
import test from 'node:test';
import { page, oldSession, freshSession, flush, success } from './helpers/claim-page-harness.mjs';

test('06B actual page opens ready with zero submissions until an explicit Claim click', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession);
  await flush();
  assert.equal(p.requests.length, 0, 'opening a valid authenticated link must not submit');
  assert.equal(p.states.at(-1).status, 'ready');
  p.confirm();
  await flush();
  assert.equal(p.requests.length, 1);
  assert.equal(p.states.at(-1).status, 'claiming');
  p.requests[0].resolve(success());
  await flush();
  assert.equal(p.states.at(-1).status, 'success');
});

for (const mode of ['503', 'network', 'timeout']) {
  test(`06B uncertain ${mode} requires an explicit Try again; no refresh/event replay`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession);
    await flush();
    p.confirm();
    await flush();
    if (mode === '503') p.requests[0].resolve(Response.json({ success: false, code: 'TEMPORARY_FAILURE' }, { status: 503 }));
    if (mode === 'network') p.requests[0].reject(new Error('private synthetic provider detail'));
    if (mode === 'timeout') p.timeout();
    await flush();
    assert.equal(p.states.at(-1).status, 'uncertain');
    p.event('TOKEN_REFRESHED', freshSession);
    p.event('SIGNED_IN', freshSession);
    await flush();
    assert.equal(p.requests.length, 1);
    assert.equal(p.states.at(-1).status, 'uncertain');
    p.confirm();
    await flush();
    assert.equal(p.requests.length, 2, 'only this explicit retry may submit again');
    assert.equal(p.states.at(-1).status, 'claiming');
    if (mode === 'timeout') {
      assert.equal(p.requests[0].init.signal.aborted, true);
      p.requests[0].resolve(success());
      await flush();
      assert.equal(p.states.at(-1).status, 'claiming', 'late timed-out success cannot overwrite retry state');
    }
    p.requests[1].resolve(success());
    await flush();
    assert.equal(p.states.at(-1).status, 'success');
    assert.equal(JSON.stringify(p.states).includes('private synthetic'), false);
    assert.deepEqual(p.logs, []);
  });
}

for (const mode of ['503', 'network', 'timeout']) {
  for (const lifecycle of ['effect remount', 'full page refresh']) {
    test(`06B ${lifecycle} after settled ${mode} does not submit`, async t => {
      const first = page();
      first.event('INITIAL_SESSION', oldSession); await flush();
      first.confirm(); await flush();
      if (mode === '503') first.requests[0].resolve(Response.json({ success: false, code: 'TEMPORARY_FAILURE' }, { status: 503 }));
      if (mode === 'network') first.requests[0].reject(new Error('synthetic disconnect'));
      if (mode === 'timeout') first.timeout();
      await flush();
      assert.equal(first.states.at(-1).status, 'uncertain');
      let current = first;
      if (lifecycle === 'effect remount') first.remount();
      else { first.close(); current = page(); }
      t.after(current.close);
      current.event('INITIAL_SESSION', freshSession);
      current.event('TOKEN_REFRESHED', { ...freshSession, access_token: 'synthetic-next' });
      await flush();
      assert.equal(first.requests.length, 1);
      assert.equal(current.requests.length, lifecycle === 'effect remount' ? 1 : 0);
      assert.equal(current.states.at(-1).status, 'ready');
      current.confirm(); await flush();
      assert.equal(current.requests.length, lifecycle === 'effect remount' ? 2 : 1);
      current.requests.at(-1).resolve(success()); await flush();
      assert.equal(current.states.at(-1).status, 'success');
    });
  }
}

test('06B repeated clicks during a request produce exactly one POST', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession); await flush();
  p.confirm(); p.confirm(); p.confirm(); await flush();
  p.event('TOKEN_REFRESHED', freshSession);
  p.confirm(); await flush();
  assert.equal(p.requests.length, 1);
  assert.equal(p.states.at(-1).status, 'claiming');
  p.requests[0].resolve(success()); await flush();
  assert.equal(p.states.at(-1).status, 'success');
});

test('06B a stale button callback cannot confirm a different claim after URL change', async t => {
  const p = page(); t.after(p.close);
  p.event('INITIAL_SESSION', oldSession); await flush();
  const clickForOriginalLink = p.captureConfirm();
  p.changeToken('synthetic_new_claim');
  p.event('INITIAL_SESSION', oldSession); await flush();
  clickForOriginalLink(); await flush();
  assert.equal(p.requests.length, 0, 'an old button is not explicit confirmation for the new claim');
  p.confirm(); await flush();
  assert.equal(p.requests.length, 1);
  assert.equal(JSON.parse(p.requests[0].init.body).token, 'synthetic_new_claim');
  p.requests[0].resolve(success()); await flush();
});

for (const result of ['success', 'INVALID_OR_USED']) {
  test(`06B delayed duplicate click after ${result} cannot submit again under a refreshed session`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession); await flush();
    const delayedDuplicate = p.captureConfirm();
    p.confirm(); await flush();
    p.requests[0].resolve(result === 'success' ? success()
      : Response.json({ success: false, code: 'INVALID_OR_USED', error: 'synthetic invalid link' }, { status: 404 }));
    await flush();
    assert.equal(p.states.at(-1).status, result === 'success' ? 'success' : 'error');
    p.event('TOKEN_REFRESHED', freshSession); await flush();
    const settled = p.states.length;
    delayedDuplicate(); await flush();
    assert.equal(p.requests.length, 1, 'a completed or terminal claim is not an actionable retry state');
    assert.equal(p.states.length, settled);
  });
}

for (const transition of ['account change', 'remount', 'uncertain outcome']) {
  test(`06B a stale confirmation callback is invalid after ${transition}`, async t => {
    const p = page(); t.after(p.close);
    p.event('INITIAL_SESSION', oldSession); await flush();
    const oldConfirmation = p.captureConfirm();
    if (transition === 'account change') p.event('SIGNED_IN', { ...freshSession, user: { id: 'synthetic-other-user' } });
    if (transition === 'remount') { p.remount(); p.event('INITIAL_SESSION', freshSession); }
    if (transition === 'uncertain outcome') {
      p.confirm(); await flush();
      p.requests[0].reject(new Error('synthetic disconnect')); await flush();
      assert.equal(p.states.at(-1).status, 'uncertain');
    }
    await flush();
    const before = p.requests.length;
    oldConfirmation(); await flush();
    assert.equal(p.requests.length, before, 'confirmation must belong to the current rendered claim state');
    p.confirm(); await flush();
    assert.equal(p.requests.length, before + 1, 'the current Claim/Try again action remains usable');
    p.requests.at(-1).resolve(success()); await flush();
  });
}

test('06B sign-in checks and Auth transitions never stand in for Claim confirmation', async t => {
  const p = page(); t.after(p.close);
  p.initial.resolve({ data: { session: null }, error: null }); await flush();
  assert.equal(p.states.at(-1).status, 'auth_required');
  p.checkSession(); await flush();
  p.event('SIGNED_IN', freshSession); await flush();
  assert.equal(p.states.at(-1).status, 'ready');
  assert.equal(p.requests.length, 0);
  p.confirm(); await flush();
  assert.equal(p.requests.length, 1);
  p.requests[0].resolve(success()); await flush();
});
