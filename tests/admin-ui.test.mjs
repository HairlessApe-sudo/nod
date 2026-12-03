import test from 'node:test';
import assert from 'node:assert/strict';
import { ui, flush, deferred } from './helpers/admin-ui-harness.mjs';
const access = 'components/admin/AdminAccess.tsx';
const workspace = 'components/admin/AdminWorkspace.tsx';
const id = '11111111-1111-4111-8111-111111111111';
const location = { id, version: 2, name: 'Hall', address: 'Main street', city: null, postal_code: null, country: null, description: null, map_url: null, active: true };
const event = { id, version: 4, name: 'Battle', slug: 'battle', short_description: null, description: 'Darts', starts_at: '2030-01-01T12:00:00Z', ends_at: null, capacity: 20, status: 'draft', catering_included: false, featured_image_url: null, location_id: id, event_type: 'competition', registration_opens_at: null, registration_closes_at: null, organizer_notes: null, location_name: 'Hall', location_address: 'Main street' };
const ticket = { id, event_id: id, version: 3, name: 'Standard', description: null, price_cents: 1000, quantity_available: 20, sales_start: null, sales_end: null, active: true, catering_included: false };

test('admin data requests require the current Auth bearer, not an old HttpOnly page cookie',async()=>{
 const page=ui(workspace,{section:['events']},{session:{access_token:'current-account-token'},respond:()=>Response.json({success:true,events:[],page:1,hasMore:false})});
 await flush();page.render();assert.equal(page.requests[0].init.headers.Authorization,'Bearer current-account-token');assert.ok(page.authCalls>0);
 const signedOut=ui(workspace,{section:['events']},{session:null});await flush();signedOut.render();assert.equal(signedOut.requests.length,0);assert.match(signedOut.text(),/Sign in/);
});

test('sign-out and account change immediately hide private admin data without mutation replay',async()=>{
 for(const next of [null,{access_token:'other',user:{id:'99999999-9999-4999-8999-999999999999'}}]){
  const page=ui(workspace,{section:['events']},{respond:()=>Response.json({success:true,events:[event],page:1,hasMore:false})});await flush();page.render();assert.match(page.text(),/Battle/);
  page.authEvent(next);await flush();page.render();assert.doesNotMatch(page.text(),/Battle/);assert.match(page.text(),/verify|Sign in/i);assert.equal(page.requests.filter(r=>r.init.method!=='GET').length,0);
 }
});

