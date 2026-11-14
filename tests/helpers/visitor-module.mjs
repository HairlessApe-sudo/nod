import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { loadTsModule } from './load-ts-module.mjs';

export function visitorModule(path, mocks = {}, globals = {}) {
  return loadTsModule(path, {
    react: React,
    'react/jsx-runtime': jsx,
    'next/link': { __esModule: true, default: ({ children, ...props }) => { delete props.prefetch; return React.createElement('a', props, children); } },
    'next/image': { __esModule: true, default: props => { const attributes = { ...props }; delete attributes.unoptimized; delete attributes.preload; return React.createElement('img', attributes); } },
    ...mocks,
  }, globals);
}
