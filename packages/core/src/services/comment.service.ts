import type { Comment } from '@ttms/shared';
import { forbidden, gone, notFound } from '../errors.js';
import type { Repositories } from '../repos/types.js';
import type { AccessService, Actor } from './access.service.js';
import { AuditService } from './audit.service.js';
import { extractMentions, type NotificationService } from './notification.service.js';

export class CommentService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  async list(actor: Actor, issueId: string): Promise<Comment[]> {
    const issue = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!issue) throw notFound('Issue not found');
    await this.access.require(actor, issue.project_id, 'issue.view');
    return this.repos.comments.listForIssue(actor.tenantId, issueId);
  }

  async create(actor: Actor, issueId: string, body: string, explicitMentions: string[] = []): Promise<Comment> {
    const issue = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!issue) throw gone('This issue has been deleted.');
    await this.access.requireWritableProject(actor, issue.project_id, 'comment.create');

    const users = await this.repos.users.list(actor.tenantId);
    const mentions = [...new Set([...explicitMentions, ...extractMentions(body, users)])];

    return this.repos.transaction('comment.create', async (tx) => {
      const comment = await this.repos.comments.create(actor.tenantId, tx, {
        issue_id: issueId,
        author_id: actor.userId,
        body,
        mentions,
        edited_at: null,
        deleted_at: null,
      });

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'commented',
        changes: [{ field: 'comment', from: '', to: excerpt(body) }],
      });

      await this.notifications.commentAdded(actor.tenantId, tx, {
        issue,
        actorId: actor.userId,
        mentions,
        excerpt: excerpt(body),
      });

      return comment;
    });
  }

  async update(actor: Actor, commentId: string, body: string): Promise<Comment> {
    const comment = await this.repos.comments.findById(actor.tenantId, commentId);
    if (!comment || comment.deleted_at) throw gone('This comment has been deleted.');
    const issue = await this.repos.issues.findById(actor.tenantId, comment.issue_id);
    if (!issue) throw gone('This issue has been deleted.');

    await this.requireCommentPermission(actor, issue.project_id, comment.author_id, 'edit');
    const users = await this.repos.users.list(actor.tenantId);

    return this.repos.transaction('comment.update', async (tx) => {
      const updated = await this.repos.comments.update(actor.tenantId, tx, commentId, {
        body,
        mentions: extractMentions(body, users),
        edited_at: tx.now,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issue.id,
        action: 'comment_edited',
        changes: [{ field: 'comment', from: excerpt(comment.body), to: excerpt(body) }],
      });
      return updated;
    });
  }

  /** Comments are soft-deleted so the thread keeps its shape and authorship. */
  async delete(actor: Actor, commentId: string): Promise<void> {
    const comment = await this.repos.comments.findById(actor.tenantId, commentId);
    if (!comment || comment.deleted_at) return;
    const issue = await this.repos.issues.findById(actor.tenantId, comment.issue_id);
    if (!issue) return;

    await this.requireCommentPermission(actor, issue.project_id, comment.author_id, 'delete');

    await this.repos.transaction('comment.delete', async (tx) => {
      await this.repos.comments.update(actor.tenantId, tx, commentId, { deleted_at: tx.now });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issue.id,
        action: 'comment_deleted',
      });
    });
  }

  private async requireCommentPermission(
    actor: Actor,
    projectId: string,
    authorId: string,
    action: 'edit' | 'delete',
  ): Promise<void> {
    const access = await this.access.accessFor(actor.tenantId, actor.userId, projectId);
    const anyKey = action === 'edit' ? 'comment.edit.any' : 'comment.delete.any';
    const ownKey = action === 'edit' ? 'comment.edit.own' : 'comment.delete.own';
    if (access.permissions.has(anyKey)) return;
    if (access.permissions.has(ownKey) && authorId === actor.userId) return;
    throw forbidden(`Requires ${anyKey} in this project`, { permission: anyKey });
  }
}

function excerpt(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > 140 ? `${flat.slice(0, 137)}…` : flat;
}
