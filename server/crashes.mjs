// Crash reports from the lab: the browser says "this broke", the admin page shows each distinct crash once with a count.
// Anyone can send one (a crash can happen before sign-in); only admins can read or clear them. Plain text, no project contents.
import { fingerprint as makeFingerprint } from '../src/core/crash.js';
export const CRASH_LIMITS = { message: 300, stack: 1500, feature: 40, build: 40, page: 60, ua: 160, kept: 300 };
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const fail = (status, error) => ({ ok: false, status, error });

export function createMemoryCrashStore() {
  const rows = new Map();
  return {
    kind: 'memory', async init() {},
    async bump(r) {
      const old = rows.get(r.fingerprint);
      if (old) { old.count++; old.lastSeen = r.at; old.build = r.build || old.build; old.ua = r.ua || old.ua; return old.count; }
      rows.set(r.fingerprint, { fingerprint: r.fingerprint, message: r.message, stack: r.stack, feature: r.feature, build: r.build, page: r.page, ua: r.ua, count: 1, firstSeen: r.at, lastSeen: r.at });
      if (rows.size > CRASH_LIMITS.kept) { const oldest = [...rows.values()].sort((a, b) => a.lastSeen - b.lastSeen)[0]; rows.delete(oldest.fingerprint); }
      return 1;
    },
    async list(n) { return [...rows.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, n); },
    async remove(fp) { return rows.delete(fp); },
  };
}
export function createPgCrashStore(pool) {
  const q = (sql, args) => pool.query(sql, args);
  const row = r => ({ fingerprint: r.fingerprint, message: r.message, stack: r.stack, feature: r.feature, build: r.build, page: r.page, ua: r.ua, count: Number(r.count), firstSeen: Number(r.first_seen), lastSeen: Number(r.last_seen) });
  return {
    kind: 'postgres',
    async init() {
      await q(`create table if not exists cb_crash (fingerprint text primary key, message text not null, stack text not null default '', feature text not null default '', build text not null default '', page text not null default '', ua text not null default '', count bigint not null default 1, first_seen bigint not null, last_seen bigint not null)`);
      try { await q('alter table cb_crash enable row level security'); } catch { /* not Postgres-proper (tests) */ }
    },
    async bump(r) {
      return Number((await q(`insert into cb_crash (fingerprint, message, stack, feature, build, page, ua, first_seen, last_seen) values ($1,$2,$3,$4,$5,$6,$7,$8,$8)
        on conflict (fingerprint) do update set count = cb_crash.count + 1, last_seen = excluded.last_seen, build = excluded.build, ua = excluded.ua returning count`, [r.fingerprint, r.message, r.stack, r.feature, r.build, r.page, r.ua, r.at])).rows[0].count);
    },
    async list(n) { return (await q('select * from cb_crash order by last_seen desc limit $1', [n])).rows.map(row); },
    async remove(fp) { return (await q('delete from cb_crash where fingerprint = $1', [fp])).rowCount > 0; },
  };
}

/** @param accounts  optional: { me(token) } — says who is an admin */
export function createCrashes({ store = createMemoryCrashStore(), accounts = null, now = () => Date.now() } = {}) {
  const who = async token => (token && accounts ? accounts.me(token).catch(() => null) : null);
  return {
    async report(body) {
      const message = clean(body?.message, CRASH_LIMITS.message); if (!message) return fail(400, 'A crash report needs a message.');
      const fingerprint = clean(body?.fingerprint, 24).replace(/[^a-z0-9]/gi, '') || makeFingerprint(message, clean(body?.stack, CRASH_LIMITS.stack));     // the start-up guard cannot compute one, so the server does
      await store.bump({ fingerprint, message, stack: clean(body?.stack, CRASH_LIMITS.stack), feature: clean(body?.feature, CRASH_LIMITS.feature), build: clean(body?.build, CRASH_LIMITS.build), page: clean(body?.page, CRASH_LIMITS.page), ua: clean(body?.ua, CRASH_LIMITS.ua), at: now() });
      return { ok: true };
    },
    async list(token) { const me = await who(token); if (!me?.entitlements?.admin) return fail(403, 'Admins only.'); return { ok: true, crashes: await store.list(100) }; },
    async remove(token, fingerprint) { const me = await who(token); if (!me?.entitlements?.admin) return fail(403, 'Admins only.'); return (await store.remove(String(fingerprint || ''))) ? { ok: true } : fail(404, 'No such crash.'); },
  };
}
