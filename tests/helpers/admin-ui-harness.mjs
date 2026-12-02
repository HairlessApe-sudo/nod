import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTsModule } from './load-ts-module.mjs';

export const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
export function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const Link = (props) => { const clean = { ...props }; delete clean.prefetch; return jsx.jsx('a', clean); };

// Actual TSX modules; only transport, Auth, navigation and hook scheduler are
// mocked. Persistent instance slots model rerenders, not a browser/React DOM.
export function ui(file, props, { respond = () => Response.json({ success: true }), session = { access_token: 'synthetic', user: { id: '10000000-0000-4000-8000-000000000001' } }, confirm = true, ssr = false } = {}) {
  const requests = [], confirmations = [], navigation = [], instances = new Map();
  let current, cursor, effects = [], authCalls = 0, tree, authListener;
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in current.slots)) current.slots[i] = typeof initial === 'function' ? initial() : initial; const instance = current; return [instance.slots[i], next => { instance.slots[i] = typeof next === 'function' ? next(instance.slots[i]) : next; }]; },
    useRef(initial) { const i = cursor++; return current.slots[i] ??= { current: initial }; },
    useEffect(fn, deps) { const i = cursor++; const old = current.slots[i]; if (!old || deps.some((d, j) => !Object.is(d, old.deps[j]))) { const instance = current; effects.push(() => { old?.cleanup?.(); instance.slots[i] = { deps, cleanup: fn() }; }); } },
  };
  const loaded = loadTsModule(file, {
    react: ssr ? React : hooks,
    'react/jsx-runtime': jsx,
    'next/link': { default: Link, __esModule: true },
    'next/navigation': { useRouter: () => ({ push: path => navigation.push(path) }) },
    '@/lib/supabase': { supabase: { auth: {
      getSession: async () => { authCalls++; return { data: { session }, error: null }; },
      onAuthStateChange: callback => { authListener=callback; return {data:{subscription:{unsubscribe(){authListener=null;}}}}; },
    } } },
  }, {
    fetch: async (url, init) => { requests.push({ url, init }); return respond(url, init, requests.length); },
    window: { confirm: message => { confirmations.push(message); return confirm; }, location: { reload: () => navigation.push('reload'), assign: path => navigation.push(path) } },
  });
  const Component = loaded.module.default ?? loaded.module.AdminWorkspace ?? loaded.module.AdminAccess;
  function walk(node, path = '0') {
    if (Array.isArray(node)) return node.map((n, i) => walk(n, path + '.' + (n?.key ?? i)));
    if (!React.isValidElement(node)) return node;
    if (node.key != null) path += ':' + node.key;
    if (typeof node.type === 'function') { current = instances.get(path) ?? { slots: [] }; instances.set(path, current); cursor = 0; return walk(node.type(node.props), path + '.c'); }
    return { ...node, props: { ...node.props, children: walk(node.props.children, path + '.k') } };
  }
  function render() { tree = walk(jsx.jsx(Component, props)); const pending = effects; effects = []; pending.forEach(f => f()); return tree; }
  function all(predicate, node = tree) { if (Array.isArray(node)) return node.flatMap(n => all(predicate, n ?? null)); if (!React.isValidElement(node)) return []; return [...(predicate(node) ? [node] : []), ...all(predicate, node.props.children ?? null)]; }
  function text(node = tree) { if (Array.isArray(node)) return node.map(n => text(n ?? null)).join(' '); if (React.isValidElement(node)) return text(node.props.children ?? null); return node == null || typeof node === 'boolean' ? '' : String(node); }
  const api = { render, all, text, requests, confirmations, navigation, logs: loaded.logs, get authCalls() { return authCalls; }, html: () => renderToStaticMarkup(jsx.jsx(Component, props)),
    authEvent(next) { session=next;authListener?.(next?'SIGNED_IN':'SIGNED_OUT',next);render(); },
    button(label) { const found = all(n => n.type === 'button' && text(n).replace(/\s+/g, ' ').trim() === label); if (found.length !== 1) throw new Error(`Expected button ${label}; found ${found.length}: ${text()}`); return found[0]; },
    field(name, value, checked) { const node = all(n => n.props.name === name)[0]; if (!node) throw new Error('Missing field: ' + name); node.props.onChange({ target: { value, checked } }); render(); },
    submit(index = 0) { return all(n => n.type === 'form')[index].props.onSubmit({ preventDefault() {} }); },
  };
  if (!ssr) render();
  return api;
}
