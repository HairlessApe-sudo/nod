import { createHash } from 'node:crypto';
import fs from 'node:fs';

// A SPECIFICATION MODEL, not a PostgreSQL emulator. It drives the actual route
// with deterministic transaction outcomes and synthetic data. It does not prove
// SQL compilation, grants, RLS, lock behavior or unique-index behavior in Postgres.
export const hashToken = token => createHash('sha256').update(token).digest('hex');

export function ownershipTransactionModel({ profiles, tickets, now, checkpoint = async () => {} }) {
  const migration = fs.readFileSync(new URL('../../supabase/migrations/20261113141232_secure_participant_ownership.sql', import.meta.url), 'utf8');
  const grant = migration.match(/GRANT UPDATE\s*\(([^)]+)\)\s+ON TABLE public\.profiles TO authenticated;/i);
  if (!grant) throw new Error('Expected explicit profile-field grant was not found');
  const allowed = new Set(grant[1].split(',').map(field => field.trim()));
  const profileState = new Map(profiles.map(p => [p.id, structuredClone(p)]));
  const ticketState = new Map(tickets.map(t => [t.id, structuredClone(t)]));
  const locks = new Map();
  const trace = [];
  const refuse = code => { throw Object.assign(new Error('Synthetic transaction refusal'), { code }); };

  async function locked(key, work) {
    const previous = locks.get(key) ?? Promise.resolve();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const queued = previous.then(() => held);
    locks.set(key, queued);
    await previous;
    trace.push({ action: 'lock', key });
    try { return await work(); }
    finally {
      release();
      if (locks.get(key) === queued) locks.delete(key);
    }
  }

  async function claim({ p_user_id: actor, p_token_hash: hash }) {
    return locked(`profile:${actor}`, async () => {
      const profile = profileState.get(actor);
      if (!profile) refuse('NOD04');
      const candidate = [...ticketState.values()].find(t => t.claim_token_hash === hash);
      if (!candidate) refuse('NOD01');
      return locked(`ticket:${candidate.id}`, () => locked('unique-person-index', async () => {
        const ticket = ticketState.get(candidate.id);
        if (ticket.claim_token_hash !== hash) refuse('NOD01');
        if (ticket.claimed_at !== null) refuse('NOD02');
        if (ticket.claim_token_expires_at !== null && ticket.claim_token_expires_at <= now()) refuse('NOD03');
        if (!ticket.holder_id) refuse('NOD06');
        if (profile.person_id !== null && profile.person_id !== ticket.holder_id) refuse('NOD05');
        if ([...profileState.values()].some(p => p.id !== actor && p.person_id === ticket.holder_id)) refuse('23505');

        // Changes are staged; exceptions before commit leave BOTH records intact.
        const stagedProfile = { ...profile, person_id: ticket.holder_id };
        await checkpoint('afterProfileUpdate', { actor, ticketId: ticket.id });
        if (ticket.claim_token_expires_at !== null && ticket.claim_token_expires_at <= now()) refuse('NOD07');
        await checkpoint('beforeCommit', { actor, ticketId: ticket.id });
        const stagedTicket = {
          ...ticket, claim_token_hash: null, claim_token_created_at: null,
          claim_token_expires_at: null, claimed_at: now(), claimed_by: actor,
        };
        profileState.set(actor, stagedProfile);
        ticketState.set(ticket.id, stagedTicket);
        trace.push({ action: 'commit', actor, ticketId: ticket.id });
        return { success: true, ticket: {
          id: ticket.id, ticket_number: ticket.ticket_number,
          event: { name: 'Synthetic event', starts_at: '2030-01-01T10:00:00Z', ends_at: null },
          player: { first_name: 'Synthetic', last_name: 'Participant' },
        } };
      }));
    });
  }

  const admin = {
    auth: {
      getUser: async session => {
        const id = session.startsWith('fixture-session:') ? session.slice('fixture-session:'.length) : null;
        return { data: { user: profileState.has(id) ? { id } : null }, error: null };
      },
    },
    rpc: async (name, args, { role = 'service_role' } = {}) => {
      try {
        if (role !== 'service_role' || name !== 'claim_ticket_for_user') refuse('42501');
        return { data: await claim(args), error: null };
      } catch (error) {
        return { data: null, error: { code: error.code ?? 'XX000', message: error.message } };
      }
    },
    from: () => { throw new Error('The route must not perform nontransactional table operations'); },
  };

  return {
    admin,
    trace,
    snapshot: () => ({ profiles: structuredClone([...profileState.values()]), tickets: structuredClone([...ticketState.values()]) }),
    // This checks the migration's allowlist against specification-model writes;
    // real PostgreSQL authorization remains an explicitly unexecuted test gate.
    updateBrowserProfile(actor, rowId, changes) {
      if ([...Object.keys(changes)].some(field => !allowed.has(field))) refuse('42501');
      if (actor !== rowId || !profileState.has(rowId)) return 0;
      profileState.set(rowId, { ...profileState.get(rowId), ...changes });
      return 1;
    },
  };
}
