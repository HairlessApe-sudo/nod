import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));

// Execute real local TS modules with explicit I/O mocks. This never loads dotenv,
// Node process globals, the real Supabase clients or an unrestricted require.
export function loadTsModule(relative, mocks = {}, extraGlobals = {}) {
  const cache = new Map();
  const logs = [];
  function load(filename) {
    const full = fs.realpathSync(filename);
    if (!full.startsWith(root + path.sep)) throw new Error('Test module escaped repository');
    const projectPath = path.relative(root, full).replaceAll(path.sep, '/');
    if (['lib/supabase.ts', 'lib/supabase-admin.ts', 'lib/ticket-claims.ts'].includes(projectPath)) {
      throw new Error('Real Supabase/secret-bearing modules are forbidden in unit tests');
    }
    if (cache.has(full)) return cache.get(full);
    const exports = {};
    cache.set(full, exports);
    const compiled = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
      fileName: full,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    vm.runInNewContext(compiled, {
      exports, module: { exports },
      URL, URLSearchParams, Request, Response, Headers, AbortController,
      setTimeout, clearTimeout, queueMicrotask,
      console: { error: (...args) => logs.push(args), log: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
      fetch: () => { throw new Error('Real network calls are forbidden in unit tests'); },
      ...extraGlobals,
      require: name => {
        if (Object.hasOwn(mocks, name)) return mocks[name];
        if (name.startsWith('@/lib/') || name.startsWith('@/components/') || name.startsWith('./') || name.startsWith('../')) {
          const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : path.resolve(path.dirname(full), name);
          const target = [base, base + '.ts', base + '.tsx'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
          if (target) return load(target);
        }
        throw new Error(`Unapproved test import: ${name}`);
      },
    }, { filename: full });
    return exports;
  }
  return { module: load(path.join(root, relative)), logs };
}