test('sign-out then new sign-in requires explicit current-session verification before a fresh workspace', async () => {
 const next = { access_token: 'new-sdk-token', user: { id: '99999999-9999-4999-8999-999999999999' } };
 const hold = deferred();
 let denied = true;
 const page = ui(workspace, { section: ['events'] }, { respond: (url) => url === '/api/admin/session'
  ? denied ? Response.json({ success: false }, { status: 403 }) : hold.promise
  : Response.json({ success: true, events: [event], hasMore: false }) });
 await flush(); page.render(); assert.match(page.text(), /Battle/);
 page.authEvent(null); await flush(); page.render();
 assert.doesNotMatch(page.text(), /Battle/);
 await page.button('Verify admin access').props.onClick(); page.render();
 assert.equal(page.requests.length, 1); assert.match(page.text(), /Sign in first/);
 page.authEvent(next); await flush(); page.render();
 assert.doesNotMatch(page.text(), /Battle/); assert.equal(page.requests.length, 1);
 assert.ok(page.all(n => n.type === 'a' && n.props.href === '/login').length);
 await page.button('Verify admin access').props.onClick(); page.render();
 assert.match(page.text(), /Forbidden/); assert.doesNotMatch(page.text(), /Battle/);
 assert.deepEqual(page.navigation, []);
 denied = false;
 const click = page.button('Verify admin access').props.onClick;
 const first = click(); const second = click(); await flush(); page.render();
 assert.equal(page.button('Verifying…').props.disabled, true);
 assert.deepEqual(page.navigation, []); assert.doesNotMatch(page.text(), /Battle/);
 const handshakes = page.requests.filter(r => r.url === '/api/admin/session');
 assert.equal(handshakes.length, 2);
 for (const { init } of handshakes) { assert.equal(init.method, 'POST'); assert.equal(init.headers.Authorization, 'Bearer new-sdk-token'); }
 hold.resolve(Response.json({ success: true })); await Promise.all([first, second]);
 assert.deepEqual(page.navigation, ['reload']);
 // Simulate the full reload only after the successful handshake, with fresh hook state.
 const fresh = ui(workspace, { section: ['events'] }, { session: next, respond: () => Response.json({ success: true, events: [{ ...event, name: 'Fresh account event' }], hasMore: false }) });
 assert.doesNotMatch(fresh.text(), /Battle|Fresh account event/);
 await flush(); fresh.render(); assert.match(fresh.text(), /Fresh account event/); assert.doesNotMatch(fresh.text(), /Battle/);
 assert.equal(fresh.requests.length, 1); assert.equal(fresh.requests[0].init.method, 'GET');
 assert.equal(fresh.requests[0].init.headers.Authorization, 'Bearer new-sdk-token');
 assert.equal(page.requests.filter(r => r.init.method !== 'GET' && r.url !== '/api/admin/session').length, 0);
});

 test('workspace SSR is private pending state and dashboard GET reports real counts without mutation', async () => {
  const server = ui(workspace, { section: [] }, { ssr: true });
  assert.match(server.html(), /Administration/);
  assert.equal(server.requests.length, 0);
  const page = ui(workspace, { section: [] }, { respond: () => Response.json({ success: true, counts: { upcoming: 7, draft: 2, published: 3, completed: 4 }, events: [event], warnings: ['SQL pending'] }) });
  await flush(); page.render();
  assert.match(page.text(), /Upcoming 7/);
  assert.match(page.text(), /SQL pending/);
  assert.match(page.text(), /Battle/);
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, '/api/admin/dashboard');
  for (const { init } of page.requests) { assert.equal(init.method, 'GET'); assert.equal(init.cache, 'no-store'); assert.equal(init.credentials, 'include'); assert.equal(init.referrerPolicy, 'no-referrer'); }
  assert.equal(page.all(n => n.type === 'a' && n.props.href === '/events/battle').length, 0);
 });

 test('read errors hide diagnostics, distinguish denial and missing RPC without automatic retry', async () => {
  for (const [status, expected] of [[401, /Sign in/], [403, /Forbidden/], [503, /unavailable/]]) {
    const page = ui(workspace, { section: ['events'] }, { respond: () => Response.json({ error: 'SECRET nod_admin_events raw SQL customer@example.test' }, { status }) });
    await flush(); page.render();
    assert.match(page.text(), expected);
    assert.doesNotMatch(page.text(), /SECRET|customer@|nod_admin_events/);
    assert.equal(page.requests.length, 1);
  }
 });

 test('events and registration paginate GET-only and registration renders allowlisted non-PII fields', async () => {
  const page = ui(workspace, { section: ['events'] }, { respond: () => Response.json({ success: true, events: [{ ...event, status: 'published' }], page: 1, hasMore: true }) });
  await flush(); page.render();
  assert.equal(page.all(n => n.type === 'a' && n.props.href === '/events/battle').length, 1);
  page.button('Next page').props.onClick(); page.render(); await flush(); page.render();
  assert.match(page.requests[1].url, /page=2/);
  const registrations = ui(workspace, { section: ['events', id, 'registrations'] }, { respond: () => Response.json({ success: true, page: 1, hasMore: true, registrations: [{ order_number: 12, category_name: 'Standard', quantity: 2, order_status: 'paid', inventory_state: 'committed', payment_state: 'paid', email: 'SECRET@example.test', customer_name: 'SECRET', provider_id: 'SECRET' }] }) });
  await flush(); registrations.render();
  assert.match(registrations.text(), /Standard/);
  assert.match(registrations.text(), /committed/);
  assert.doesNotMatch(registrations.text(), /SECRET|@example/);
  registrations.button('Next page').props.onClick(); registrations.render(); await flush();
  assert.match(registrations.requests[1].url, /registrations\?page=2/);
 });

