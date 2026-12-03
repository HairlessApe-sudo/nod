import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const { parseRecoveryLink, passwordProblem, recoveryErrorMessage, MIN_PASSWORD_LENGTH } = loadTsModule('lib/password-recovery.ts').module;
const J = v => JSON.parse(JSON.stringify(v));

test('recovery links: implicit tokens, PKCE code, expired and invalid links are told apart', () => {
  const base = 'https://nod.example/reset-password';
  assert.deepEqual(J(parseRecoveryLink(`${base}#access_token=a.b.c&refresh_token=r&type=recovery`)), { kind: 'tokens' });
  assert.deepEqual(J(parseRecoveryLink(`${base}?code=0f2c1d9e-1234-4abc-9def-001122334455`)), { kind: 'code', code: '0f2c1d9e-1234-4abc-9def-001122334455' });
  assert.deepEqual(J(parseRecoveryLink(`${base}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`)), { kind: 'error', reason: 'expired' });
  assert.deepEqual(J(parseRecoveryLink(`${base}?error=server_error&error_code=unexpected_failure`)), { kind: 'error', reason: 'invalid' });
  assert.deepEqual(J(parseRecoveryLink(`${base}?code=<script>`)), { kind: 'error', reason: 'invalid' });
  assert.deepEqual(J(parseRecoveryLink(`${base}#access_token=a&type=signup`)), { kind: 'none' }, 'only recovery links unlock the form');
  assert.deepEqual(J(parseRecoveryLink(base)), { kind: 'none' }, 'a plain visit (even when signed in) cannot change the password');
});

test('new passwords need a minimum length and matching confirmation', () => {
  assert.match(passwordProblem('short', 'short'), new RegExp(String(MIN_PASSWORD_LENGTH)));
  assert.match(passwordProblem('a-long-enough-pass', 'different-value!!'), /match/);
  assert.equal(passwordProblem('a-long-enough-pass', 'a-long-enough-pass'), null);
  assert.match(passwordProblem('x'.repeat(73), 'x'.repeat(73)), /72/);
});

test('errors are friendly and never reveal whether an account exists', () => {
  assert.match(recoveryErrorMessage({ code: 'same_password' }), /not used/);
  assert.match(recoveryErrorMessage({ code: 'weak_password' }), /weak/);
  assert.match(recoveryErrorMessage({ status: 429 }), /Too many/);
  assert.match(recoveryErrorMessage({ code: 'session_not_found' }), /expired/);
  for (const e of [{ code: 'user_not_found' }, { message: 'User not found' }, null]) assert.doesNotMatch(recoveryErrorMessage(e), /not found|no account|exist/i);
});

test('recovery pages are wired: login links to it, reset strips the link and signs out everywhere, pages are not indexed', () => {
  const login = fs.readFileSync(new URL('../app/login/page.tsx', import.meta.url), 'utf8');
  assert.match(login, /href="\/forgot-password"[^>]*>Forgot password\?/);
  const forgot = fs.readFileSync(new URL('../app/forgot-password/page.tsx', import.meta.url), 'utf8');
  assert.match(forgot, /resetPasswordForEmail\(/); assert.match(forgot, /\/reset-password/);
  assert.match(forgot, /If an account exists/);
  const reset = fs.readFileSync(new URL('../app/reset-password/page.tsx', import.meta.url), 'utf8');
  assert.match(reset, /history\.replaceState\(null, "", "\/reset-password"\)/);
  assert.match(reset, /updateUser\(\{ password \}\)/);
  assert.match(reset, /signOut\(\{ scope: "global" \}\)/);
  const robots = fs.readFileSync(new URL('../app/robots.ts', import.meta.url), 'utf8');
  assert.match(robots, /"\/forgot-password", "\/reset-password"/);
});
