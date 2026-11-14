// A09 MOCKED / NORMATIVE MODEL ONLY — NOT PostgreSQL, RPC, MVCC, or SQL proof.
// A conservative in-process serial queue specifies outcomes; it does not emulate
// advisory locks, row locks, transaction isolation, grants, RLS, or deadlocks.
// No production imports/I/O. Scope is a synthetic authorization boundary, NOT
// real authentication/receipt cryptography. Production hashes belong ONLY in a
// private DB table; snapshot() is a privileged test probe, never an API response.
import { createHash } from 'node:crypto';

export const HOLD_MS = 15 * 60 * 1000;
export const RETRY_MS = 24 * 60 * 60 * 1000;
const clone = value => structuredClone(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw Object.assign(new Error(`MODEL ${code}`), { code }); };

export class AtomicCheckoutModel {
  #events;
  #clock;
  #tail = Promise.resolve();
  #state = { orders: [], items: [], holders: [], keys: [], payments: [], tickets: [], outbox: [], nextId: 1 };

  constructor({ events, clock }) {
    this.#events = clone(events);
    this.#clock = clock;
  }

  // All events serialize in this model (stronger than production's event lock).
  // An explicit barrier allows tests to move the clock while a request waits.
  withEventLock(eventId, action) {
    if (!this.#events[eventId]) return Promise.reject(Object.assign(new Error('MODEL invalid event'), { code: 'INVALID' }));
    const result = this.#tail.then(action);
    this.#tail = result.catch(() => {});
    return result;
  }

  snapshot() { return clone(this.#state); }

  // Synchronous mutation inside the queue; this is snapshot restoration, not WAL.
  // Counter rollback is a model convenience, not a SQL sequence guarantee.
  #transaction(action) {
    const before = this.snapshot();
    try { return action(); } catch (error) { this.#state = before; throw error; }
  }

  #point(point, injected) { if (point === injected) fail(`INJECTED:${point}`); }

  // Selected normative fields/limits only, not an exhaustive production validator
  // or a promise of byte-for-byte equivalence to PostgreSQL canonical JSON.
  #normalize(request) {
    if (!request || typeof request.eventId !== 'string' || !this.#events[request.eventId] ||
        !Array.isArray(request.items) || !request.items.length || !Array.isArray(request.holders)) fail('INVALID');
    const event = this.#events[request.eventId];
    const items = request.items.map(item => {
      if (!Object.hasOwn(event.categories, item.categoryId) || !Number.isSafeInteger(item.quantity) || item.quantity < 1) fail('INVALID');
      return { categoryId: item.categoryId, quantity: item.quantity };
    }).sort((a, b) => a.categoryId.localeCompare(b.categoryId));
    const total = items.reduce((n, item) => n + item.quantity, 0);
    if (new Set(items.map(item => item.categoryId)).size !== items.length || total > 20 || request.holders.length !== total) fail('INVALID');
    const holders = request.holders.map(holder => {
      if (!holder || typeof holder.name !== 'string' || !holder.name.trim() || typeof holder.email !== 'string' ||
          !holder.email.trim() || typeof holder.isPurchaser !== 'boolean' || !items.some(item => item.categoryId === holder.categoryId)) fail('INVALID');
      return { categoryId: holder.categoryId, name: holder.name.trim(), email: holder.email.trim().toLowerCase(), isPurchaser: holder.isPurchaser };
    });
    if (items.some(item => holders.filter(holder => holder.categoryId === item.categoryId).length !== item.quantity)) fail('INVALID');
    return { eventId: request.eventId, items, holders };
  }

  #active(order, at) {
    return order.inventoryState === 'committed' || (order.inventoryState === 'reserved' && order.expiresAt > at);
  }

  inventory(eventId, at = this.#clock(), excludeOrderId = null) {
    const categories = Object.fromEntries(Object.keys(this.#events[eventId].categories).map(id => [id, 0]));
    for (const order of this.#state.orders) {
      if (order.eventId !== eventId || order.id === excludeOrderId || !this.#active(order, at)) continue;
      for (const item of this.#state.items.filter(item => item.orderId === order.id)) categories[item.categoryId] += item.quantity;
    }
    return { total: Object.values(categories).reduce((a, b) => a + b, 0), categories };
  }

  #fits(eventId, items, at, excludeOrderId = null) {
    const event = this.#events[eventId];
    const used = this.inventory(eventId, at, excludeOrderId);
    const quantity = items.reduce((n, item) => n + item.quantity, 0);
    return (event.capacity === null || used.total + quantity <= event.capacity) && items.every(item =>
      event.categories[item.categoryId] === null || used.categories[item.categoryId] + item.quantity <= event.categories[item.categoryId]);
  }

  #result(order, replayed = false) {
    return { orderId: order.id, status: order.status, reservationState: order.inventoryState === 'reserved' &&
      order.expiresAt <= this.#clock() ? 'expired' : order.inventoryState,
    reservationExpiresAt: order.expiresAt, replayed };
  }

  createDraft({ scope, key, request, failAt }) {
    let normalized;
    try {
      if (typeof scope !== 'string' || !scope || typeof key !== 'string' || !key) fail('INVALID');
      normalized = this.#normalize(clone(request));
    } catch (error) { return Promise.reject(error); }
    const scopeHash = hash(scope);
    const keyHash = hash(key);
    const requestDigest = hash(JSON.stringify(normalized));
    return this.withEventLock(normalized.eventId, () => this.#transaction(() => {
      const now = this.#clock(); // fresh after waiting, never transaction-start time
      const existing = this.#state.keys.find(row => row.scopeHash === scopeHash && row.keyHash === keyHash);
      if (existing) {
        if (existing.requestDigest !== requestDigest) fail('PAYLOAD_CONFLICT');
        if (now >= existing.retryUntil) fail('RETRY_EXPIRED');
        return this.#result(this.#state.orders.find(order => order.id === existing.orderId), true);
      }
      if (!this.#fits(normalized.eventId, normalized.items, now)) fail('CAPACITY');
      const order = { id: `order-${this.#state.nextId++}`, eventId: normalized.eventId, status: 'pending', inventoryState: 'unreserved', expiresAt: now + HOLD_MS };
      this.#state.orders.push(order);
      this.#point('afterOrder', failAt);
      for (const item of normalized.items) {
        this.#state.items.push({ orderId: order.id, ...item });
        this.#point('afterItem', failAt);
      }
      for (const holder of normalized.holders) {
        this.#state.holders.push({ orderId: order.id, ...holder });
        this.#point('afterHolder', failAt);
      }
      order.inventoryState = 'reserved';
      this.#point('afterReserve', failAt);
      this.#state.keys.push({ scopeHash, keyHash, requestDigest, orderId: order.id, retryUntil: now + RETRY_MS });
      this.#point('afterKey', failAt);
      return this.#result(order);
    }));
  }

  #order(orderId) {
    const order = this.#state.orders.find(row => row.id === orderId);
    if (!order) fail('NOT_FOUND');
    return order;
  }

  pay({ orderId, paymentId, failAt }) {
    const eventId = this.#order(orderId).eventId;
    return this.withEventLock(eventId, () => this.#transaction(() => {
      const order = this.#order(orderId);
      const existing = this.#state.payments.find(row => row.paymentId === paymentId);
      if (existing && existing.orderId !== orderId) fail('PAYMENT_CONFLICT');
      if (order.inventoryState === 'committed') return { orderId, outcome: 'fulfilled', newlyCreated: false };
      if (order.inventoryState === 'payment_review') return { orderId, outcome: 'payment_review', recoverable: true, newlyCreated: false };
      if (existing) existing.status = 'paid';
      else this.#state.payments.push({ orderId, paymentId, status: 'paid' });
      this.#point('afterPayment', failAt);
      const now = this.#clock(); // under serialization, after any lock wait
      const activeHold = order.inventoryState === 'reserved' && order.expiresAt > now;
      const items = this.#state.items.filter(item => item.orderId === orderId);
      if (order.status === 'cancelled' || (!activeHold && !this.#fits(eventId, items, now, orderId))) {
        order.status = 'paid';
        order.inventoryState = 'payment_review';
        this.#point('afterReview', failAt);
        return { orderId, outcome: 'payment_review', recoverable: true, newlyCreated: false };
      }
      order.status = 'confirmed';
      order.inventoryState = 'committed';
      this.#point('afterCommit', failAt);
      for (const [index] of this.#state.holders.filter(holder => holder.orderId === orderId).entries()) {
        this.#state.tickets.push({ orderId, ticketId: `${orderId}-ticket-${index}` });
        this.#point('afterTicket', failAt);
      }
      this.#state.outbox.push({ orderId, kind: 'confirmation' });
      this.#point('afterOutbox', failAt);
      return { orderId, outcome: 'fulfilled', newlyCreated: true, reacquired: !activeHold };
    }));
  }