test('event create form has every field, explicit draft save sanitizes nullable values and blocks double submission', async () => {
  const hold = deferred();
  const page = ui(workspace, { section: ['events', 'new'] }, { respond: (url, init) => init.method === 'GET' ? Response.json({ success: true, locations: [location], page: 1, hasMore: true }) : hold.promise });
  await flush(); page.render();
  assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 0);
  for (const key of Object.keys(event).filter(k => !['id', 'version', 'location_name', 'location_address'].includes(k))) assert.equal(page.all(n => n.props.name === key).length, 1, key);
  // NOD-20: organisers pick dates in Amsterdam time; the browser never asks for ISO offsets.
  assert.match(page.text(), /Amsterdam time/);
  assert.equal(page.all(n => n.props.type === 'datetime-local').length, 4);
  page.field('name', '  New battle  '); page.field('slug', 'new-battle'); page.field('starts_at', '2030-01-01T12:00'); page.field('capacity', '25'); page.field('location_id', id); page.field('organizer_notes', '  Private operations  ');
  const submit = page.all(n => n.type === 'form')[0].props.onSubmit;
  const first = submit({ preventDefault() {} }); const second = submit({ preventDefault() {} }); await flush();
  const writes = page.requests.filter(r => r.init.method !== 'GET'); assert.equal(writes.length, 1);
  assert.equal(writes[0].url, '/api/admin/events'); assert.equal(writes[0].init.method, 'POST');
  const body = JSON.parse(writes[0].init.body);
  assert.deepEqual(Object.keys(body), ['event']);
  assert.equal(body.event.name, 'New battle'); assert.equal(body.event.starts_at, '2030-01-01T12:00:00+01:00'); assert.equal(body.event.short_description, null); assert.equal(body.event.ends_at, null); assert.equal(body.event.capacity, 25); assert.equal(body.event.catering_included, false); assert.equal(body.event.status, 'draft'); assert.equal(body.event.organizer_notes, 'Private operations');
  assert.deepEqual(Object.keys(body.event).sort(), Object.keys(event).filter(k => !['id', 'version', 'location_name', 'location_address'].includes(k)).sort());
  hold.resolve(Response.json({ success: true, event: { ...event, ...body.event } })); await Promise.all([first, second]);
  assert.deepEqual(page.navigation, [`/admin/events/${id}`]);
});

test('draft cancellation is terminal and requires explicit confirmation',async()=>{
 const page=ui(workspace,{section:['events',id]},{confirm:false,respond:url=>Response.json(url.includes('locations')?{success:true,locations:[location]}:{success:true,event,ticketTypes:[]})});
 await flush();page.render();await flush();page.render();page.field('status','cancelled');await page.submit();assert.equal(page.confirmations.length,1);assert.equal(page.requests.filter(r=>r.init.method!=='GET').length,0);
});

test('event edits confirm unpublish/completion, preserve stale form and optimistic version on 409', async () => {
  const page = ui(workspace, { section: ['events', id] }, { respond: (url, init) => init.method !== 'GET' ? Response.json({ error: 'SECRET stale SQL' }, { status: 409 }) : url.includes('locations') ? Response.json({ success: true, locations: [location], page: 1, hasMore: false }) : Response.json({ success: true, event: { ...event, status: 'published' }, ticketTypes: [] }) });
  await flush(); page.render(); await flush(); page.render();
  page.field('status', 'draft'); page.field('name', 'Kept draft');
  await page.submit(); page.render();
  assert.equal(page.confirmations.length, 1);
  const write = page.requests.find(r => r.init.method === 'PATCH');
  const body = JSON.parse(write.init.body); assert.equal(body.expectedVersion, 4); assert.equal(body.confirmTransition, true);
  assert.match(page.text(), /Conflict/); assert.doesNotMatch(page.text(), /SECRET/);
  assert.equal(page.all(n => n.props.name === 'name')[0].props.value, 'Kept draft');
  assert.equal(page.button('Save event').props.disabled, true);
  const cancel = ui(workspace, { section: ['events', id] }, { confirm: false, respond: (url) => Response.json(url.includes('locations') ? { success: true, locations: [location] } : { success: true, event, ticketTypes: [] }) });
  await flush(); cancel.render(); await flush(); cancel.render(); cancel.field('status', 'completed'); await cancel.submit();
  assert.equal(cancel.confirmations.length, 1); assert.equal(cancel.requests.filter(r => r.init.method !== 'GET').length, 0);
});

