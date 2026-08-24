/**
 * Seeded accounts and fixtures the suite leans on.
 *
 * These are not invented: `npm run seed` is deterministic, so these emails, the password
 * and the three project keys are the same on every machine and every run. If the seeder
 * changes, this file is the one place that has to follow.
 */

export const PASSWORD = 'password123';

export const ACCOUNTS = {
  /** Org Admin in Northwind only — the default session for most specs. */
  admin: { email: 'rune.okonkwo@northwind.example', name: 'Rune Okonkwo' },
  /** Read-only: every mutating control must be visible, disabled and explained. */
  viewer: { email: 'nadia.sorensen@northwind.example', name: 'Nadia Sorensen' },
  /** Exists in both organisations — drives the tenant chooser and the switcher. */
  multiTenant: { email: 'ada.blomqvist@northwind.example', name: 'Ada Blomqvist' },
} as const;

export const PROJECTS = {
  /** Agile on: board, backlog, sprints, reports. */
  agile: 'OPS',
  /** Agile off: no backlog or reports entry anywhere. */
  simple: 'SUP',
  /** Archived: readable by direct link, nothing changeable. */
  archived: 'LEG',
} as const;

export const TENANTS = {
  northwind: 'Northwind Logistics',
  cobalt: 'Cobalt Analytics',
} as const;
