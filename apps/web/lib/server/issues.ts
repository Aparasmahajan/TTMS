import { ServiceError, gone } from '@ttms/core';
import type { Runtime, Actor } from '@ttms/core';

/**
 * Resolves the issue a write is aimed at.
 *
 * A caller that sends the `updated_at` it read is demonstrably holding the row. If that
 * row is not there any more it was deleted underneath them, and §10 asks for **410 with
 * a closing explanation** rather than a bare 404 — the detail screen closes itself on
 * exactly that code.
 *
 * Without an `updated_at` there is nothing to distinguish "deleted" from "never
 * existed", and 404 is the honest answer.
 */
export async function resolveIssueForWrite(
  runtime: Runtime,
  actor: Actor,
  keyOrId: string,
  heldUpdatedAt: string | undefined | null,
) {
  try {
    return await runtime.services.issues.getByKeyOrId(actor, keyOrId);
  } catch (error) {
    if (heldUpdatedAt && error instanceof ServiceError && error.code === 'not_found') {
      throw gone('This issue has been deleted.');
    }
    throw error;
  }
}
