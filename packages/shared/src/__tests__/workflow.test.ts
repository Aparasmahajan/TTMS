import { describe, expect, it } from 'vitest';
import { ANY_STATUS, type Status, type Transition } from '../domain.js';
import {
  WorkflowError,
  allowedTransitions,
  applyTransition,
  evaluateTransitions,
  requiredFieldsFor,
} from '../workflow.js';

/**
 * The workflow engine (§7). It is the same pure function on both sides of the wire, so
 * these assertions are simultaneously about what the board offers and what the server
 * will accept — the whole point of sharing it.
 */

const PROJECT = 'project-1';

const STATUSES: Status[] = [
  { id: 'open', tenant_id: 't', project_id: PROJECT, name: 'Open', category: 'todo', order_index: 0, wip_limit: null },
  { id: 'doing', tenant_id: 't', project_id: PROJECT, name: 'In Progress', category: 'in_progress', order_index: 1, wip_limit: null },
  { id: 'done', tenant_id: 't', project_id: PROJECT, name: 'Done', category: 'done', order_index: 2, wip_limit: null },
];

function transition(over: Partial<Transition> & Pick<Transition, 'id' | 'from_status_id' | 'to_status_id'>): Transition {
  return {
    tenant_id: 't',
    project_id: PROJECT,
    name: 'Move',
    allowed_role_keys: [],
    required_fields: [],
    auto_assign_to_actor: false,
    ...over,
  };
}

const START = transition({ id: 'tr-start', from_status_id: 'open', to_status_id: 'doing', name: 'Start' });
const FINISH = transition({ id: 'tr-finish', from_status_id: 'doing', to_status_id: 'done', name: 'Finish' });
const REOPEN = transition({ id: 'tr-reopen', from_status_id: ANY_STATUS, to_status_id: 'open', name: 'Reopen' });

const ISSUE = { status_id: 'open', project_id: PROJECT };

const member = {
  permissions: new Set(['issue.transition']),
  roleKeys: new Set(['member']),
};
const viewer = { permissions: new Set<string>(['issue.view']), roleKeys: new Set(['viewer']) };

describe('allowedTransitions', () => {
  it('offers only the transitions leaving the current status', () => {
    const allowed = allowedTransitions(ISSUE, STATUSES, [START, FINISH], member);
    expect(allowed.map((entry) => entry.to.id)).toEqual(['doing']);
  });

  it('treats * as "from anywhere" but never offers a move to the status already held', () => {
    const fromDoing = allowedTransitions({ ...ISSUE, status_id: 'doing' }, STATUSES, [REOPEN], member);
    expect(fromDoing.map((entry) => entry.to.id)).toEqual(['open']);

    // The wildcard also matches Open itself, and that self-move must be dropped.
    const fromOpen = allowedTransitions(ISSUE, STATUSES, [REOPEN], member);
    expect(fromOpen).toEqual([]);
  });

  it('ignores transitions belonging to another project', () => {
    const foreign = transition({ id: 'tr-x', from_status_id: 'open', to_status_id: 'doing', project_id: 'other' });
    expect(allowedTransitions(ISSUE, STATUSES, [foreign], member)).toEqual([]);
  });

  it('sorts by the project status order, not by transition order', () => {
    const toDone = transition({ id: 'tr-jump', from_status_id: 'open', to_status_id: 'done' });
    const allowed = allowedTransitions(ISSUE, STATUSES, [toDone, START], member);
    expect(allowed.map((entry) => entry.to.id)).toEqual(['doing', 'done']);
  });
});

