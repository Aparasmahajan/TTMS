import type { Issue, Notification } from '@ttms/shared';
import type { RepoTx, Repositories } from '../repos/types.js';
import { logger } from '../logger.js';

/**
 * In-app notifications only for v1, written on assign, mention, comment on a watched
 * issue, and status change on a watched issue. Email sits behind an adapter interface so
 * a real transport can be dropped in without touching this service.
 */

export interface EmailAdapter {
  send(input: { to: string; subject: string; body: string }): Promise<void>;
}

/** The stub: records what would have been sent, so tests can assert on it. */
export class NoopEmailAdapter implements EmailAdapter {
  readonly sent: { to: string; subject: string; body: string }[] = [];

  async send(input: { to: string; subject: string; body: string }): Promise<void> {
    this.sent.push(input);
    logger.debug({ to: input.to, subject: input.subject }, 'Email suppressed (no transport configured)');
  }
}

export class NotificationService {
  constructor(
    private readonly repos: Repositories,
    private readonly email: EmailAdapter = new NoopEmailAdapter(),
  ) {}

  list(tenantId: string, userId: string, options?: { unreadOnly?: boolean; limit?: number }) {
    return this.repos.notifications.listForUser(tenantId, userId, options);
  }

  unreadCount(tenantId: string, userId: string): Promise<number> {
    return this.repos.notifications.unreadCount(tenantId, userId);
  }

  markRead(tenantId: string, tx: RepoTx, userId: string, ids: string[] | 'all'): Promise<number> {
    return this.repos.notifications.markRead(tenantId, tx, userId, ids);
  }

  /** Never notify someone about their own action. */
  private async emit(
    tenantId: string,
    tx: RepoTx,
    input: {
      userIds: readonly string[];
      actorId: string;
      kind: Notification['kind'];
      issueId: string | null;
      payload: Record<string, unknown>;
    },
  ): Promise<void> {
    const recipients = [...new Set(input.userIds)].filter((id) => id && id !== input.actorId);
    for (const userId of recipients) {
      const user = await this.repos.users.findById(tenantId, userId);
      // A deactivated user keeps their pending mentions; they see them on reactivation.
      if (!user) continue;
      await this.repos.notifications.create(tenantId, tx, {
        user_id: userId,
        kind: input.kind,
        issue_id: input.issueId,
        actor_id: input.actorId,
        payload: input.payload,
        read_at: null,
      });
    }
  }

  async issueAssigned(
    tenantId: string,
    tx: RepoTx,
    input: { issue: Issue; actorId: string; assigneeId: string },
  ): Promise<void> {
    await this.emit(tenantId, tx, {
      userIds: [input.assigneeId],
      actorId: input.actorId,
      kind: 'assigned',
      issueId: input.issue.id,
      payload: { key: input.issue.key, summary: input.issue.summary },
    });
  }

  async issueStatusChanged(
    tenantId: string,
    tx: RepoTx,
    input: { issue: Issue; actorId: string; fromStatus: string; toStatus: string },
  ): Promise<void> {
    await this.emit(tenantId, tx, {
      userIds: watchersOf(input.issue),
      actorId: input.actorId,
      kind: 'status_changed',
      issueId: input.issue.id,
      payload: {
        key: input.issue.key,
        summary: input.issue.summary,
        from: input.fromStatus,
        to: input.toStatus,
      },
    });
  }

  async commentAdded(
    tenantId: string,
    tx: RepoTx,
    input: { issue: Issue; actorId: string; mentions: readonly string[]; excerpt: string },
  ): Promise<void> {
    await this.emit(tenantId, tx, {
      userIds: input.mentions,
      actorId: input.actorId,
      kind: 'mentioned',
      issueId: input.issue.id,
      payload: { key: input.issue.key, summary: input.issue.summary, excerpt: input.excerpt },
    });
    const watchers = watchersOf(input.issue).filter((id) => !input.mentions.includes(id));
    await this.emit(tenantId, tx, {
      userIds: watchers,
      actorId: input.actorId,
      kind: 'commented',
      issueId: input.issue.id,
      payload: { key: input.issue.key, summary: input.issue.summary, excerpt: input.excerpt },
    });
  }

  async invited(
    tenantId: string,
    tx: RepoTx,
    input: { userId: string; actorId: string; inviteUrl: string; email: string; tenantName: string },
  ): Promise<void> {
    await this.repos.notifications.create(tenantId, tx, {
      user_id: input.userId,
      kind: 'invited',
      issue_id: null,
      actor_id: input.actorId,
      payload: { inviteUrl: input.inviteUrl },
      read_at: null,
    });
    await this.email.send({
      to: input.email,
      subject: `You have been invited to ${input.tenantName} on TTMS`,
      body: `Accept your invitation: ${input.inviteUrl}`,
    });
  }
}

function watchersOf(issue: Issue): string[] {
  const watchers = new Set(issue.watchers);
  if (issue.assignee_id) watchers.add(issue.assignee_id);
  watchers.add(issue.reporter_id);
  return [...watchers];
}

/** Parses @mentions out of a comment body against the tenant's users. */
export function extractMentions(
  body: string,
  users: readonly { id: string; display_name: string; email: string }[],
): string[] {
  const found = new Set<string>();
  const pattern = /@([\w.\-+]+(?:\s[\w.\-+]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body)) !== null) {
    const needle = match[1]!.trim().toLowerCase();
    const user = users.find(
      (u) =>
        u.display_name.toLowerCase() === needle ||
        u.email.toLowerCase() === needle ||
        u.email.split('@')[0]!.toLowerCase() === needle,
    );
    if (user) found.add(user.id);
  }
  return [...found];
}