test('invalid integer and missing or impossible date are explained before any event write', async () => {
  const page = ui(workspace, { section: ['events', 'new'] }, { respond: () => Response.json({ success: true, locations: [] }) });
  await flush(); page.render(); page.field('name', 'Test'); page.field('slug', 'test'); page.field('starts_at', '2030-02-30T12:00');
  await page.submit(); page.render(); assert.match(page.text(), /choose a date and time/);
  page.field('starts_at', '2030-01-01T12:00'); page.field('capacity', '1.5'); await page.submit(); page.render();
  assert.match(page.text(), /whole number|integer/); assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 0);
});

test('event and ticket times are Amsterdam wall-clock input converted to explicit offsets (summer and winter)', async () => {
 for (const kind of ['event', 'ticket']) {
  const page = ui(workspace, { section: kind === 'event' ? ['events', 'new'] : ['events', id] }, { respond: (url, init) => init.method !== 'GET'
   ? Response.json(kind === 'event' ? { success: true, event } : { success: true, ticketType: ticket })
   : Response.json(url.includes('locations') ? { success: true, locations: [] } : { success: true, event, ticketTypes: [] }) });
  await flush(); page.render(); await flush(); page.render();
  const form = () => page.all(n => n.type === 'form' && n.props['aria-label'] === (kind === 'event' ? 'Event configuration' : 'Ticket category configuration'))[0];
  const change = (name, value) => { page.all(n => n.props.name === name, form())[0].props.onChange({ target: { value } }); page.render(); };
  change('name', 'Test');
  if (kind === 'event') change('slug', 'test');
  const date = kind === 'event' ? 'starts_at' : 'sales_start';
  for (const value of ['2030-01-01T12:00Z', '2030-01-01T12:00:00+01:00', 'tomorrow']) {
   change(date, value); await form().props.onSubmit({ preventDefault() {} }); page.render();
   assert.match(page.text(), /choose a date and time/);
   assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 0);
  }
  change(date, '2030-07-01T12:00');
  await form().props.onSubmit({ preventDefault() {} }); page.render();
  const writes = page.requests.filter(r => r.init.method !== 'GET'); assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].init.body)[kind === 'event' ? 'event' : 'ticketType'][date], '2030-07-01T12:00:00+02:00');
 }
});

test('locations paginate and create/edit every exact field; deactivation requires confirmation and version', async () => {
  const page = ui(workspace, { section: ['locations'] }, { respond: (url, init) => init.method === 'GET' ? Response.json({ success: true, locations: [location], page: 1, hasMore: true }) : Response.json({ success: true, location: { ...location, ...JSON.parse(init.body).location, version: 3 } }) });
  await flush(); page.render();
  for (const key of Object.keys(location).filter(k => !['id', 'version'].includes(k))) assert.equal(page.all(n => n.props.name === key).length, 1, key);
  assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 0);
  page.field('name', ' New hall '); page.field('address', ' Main square '); page.field('active', '', true);
  await page.submit(); page.render();
  const created = JSON.parse(page.requests.find(r => r.init.method === 'POST').init.body);
  assert.deepEqual(created, { location: { name: 'New hall', address: 'Main square', city: null, postal_code: null, country: null, description: null, map_url: null, active: true } });
  page.button('Edit Hall').props.onClick(); page.render(); page.field('active', '', false); await page.submit(); page.render();
  const edited = JSON.parse(page.requests.find(r => r.init.method === 'PATCH').init.body);
  assert.equal(edited.expectedVersion, 2); assert.equal(edited.location.active, false); assert.equal(page.confirmations.length, 1);
  page.button('Next page').props.onClick(); page.render(); await flush(); page.render();
  assert.ok(page.requests.some(r => r.url === '/api/admin/locations?page=2'));
});

