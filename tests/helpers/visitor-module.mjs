import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { loadTsModule } from './load-ts-module.mjs';

export function visitorModule(path, mocks = {}, globals = {}) {
  return loadTsModule(path, {
    react: React,
    'react/jsx-runtime': jsx,
    'server-only': {},
    'next/link': { __esModule: true, default: ({ children, ...props }) => { delete props.prefetch; return React.createElement('a', props, children); } },
    'next/image': { __esModule: true, default: props => { const attributes = { ...props }; delete attributes.unoptimized; delete attributes.preload; delete attributes.priority; return React.createElement('img', attributes); } },
    ...mocks,
  }, { process: { env: { NODE_ENV: 'development', PAYMENT_PROVIDER: 'mollie', MOLLIE_API_KEY: 'test_' + 'x'.repeat(30) } }, ...globals });
}