describe('blocked transitions carry a reason', () => {
  it('blocks everything without issue.transition, and says so', () => {
    const { allowed, blocked } = evaluateTransitions(ISSUE, STATUSES, [START], viewer);
    expect(allowed).toEqual([]);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.reason).toContain('issue.transition');
  });

  it('restricts a transition to the roles it names', () => {
    const leadOnly = transition({
      id: 'tr-lead',
      from_status_id: 'open',
      to_status_id: 'doing',
      allowed_role_keys: ['project_lead'],
    });

    const asMember = evaluateTransitions(ISSUE, STATUSES, [leadOnly], member);
    expect(asMember.allowed).toEqual([]);
    expect(asMember.blocked[0]!.reason).toContain('project_lead');

    const asLead = evaluateTransitions(ISSUE, STATUSES, [leadOnly], {
      permissions: new Set(['issue.transition']),
      roleKeys: new Set(['project_lead']),
    });
    expect(asLead.allowed.map((entry) => entry.to.id)).toEqual(['doing']);
  });

  it('reports a transition whose target status has been deleted', () => {
    const dangling = transition({ id: 'tr-gone', from_status_id: 'open', to_status_id: 'deleted-status' });
    const { blocked } = evaluateTransitions(ISSUE, STATUSES, [dangling], member);
    expect(blocked[0]!.reason).toContain('no longer exists');
  });
});

describe('required fields', () => {
  it('always demands a resolution on the way into a done status', () => {
    expect(requiredFieldsFor(FINISH, STATUSES[2]!)).toEqual(['resolution']);
    expect(requiredFieldsFor(START, STATUSES[1]!)).toEqual([]);
  });

  it('does not duplicate a resolution the transition already required', () => {
    const configured = transition({
      id: 'tr-c',
      from_status_id: 'doing',
      to_status_id: 'done',
      required_fields: ['resolution'],
    });
    expect(requiredFieldsFor(configured, STATUSES[2]!)).toEqual(['resolution']);
  });

  it('refuses the transition when a required field is missing or blank', () => {
    const issue = { status_id: 'doing', project_id: PROJECT, resolution: null, resolved_at: null, assignee_id: null };
    const attempt = (resolution: string | null) =>
      applyTransition(issue, 'done', STATUSES, [FINISH], member, 'user-1', { resolution }, '2026-08-15T00:00:00.000Z');

    expect(() => attempt(null)).toThrow(WorkflowError);
    expect(() => attempt('')).toThrow(/Missing required field/);
    expect(attempt('Completed').resolution).toBe('Completed');
  });
});

describe('applyTransition', () => {
  const now = '2026-08-15T10:00:00.000Z';

  it('stamps resolved_at on entering done and clears both on leaving it', () => {
    const doing = { status_id: 'doing', project_id: PROJECT, resolution: null, resolved_at: null, assignee_id: null };
    const finished = applyTransition(doing, 'done', STATUSES, [FINISH], member, 'user-1', { resolution: 'Completed' }, now);
    expect(finished).toMatchObject({ status_id: 'done', resolution: 'Completed', resolved_at: now });

    const done = { status_id: 'done', project_id: PROJECT, resolution: 'Completed', resolved_at: now, assignee_id: null };
    const reopened = applyTransition(done, 'open', STATUSES, [REOPEN], member, 'user-1', {}, now);
    expect(reopened).toMatchObject({ status_id: 'open', resolution: null, resolved_at: null });
  });

  it('assigns to the actor when the transition says to, and otherwise leaves the field alone', () => {
    const auto = transition({ id: 'tr-auto', from_status_id: 'open', to_status_id: 'doing', auto_assign_to_actor: true });
    const issue = { status_id: 'open', project_id: PROJECT, resolution: null, resolved_at: null, assignee_id: null };

    expect(applyTransition(issue, 'doing', STATUSES, [auto], member, 'user-9', {}, now).assignee_id).toBe('user-9');
    expect(applyTransition(issue, 'doing', STATUSES, [START], member, 'user-9', {}, now)).not.toHaveProperty('assignee_id');
  });

  it('distinguishes "not permitted" from "no such transition" from "no such status"', () => {
    const issue = { status_id: 'open', project_id: PROJECT, resolution: null, resolved_at: null, assignee_id: null };

    expect(() => applyTransition(issue, 'doing', STATUSES, [START], viewer, 'u', {}, now)).toThrow(
      expect.objectContaining({ code: 'role_not_permitted' }) as Error,
    );
    expect(() => applyTransition(issue, 'done', STATUSES, [START], member, 'u', {}, now)).toThrow(
      expect.objectContaining({ code: 'transition_not_allowed' }) as Error,
    );
    expect(() => applyTransition(issue, 'nowhere', STATUSES, [START], member, 'u', {}, now)).toThrow(
      expect.objectContaining({ code: 'unknown_status' }) as Error,
    );
  });
});