  cancel(orderId) {
    return this.withEventLock(this.#order(orderId).eventId, () => this.#transaction(() => {
      const order = this.#order(orderId);
      if (order.status === 'pending') {
        order.status = 'cancelled';
        order.inventoryState = 'released';
      }
      return this.#result(order);
    }));
  }

  markPaymentFailed({ orderId, paymentId }) {
    return this.withEventLock(this.#order(orderId).eventId, () => this.#transaction(() => {
      const order = this.#order(orderId);
      const existing = this.#state.payments.find(row => row.paymentId === paymentId);
      if (existing && existing.orderId !== orderId) fail('PAYMENT_CONFLICT');
      if (['committed', 'payment_review'].includes(order.inventoryState)) return this.#result(order);
      if (!existing) this.#state.payments.push({ orderId, paymentId, status: 'failed' });
      // Deliberately preserve reserved/pending until expiry; failure need not cancel.
      return this.#result(order);
    }));
  }

  refund(orderId) {
    return this.withEventLock(this.#order(orderId).eventId, () => this.#transaction(() => {
      const order = this.#order(orderId);
      if (order.inventoryState !== 'committed') fail('NOT_COMMITTED');
      order.status = 'refunded';
      for (const payment of this.#state.payments.filter(row => row.orderId === orderId)) payment.status = 'refunded';
      // Inventory remains committed; no automatic restock, new tickets, or mail.
      return this.#result(order);
    }));
  }

  // Synthetic HTTP-only flag/receipt, NOT actual cookies, signing, or transport.
  receiptForHttp({ scope, orderId, httpId }) {
    if (typeof scope !== 'string' || !this.#state.keys.some(row => row.orderId === orderId && row.scopeHash === hash(scope))) fail('DENIED');
    return { orderId, receiptId: `MODEL-only:${httpId}:${orderId}`, httpOnly: true };
  }
}
