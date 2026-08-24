import type { Repositories } from '../repos/types.js';
import { notFound, validationFailed } from '../errors.js';
import type { AccessService, Actor } from './access.service.js';

/**
 * Four reports, all agile-gated, all computed here as plain series. The client draws
 * them as SVG — there is no charting dependency anywhere in the build.
 */

export interface BurndownPoint {
  date: string;
  remaining: number;
  ideal: number;
}

export interface EpicBurndownPoint {
  date: string;
  /** The epic's scope that day. It climbs when work is added, which is the thing to see. */
  total: number;
  /** What was still open that day. */
  remaining: number;
}

export interface EpicBurndown {
  epicId: string;
  epicKey: string;
  epicSummary: string;
  /**
   * What is being burnt down. An epic whose children are unestimated has a points chart
   * that is flat at zero and says nothing, so the series counts issues instead and the
   * client labels the axis from this rather than assuming.
   */
  unit: 'points' | 'issues';
  points: EpicBurndownPoint[];
}

/** The longest epic burndown that will be drawn, in days. See `epicBurndown`. */
const MAX_EPIC_DAYS = 365;

export interface EpicSummary {
  id: string;
  key: string;
  summary: string;
  /** Whether the epic has reached a done status, so the picker can say so. */
  done: boolean;
}

export interface VelocityPoint {
  sprintId: string;
  sprintName: string;
  committed: number;
  completed: number;
}

export interface CumulativeFlowPoint {
  date: string;
  /** Status name -> issue count on that date. */
  counts: Record<string, number>;
}