test('ticket category forms take euros, send exact integer cents and nullable fields, create and edit versions', async () => {
  const page = ui(workspace, { section: ['events', id] }, { respond: (url, init) => init.method !== 'GET' ? Response.json({ success: true, ticketType: { ...ticket, ...JSON.parse(init.body).ticketType, version: 4 } }) : url.includes('locations') ? Response.json({ success: true, locations: [location] }) : Response.json({ success: true, event, ticketTypes: [ticket] }) });
  await flush(); page.render(); await flush(); page.render();
  assert.match(page.text(), /Price in euros/); assert.match(page.text(), /€\s?10,00/);
  for (const key of Object.keys(ticket).filter(k => !['id', 'event_id', 'version'].includes(k))) assert.ok(page.all(n => n.props.name === key).length >= 1, key);
  const ticketForm = () => page.all(n => n.type === 'form' && n.props['aria-label'] === 'Ticket category configuration')[0];
  const change = (name, value, checked) => { const field = page.all(n => n.props.name === name, ticketForm())[0]; field.props.onChange({ target: { value, checked } }); page.render(); };
  change('name', '  Early  ');
  for (const bad of ['12.505', '-1', '1.234,50', 'ten']) {
    change('price_cents', bad); await ticketForm().props.onSubmit({ preventDefault() {} }); page.render(); assert.match(page.text(), /amount in euros/);
  }
  assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 0);
  change('price_cents', '12,5'); change('quantity_available', '0'); change('active', '', true); change('catering_included', '', true);
  await ticketForm().props.onSubmit({ preventDefault() {} }); page.render();
  const write = page.requests.find(r => r.init.method === 'POST'); assert.equal(write.url, `/api/admin/events/${id}/ticket-types`);
  assert.deepEqual(JSON.parse(write.init.body), { ticketType: { name: 'Early', description: null, price_cents: 1250, quantity_available: 0, sales_start: null, sales_end: null, active: true, catering_included: true } });
  page.button('Edit Early').props.onClick(); page.render(); change('active', '', false); await ticketForm().props.onSubmit({ preventDefault() {} });
  const edit = page.requests.find(r => r.init.method === 'PATCH'); assert.equal(edit.url, `/api/admin/events/${id}/ticket-types/${id}`); assert.equal(JSON.parse(edit.init.body).expectedVersion, 4); assert.equal(page.confirmations.length, 1);
});

test('all read and write network exceptions stay private and never retry automatically', async () => {
  const read = ui(workspace, { section: ['events'] }, { respond: () => { throw new Error('Administration SECRET bearer customer@example.test'); } });
  await flush(); read.render(); assert.doesNotMatch(read.text(), /SECRET|bearer|customer@/); assert.match(read.text(), /unavailable/); assert.equal(read.requests.length, 1);
  const page = ui(workspace, { section: ['events', 'new'] }, { respond: (url, init) => { if (init.method !== 'GET') throw new Error('SECRET customer@example.test'); return Response.json({ success: true, locations: [] }); } });
  await flush(); page.render(); page.field('name', 'Test'); page.field('slug', 'test'); page.field('starts_at', '2030-01-01T12:00'); await page.submit(); page.render();
  assert.doesNotMatch(page.text(), /SECRET|customer@/); assert.match(page.text(), /unavailable/); assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 1);
});

test('pagination clears stale rows immediately and late reads cannot replace the current page', async () => {
  const pending = deferred();
  const page = ui(workspace, { section: ['events'] }, { respond: (url) => url.includes('status=draft') ? Response.json({ success: true, events: [], hasMore: false }) : url.includes('page=1') ? Response.json({ success: true, events: [event], hasMore: true }) : pending.promise });
  await flush(); page.render(); assert.match(page.text(), /Battle/);
  page.button('Next page').props.onClick(); page.render();
  assert.doesNotMatch(page.text(), /Battle/); assert.match(page.text(), /Loading/);
  page.field('event_filter', 'draft'); await flush(); page.render(); assert.match(page.text(), /No events/);
  pending.resolve(Response.json({ success: true, events: [{ ...event, name: 'Late stale row' }], hasMore: false })); await flush(); page.render();
  assert.match(page.text(), /No events/); assert.doesNotMatch(page.text(), /Late stale row/);
});

test('published edit links to visitor page and completion sends actual completed status with confirmation', async () => {
  const page = ui(workspace, { section: ['events', id] }, { respond: (url, init) => init.method === 'GET' ? Response.json(url.includes('locations') ? { success: true, locations: [location] } : { success: true, event: { ...event, status: 'published' }, ticketTypes: [] }) : Response.json({ success: true, event: { ...event, ...JSON.parse(init.body).event, version: 5 } }) });
  await flush(); page.render(); await flush(); page.render();
  assert.equal(page.all(n => n.type === 'a' && n.props.href === '/events/battle').length, 1);
  page.field('status', 'completed'); await page.submit(); page.render();
  const write = page.requests.find(r => r.init.method === 'PATCH');
  assert.equal(JSON.parse(write.init.body).event.status, 'completed'); assert.equal(JSON.parse(write.init.body).confirmTransition, true);
  assert.equal(page.confirmations.length, 1); assert.equal(page.all(n => n.type === 'a' && n.props.href === '/events/battle').length, 0);
  assert.match(page.text(), /Event saved/);
});

