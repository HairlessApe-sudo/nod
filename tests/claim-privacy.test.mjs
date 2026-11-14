import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const handle = '00000000-0000-4000-8000-000000000777';
for (const route of ['claim-ticket', 'login', 'signup']) {
  test(`${route} sets no-referrer and no-index metadata`, () => {
    const { metadata } = loadTsModule(`app/${route}/layout.tsx`).module;
    assert.equal(metadata.referrer, 'no-referrer');
    assert.equal(metadata.robots.index, false);
    assert.equal(metadata.robots.follow, false);
  });

  test(`${route} server-rendered markup never exposes the claim query or starts Auth/claim I/O`, () => {
    let requests = 0;
    const forbidden = () => { requests++; throw new Error('Rendering must not perform Auth or claim I/O'); };
    const { module, logs } = loadTsModule(`app/${route}/page.tsx`, {
      react: React, 'react/jsx-runtime': jsx,
      '@/lib/supabase': { supabase: { auth: { getSession: forbidden, signUp: forbidden, signInWithPassword: forbidden, onAuthStateChange: forbidden } } },
      'next/navigation': { useRouter: () => ({ push() {}, replace() {} }), useSearchParams: () => new URLSearchParams({ token: 'synthetic_private_claim_token', return: handle }) },
      'next/link': { __esModule: true, default: ({ children, ...props }) => { delete props.prefetch; return React.createElement('a', props, children); } },
    });
    const html = renderToStaticMarkup(React.createElement(module.default));
    assert.equal(html.includes('synthetic_private_claim_token'), false);
    assert.equal(html.includes('token='), false);
    assert.equal(requests, 0);
    assert.equal(logs.length, 0);
    if (route === 'login') assert.ok(html.includes('/signup?return='));
    if (route === 'signup') assert.ok(html.includes('/login?return='));
  });
}
