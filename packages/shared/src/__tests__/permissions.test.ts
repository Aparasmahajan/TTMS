import { describe, expect, it } from 'vitest';
import {
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  SYSTEM_ROLES,
  SYSTEM_ROLE_KEYS,
  hasPermission,
  isPermissionKey,
  permissionDeniedReason,
  resolveEffectiveAccess,
  unGrantablePermissions,
  type PermissionKey,
  type ResolvedGrant,
} from '../permissions.js';

/**
 * The permission model (§6). Two things are load-bearing and tested here: effective
 * access is the union of the org-wide role and the project role and nothing else, and
 * nobody can hand out a permission they do not hold.
 */

describe('the key set', () => {
  it('has no duplicates and a label for every key', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    for (const key of PERMISSION_KEYS) {
      expect(PERMISSION_LABELS[key], `missing label for ${key}`).toBeTruthy();
    }
    expect(Object.keys(PERMISSION_LABELS)).toHaveLength(PERMISSION_KEYS.length);
  });

  it('recognises only real keys', () => {
    expect(isPermissionKey('issue.create')).toBe(true);
    expect(isPermissionKey('issue.destroy')).toBe(false);
    expect(isPermissionKey('')).toBe(false);
  });
});

describe('the five seeded system roles', () => {
  it('are exactly the five the brief names, each with real keys only', () => {
    expect(SYSTEM_ROLES.map((role) => role.key)).toEqual([...SYSTEM_ROLE_KEYS]);
    for (const role of SYSTEM_ROLES) {
      for (const key of role.permissions) {
        expect(isPermissionKey(key), `${role.key} carries unknown key ${key}`).toBe(true);
      }
    }
  });

  it('nest as expected: admin ⊇ lead ⊇ member ⊇ contributor ⊇ viewer', () => {
    const of = (key: string) => new Set(SYSTEM_ROLES.find((role) => role.key === key)!.permissions);
    const admin = of('org_admin');
    const lead = of('project_lead');
    const member = of('member');
    const contributor = of('contributor');
    const viewer = of('viewer');

    const contains = (bigger: Set<PermissionKey>, smaller: Set<PermissionKey>) =>
      [...smaller].every((key) => bigger.has(key));

    expect(admin.size).toBe(PERMISSION_KEYS.length);
    expect(contains(admin, lead)).toBe(true);
    expect(contains(lead, member)).toBe(true);
    expect(contains(member, contributor)).toBe(true);
    expect(contains(contributor, viewer)).toBe(true);
  });

  it('gives the viewer read-only access — no mutating key at all', () => {
    const viewer = SYSTEM_ROLES.find((role) => role.key === 'viewer')!;
    expect(viewer.permissions).toEqual(['project.view', 'issue.view']);
  });

  it('keeps administration out of every role but Org Admin', () => {
    for (const role of SYSTEM_ROLES.filter((candidate) => candidate.key !== 'org_admin')) {
      expect(role.permissions.filter((key) => key.startsWith('admin.'))).toEqual([]);
    }
  });
});

describe('resolveEffectiveAccess', () => {
  const grants: ResolvedGrant[] = [
    { projectId: null, permissions: ['project.view', 'issue.view'], roleKey: 'viewer' },
    { projectId: 'alpha', permissions: ['issue.create', 'issue.edit.own'], roleKey: 'contributor' },
    { projectId: 'beta', permissions: ['issue.delete'], roleKey: 'project_lead' },
  ];

  it('unions the org-wide role with the role for that project only', () => {
    const alpha = resolveEffectiveAccess(grants, 'alpha');
    expect([...alpha.permissions].sort()).toEqual(['issue.create', 'issue.edit.own', 'issue.view', 'project.view']);
    expect([...alpha.roleKeys].sort()).toEqual(['contributor', 'viewer']);

    // Beta's grant must not leak into alpha.
    expect(hasPermission(alpha, 'issue.delete')).toBe(false);
  });

  it('returns the org-wide grant alone when no project is named', () => {
    const org = resolveEffectiveAccess(grants, null);
    expect([...org.permissions].sort()).toEqual(['issue.view', 'project.view']);
    expect([...org.roleKeys]).toEqual(['viewer']);
  });

  it('drops keys that are not in the key set, however they got into the row', () => {
    const access = resolveEffectiveAccess(
      [{ projectId: null, permissions: ['issue.view', 'issue.launch_missiles'], roleKey: 'viewer' }],
      null,
    );
    expect([...access.permissions]).toEqual(['issue.view']);
  });

  it('gives nothing for a project the user has no grant in', () => {
    const none = resolveEffectiveAccess([grants[1]!], 'gamma');
    expect(none.permissions.size).toBe(0);
    expect(none.roleKeys.size).toBe(0);
  });
});

describe('guardrails and explanations', () => {
  it('never lets a granter hand out what they do not hold', () => {
    const granter = new Set<PermissionKey>(['issue.view', 'issue.create']);
    expect(unGrantablePermissions(granter, ['issue.view', 'issue.create'])).toEqual([]);
    expect(unGrantablePermissions(granter, ['issue.delete', 'admin.export'])).toEqual([
      'issue.delete',
      'admin.export',
    ]);
    // Unknown keys are not "un-grantable", they are simply not permissions.
    expect(unGrantablePermissions(granter, ['not.a.key'])).toEqual([]);
  });

  it('always produces a sentence naming the key and the scope', () => {
    expect(permissionDeniedReason('issue.delete', 'OPS')).toBe('Requires issue.delete in OPS');
    expect(permissionDeniedReason('admin.export')).toBe('Requires admin.export in this organisation');
    for (const key of PERMISSION_KEYS) {
      expect(permissionDeniedReason(key)).toContain(key);
    }
  });
});