test('access verification handles no session and private 401/403/503 responses without replay', async () => {
  const noSession = ui(access, { state: 'sign_in' }, { session: null });
  await noSession.button('Verify admin access').props.onClick(); noSession.render();
  assert.equal(noSession.requests.length, 0); assert.match(noSession.text(), /Sign in first/);
  for (const [status, expected] of [[401, /Sign in again/], [403, /Forbidden/], [503, /unavailable/]]) {
    const page = ui(access, { state: 'sign_in' }, { respond: () => Response.json({ error: 'SECRET raw RPC' }, { status }) });
    await page.button('Verify admin access').props.onClick(); page.render();
    assert.match(page.text(), expected); assert.doesNotMatch(page.text(), /SECRET|raw RPC/); assert.equal(page.requests.length, 1); assert.equal(page.navigation.length, 0);
  }
});

test('supporting forms guard synchronous duplicate submission and retain values on stale writes', async () => {
  for (const kind of ['location', 'ticket']) {
    const hold = deferred();
    const page = ui(workspace, { section: kind === 'location' ? ['locations'] : ['events', id] }, { respond: (url, init) => init.method !== 'GET' ? hold.promise : url.includes('locations') ? Response.json({ success: true, locations: [location] }) : Response.json({ success: true, event, ticketTypes: [ticket] }) });
    await flush(); page.render(); await flush(); page.render();
    page.button(kind === 'location' ? 'Edit Hall' : 'Edit Standard').props.onClick(); page.render();
    const form = page.all(n => n.type === 'form' && n.props['aria-label'] === (kind === 'location' ? 'Location configuration' : 'Ticket category configuration'))[0];
    const save = form.props.onSubmit; const first = save({ preventDefault() {} }); const second = save({ preventDefault() {} }); await flush();
    assert.equal(page.requests.filter(r => r.init.method !== 'GET').length, 1);
    hold.resolve(Response.json({ error: 'SECRET' }, { status: 409 })); await Promise.all([first, second]); page.render();
    assert.match(page.text(), /Conflict/); assert.doesNotMatch(page.text(), /SECRET/); assert.equal(page.button(kind === 'location' ? 'Save venue' : 'Save ticket category').props.disabled, true);
    const names = page.all(n => n.props.name === 'name').map(n => n.props.value); assert.ok(names.includes(kind === 'location' ? 'Hall' : 'Standard'));
  }
});

test('new event SSR labels all controls and never dispatches reads or writes', () => {
  const page = ui(workspace, { section: ['events', 'new'] }, { ssr: true });
  const html = page.html(); assert.match(html, /Private organiser notes/); assert.match(html, /New event \(saved as draft\)/); assert.match(html, /min-h-11/);
  assert.match(html, /datetime-local/); assert.equal(page.requests.length, 0);
});

test('access SSR labels denial/unavailable and never checks Auth on mount; explicit verify is single flight', async () => {
  for (const [state, label] of [['sign_in', 'Sign in'], ['forbidden', 'Forbidden'], ['unavailable', 'unavailable']]) {
    const page = ui(access, { state }, { ssr: true });
    assert.match(page.html(), new RegExp(label, 'i'));
    assert.equal(page.authCalls, 0);
    assert.equal(page.requests.length, 0);
  }
  const hold = deferred();
  const page = ui(access, { state: 'sign_in' }, { respond: () => hold.promise });
  assert.equal(page.authCalls, 0);
  const click = page.button('Verify admin access').props.onClick;
  const first = click(); const second = click(); await flush();
  assert.equal(page.authCalls, 1);
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, '/api/admin/session');
  assert.equal(page.requests[0].init.headers.Authorization, 'Bearer synthetic');
  assert.equal(page.requests[0].init.referrerPolicy, 'no-referrer');
  hold.resolve(Response.json({ success: true })); await Promise.all([first, second]);
  assert.deepEqual(page.navigation, ['reload']);
});
