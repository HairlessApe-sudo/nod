export const NOW = new Date('2030-01-01T10:00:00Z');
export const EVENT = {
  id: '10000000-0000-4000-8000-000000000001', name: 'Synthetic event', slug: 'synthetic-event',
  status: 'published', starts_at: '2030-02-01T10:00:00Z', ends_at: null,
  short_description: null, description: null, location_name: null, location_address: null,
  featured_image_url: null, catering_included: false,
};
export const TICKET = {
  id: '20000000-0000-4000-8000-000000000001', event_id: EVENT.id, active: true,
  name: 'Synthetic category', description: null, price_cents: 1250,
  quantity_available: null, sales_start: null, sales_end: null, catering_included: false,
};

// Deliberately does not enforce predicates: assertions inspect the real query
// AND the production mapper must defensively reject non-public returned rows.
export function publicClient(...responses) {
  const calls = [];
  let index = 0;
  return { calls, client: { from: table => {
    const response = responses[index++];
    calls.push(['from', table]);
    const query = {};
    for (const method of ['select', 'eq', 'in', 'is', 'gte', 'order', 'limit', 'maybeSingle']) query[method] = (...args) => {
      calls.push([method, ...args]); return query;
    };
    query.then = (resolve, reject) => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response)).then(resolve, reject);
    return query;
  } } };
}
