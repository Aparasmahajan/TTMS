import { ANY_STATUS, type Issue, type Status, type Transition } from './domain.js';
import type { PermissionKey } from './permissions.js';

/**
 * The workflow engine is a pure function shared by client and server. The board and
 * the issue detail page both drive their status control from it, so the two can never
 * disagree with what the server will accept.
 */

export interface WorkflowActor {
  permissions: ReadonlySet<PermissionKey> | ReadonlySet<string>;
  roleKeys: ReadonlySet<string>;
}

export interface AllowedTransition {
  transition: Transition;
  to: Status;
  /** Fields the caller must supply for this transition to be accepted. */
  requiredFields: string[];
}

export interface BlockedTransition {
  transition: Transition;
  to: Status | undefined;
  reason: string;
}

export interface TransitionEvaluation {
  allowed: AllowedTransition[];
  blocked: BlockedTransition[];
}

function statusById(statuses: readonly Status[]): Map<string, Status> {
  return new Map(statuses.map((s) => [s.id, s]));
}

/**
 * Every transition leaving the issue's current status, split into the ones this actor
 * may take and the ones they may not — with the reason, so the UI can explain itself.
 */
export function evaluateTransitions(
  issue: Pick<Issue, 'status_id' | 'project_id'>,
  statuses: readonly Status[],
  transitions: readonly Transition[],
  actor: WorkflowActor,
): TransitionEvaluation {
  const byId = statusById(statuses);
  const allowed: AllowedTransition[] = [];
  const blocked: BlockedTransition[] = [];

  const canTransition = actor.permissions.has('issue.transition');

  for (const transition of transitions) {
    if (transition.project_id !== issue.project_id) continue;
    const applies =
      transition.from_status_id === ANY_STATUS || transition.from_status_id === issue.status_id;
    if (!applies) continue;
    if (transition.to_status_id === issue.status_id) continue;

    const to = byId.get(transition.to_status_id);
    if (!to) {
      blocked.push({ transition, to: undefined, reason: 'Target status no longer exists' });
      continue;
    }

    if (!canTransition) {
      blocked.push({ transition, to, reason: 'Requires issue.transition in this project' });
      continue;
    }

    if (transition.allowed_role_keys.length > 0) {
      const permitted = transition.allowed_role_keys.some((key) => actor.roleKeys.has(key));
      if (!permitted) {
        blocked.push({
          transition,
          to,
          reason: `Restricted to roles: ${transition.allowed_role_keys.join(', ')}`,
        });
        continue;
      }
    }

    allowed.push({ transition, to, requiredFields: requiredFieldsFor(transition, to) });
  }

  const order = new Map(statuses.map((s, i) => [s.id, i]));
  allowed.sort((a, b) => (order.get(a.to.id) ?? 0) - (order.get(b.to.id) ?? 0));
  return { allowed, blocked };
}

export function allowedTransitions(
  issue: Pick<Issue, 'status_id' | 'project_id'>,
  statuses: readonly Status[],
  transitions: readonly Transition[],
  actor: WorkflowActor,
): AllowedTransition[] {
  return evaluateTransitions(issue, statuses, transitions, actor).allowed;
}

/**
 * Entering a done-category status always requires a resolution, whether or not the
 * transition was configured with one.
 */
export function requiredFieldsFor(transition: Transition, to: Status): string[] {
  const fields = new Set(transition.required_fields);
  if (to.category === 'done') fields.add('resolution');
  return [...fields];
}

export interface TransitionOutcome {
  status_id: string;
  resolution: string | null;
  resolved_at: string | null;
  assignee_id?: string | null;
}

export class WorkflowError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'transition_not_allowed'
      | 'missing_required_fields'
      | 'unknown_status'
      | 'role_not_permitted',
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'WorkflowError';
  }
}

/**
 * Applies a transition, computing the resulting status fields.
 * Entering a done status stamps resolved_at; leaving one clears both it and the resolution.
 */
export function applyTransition(
  issue: Pick<Issue, 'status_id' | 'project_id' | 'resolution' | 'resolved_at' | 'assignee_id'>,
  toStatusId: string,
  statuses: readonly Status[],
  transitions: readonly Transition[],
  actor: WorkflowActor,
  actorUserId: string,
  fields: { resolution?: string | null } & Record<string, unknown>,
  now: string,
): TransitionOutcome {
  const evaluation = evaluateTransitions(issue, statuses, transitions, actor);
  const match = evaluation.allowed.find((a) => a.to.id === toStatusId);

  if (!match) {
    const blockedMatch = evaluation.blocked.find((b) => b.to?.id === toStatusId);
    if (blockedMatch) {
      throw new WorkflowError(blockedMatch.reason, 'role_not_permitted');
    }
    const target = statuses.find((s) => s.id === toStatusId);
    if (!target) throw new WorkflowError('Unknown target status', 'unknown_status');
    throw new WorkflowError(
      `No transition from the current status to "${target.name}"`,
      'transition_not_allowed',
    );
  }

  const missing = match.requiredFields.filter((field) => {
    const value = field === 'resolution' ? fields.resolution : fields[field];
    return value === undefined || value === null || value === '';
  });
  if (missing.length > 0) {
    throw new WorkflowError(
      `Missing required field(s): ${missing.join(', ')}`,
      'missing_required_fields',
      { fields: missing },
    );
  }

  const enteringDone = match.to.category === 'done';
  const wasDone = statuses.find((s) => s.id === issue.status_id)?.category === 'done';

  const outcome: TransitionOutcome = {
    status_id: match.to.id,
    resolution: enteringDone ? (fields.resolution ?? null) : null,
    resolved_at: enteringDone ? now : null,
  };

  if (!enteringDone && wasDone) {
    outcome.resolution = null;
    outcome.resolved_at = null;
  }

  if (match.transition.auto_assign_to_actor) {
    outcome.assignee_id = actorUserId;
  }

  return outcome;
}

/** Default statuses and transitions applied to a new project. */
export const DEFAULT_STATUS_TEMPLATE: { name: string; category: 'todo' | 'in_progress' | 'done' }[] =
  [
    { name: 'Open', category: 'todo' },
    { name: 'In Progress', category: 'in_progress' },
    { name: 'In Review', category: 'in_progress' },
    { name: 'Done', category: 'done' },
  ];

export const DEFAULT_RESOLUTIONS = [
  'Completed',
  'Duplicate',
  'Cannot Reproduce',
  'Won’t Do',
  'Declined',
] as const;