export class ReportService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
  ) {}

  private async requireAgile(actor: Actor, projectId: string) {
    await this.access.require(actor, projectId, 'project.view');
    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    if (!project) throw notFound('Project not found');
    if (!project.features.agile) {
      throw validationFailed('Reports are available once agile features are switched on for this project.');
    }
    return project;
  }

  /**
   * Points remaining per day against the ideal line. "Remaining" is reconstructed from
   * the audit log: an issue counts as done from the moment it entered a done status.
   */
  async burndown(actor: Actor, sprintId: string): Promise<{ points: BurndownPoint[]; sprintName: string }> {
    const sprint = await this.repos.sprints.findById(actor.tenantId, sprintId);
    if (!sprint) throw notFound('Sprint not found');
    await this.requireAgile(actor, sprint.project_id);

    const [issues, statuses] = await Promise.all([
      this.repos.issues.listBySprint(actor.tenantId, sprintId),
      this.repos.statuses.listForProject(actor.tenantId, sprint.project_id),
    ]);
    const doneNames = new Set(statuses.filter((s) => s.category === 'done').map((s) => s.name));

    const start = sprint.start_date ? new Date(sprint.start_date) : new Date();
    const end = sprint.end_date ? new Date(sprint.end_date) : new Date();
    const days = dayRange(start, end);
    const totalPoints = issues.reduce((sum, issue) => sum + (issue.story_points ?? 0), 0);

    // When each issue became done, from the audit trail.
    const doneAt = new Map<string, string>();
    for (const issue of issues) {
      if (issue.resolved_at) {
        doneAt.set(issue.id, issue.resolved_at);
        continue;
      }
      const history = await this.repos.audit.listForEntity(actor.tenantId, 'issue', issue.id);
      const entry = history.filter((h) => h.field === 'status_id' && doneNames.has(h.new_value)).at(-1);
      if (entry) doneAt.set(issue.id, entry.at);
    }

    const points: BurndownPoint[] = days.map((day, index) => {
      const cutoff = `${day}T23:59:59.999Z`;
      const burned = issues.reduce((sum, issue) => {
        const at = doneAt.get(issue.id);
        return at && at <= cutoff ? sum + (issue.story_points ?? 0) : sum;
      }, 0);
      const ideal = days.length > 1 ? totalPoints * (1 - index / (days.length - 1)) : 0;
      return {
        date: day,
        remaining: Math.max(0, totalPoints - burned),
        ideal: Math.round(ideal * 10) / 10,
      };
    });

    return { points, sprintName: sprint.name };
  }

  /** The epics of a project, newest last, for the picker above the epic burndown. */
  async listEpics(actor: Actor, projectId: string): Promise<EpicSummary[]> {
    await this.requireAgile(actor, projectId);
    const [issues, types, statuses] = await Promise.all([
      this.repos.issues.listForProject(actor.tenantId, projectId),
      this.repos.issueTypes.listForProject(actor.tenantId, projectId),
      this.repos.statuses.listForProject(actor.tenantId, projectId),
    ]);
    const epicTypeIds = new Set(types.filter((type) => type.is_epic).map((type) => type.id));
    const doneIds = new Set(statuses.filter((status) => status.category === 'done').map((status) => status.id));

    return issues
      .filter((issue) => epicTypeIds.has(issue.type_id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((issue) => ({
        id: issue.id,
        key: issue.key,
        summary: issue.summary,
        done: doneIds.has(issue.status_id),
      }));
  }

  /**
   * Scope and remaining work in one epic, per day (§8.10).
   *
   * Two lines rather than the sprint burndown's one-plus-ideal, because an epic has no
   * ideal: it has no agreed end date to draw a line to. What it has instead is scope that
   * moves, so the chart shows the scope line and the remaining line and the gap between
   * them is progress. A remaining line that stays parallel to a climbing scope line is an
   * epic that is being added to as fast as it is being finished, which is the single most
   * useful thing an epic burndown can tell anyone.
   *
   * Both the day an issue joined the epic and the day it was finished come from the audit
   * log, so an issue moved into the epic late widens the scope from the day it *joined*
   * rather than retroactively from the day it was created.
   */
  async epicBurndown(actor: Actor, epicId: string): Promise<EpicBurndown> {
    const epic = await this.repos.issues.findById(actor.tenantId, epicId);
    if (!epic) throw notFound('Epic not found');
    await this.requireAgile(actor, epic.project_id);

    const [children, statuses] = await Promise.all([
      this.repos.issues.listByEpic(actor.tenantId, epicId),
      this.repos.statuses.listForProject(actor.tenantId, epic.project_id),
    ]);
    const doneNames = new Set(statuses.filter((status) => status.category === 'done').map((status) => status.name));
    const doneIds = new Set(statuses.filter((status) => status.category === 'done').map((status) => status.id));

    const header = {
      epicId: epic.id,
      epicKey: epic.key,
      epicSummary: epic.summary,
    };

    if (children.length === 0) {
      return { ...header, unit: 'issues', points: [] };
    }

    // An epic of unestimated issues burns down by count. Deciding once, here, keeps the
    // client from having to guess what a total of zero means.
    const unit: 'points' | 'issues' = children.some((child) => (child.story_points ?? 0) > 0) ? 'points' : 'issues';
    const weight = (child: (typeof children)[number]) => (unit === 'points' ? (child.story_points ?? 0) : 1);

    /** For each child: the day it joined the epic, and the day it was finished. */
    const joined = new Map<string, string>();
    const doneAt = new Map<string, string>();
    for (const child of children) {
      const history = await this.repos.audit.listForEntity(actor.tenantId, 'issue', child.id);

      const joinEntry = history.filter((entry) => entry.field === 'epic_id' && entry.new_value === epicId).at(-1);
      joined.set(child.id, joinEntry?.at ?? child.created_at);

      if (child.resolved_at) {
        doneAt.set(child.id, child.resolved_at);
        continue;
      }
      // A transition records the status *name*; a plain PATCH of status_id records the id.
      // Both reach the audit log, so both are read.
      const doneEntry = history
        .filter(
          (entry) =>
            entry.field === 'status_id' && (doneNames.has(entry.new_value) || doneIds.has(entry.new_value)),
        )
        .at(-1);
      if (doneEntry) doneAt.set(child.id, doneEntry.at);
      else if (doneIds.has(child.status_id)) doneAt.set(child.id, child.updated_at);
    }

    // The window ends today and runs back to the first join, but no further than a year:
    // `dayRange` stops after 400 points, and a chart that silently *ends* mid-history is
    // worse than one that openly starts late. Work that joined before the window still
    // counts towards the scope on the first day, because the scope is cumulative — the
    // series starts later, it does not start smaller.
    const earliest = [...joined.values()].sort()[0] ?? epic.created_at;
    const end = new Date();
    const floor = new Date(end.getTime() - (MAX_EPIC_DAYS - 1) * 86_400_000);
    const start = new Date(earliest) < floor ? floor : new Date(earliest);
    const days = dayRange(start, end);

    const points: EpicBurndownPoint[] = days.map((day) => {
      const cutoff = `${day}T23:59:59.999Z`;
      let total = 0;
      let remaining = 0;
      for (const child of children) {
        if ((joined.get(child.id) ?? child.created_at) > cutoff) continue;
        total += weight(child);
        const finished = doneAt.get(child.id);
        if (!finished || finished > cutoff) remaining += weight(child);
      }
      return { date: day, total, remaining };
    });

    return { ...header, unit, points };
  }

  /** Committed vs completed points across the last ten closed sprints. */
  async velocity(actor: Actor, projectId: string): Promise<VelocityPoint[]> {
    await this.requireAgile(actor, projectId);
    const [sprints, statuses] = await Promise.all([
      this.repos.sprints.listForProject(actor.tenantId, projectId),
      this.repos.statuses.listForProject(actor.tenantId, projectId),
    ]);
    const doneIds = new Set(statuses.filter((s) => s.category === 'done').map((s) => s.id));

    const closed = sprints
      .filter((s) => s.state === 'closed')
      .sort((a, b) => (a.completed_at ?? '').localeCompare(b.completed_at ?? ''))
      .slice(-10);

    const out: VelocityPoint[] = [];
    for (const sprint of closed) {
      const issues = await this.repos.issues.listBySprint(actor.tenantId, sprint.id);
      out.push({
        sprintId: sprint.id,
        sprintName: sprint.name,
        committed: issues.reduce((sum, i) => sum + (i.story_points ?? 0), 0),
        completed: issues
          .filter((i) => doneIds.has(i.status_id))
          .reduce((sum, i) => sum + (i.story_points ?? 0), 0),
      });
    }
    return out;
  }

  /** Issue count per status per day over the requested window. */
  async cumulativeFlow(actor: Actor, projectId: string, days = 30): Promise<CumulativeFlowPoint[]> {
    await this.requireAgile(actor, projectId);
    const [issues, statuses] = await Promise.all([
      this.repos.issues.listForProject(actor.tenantId, projectId),
      this.repos.statuses.listForProject(actor.tenantId, projectId),
    ]);

    const end = new Date();
    const start = new Date(end.getTime() - (days - 1) * 86_400_000);
    const dates = dayRange(start, end);

    // Replay status changes from the audit log to know where each issue sat each day.
    const timelines = new Map<string, { at: string; status: string }[]>();
    for (const issue of issues) {
      const history = await this.repos.audit.listForEntity(actor.tenantId, 'issue', issue.id);
      const entries = history
        .filter((h) => h.field === 'status_id')
        .map((h) => ({ at: h.at, status: h.new_value }));
      timelines.set(issue.id, entries);
    }

    const nameById = new Map(statuses.map((s) => [s.id, s.name]));
    const firstStatusName = statuses[0]?.name ?? 'Open';

    return dates.map((date) => {
      const cutoff = `${date}T23:59:59.999Z`;
      const counts: Record<string, number> = {};
      for (const status of statuses) counts[status.name] = 0;

      for (const issue of issues) {
        if (issue.created_at > cutoff) continue;
        const entries = timelines.get(issue.id) ?? [];
        const applicable = entries.filter((e) => e.at <= cutoff);
        const name =
          applicable.length > 0
            ? (applicable[applicable.length - 1]!.status ?? firstStatusName)
            : (nameById.get(issue.status_id) ?? firstStatusName);
        // Audit rows store the human-readable status name.
        counts[name] = (counts[name] ?? 0) + 1;
      }
      return { date, counts };
    });
  }
}

function dayRange(start: Date, end: Date): string[] {
  const out: string[] = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  // A sprint with no dates still produces a single point rather than an empty chart.
  if (cursor > last) return [cursor.toISOString().slice(0, 10)];
  while (cursor <= last) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (out.length > 400) break;
  }
  return out;
}
