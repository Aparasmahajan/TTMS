'use client';

import type { IssueView } from '@ttms/shared';
import { Icon } from '@/components/primitives';

/**
 * The 409 banner (§7, §10).
 *
 * Non-destructive by construction: a concurrent edit is shown field by field, theirs
 * beside yours, and nothing is written until the user picks. It lives in its own file
 * rather than inside the detail screen because it is the one piece of that screen worth
 * asserting on its own.
 */
export function ConflictBanner({
  conflict,
  mine,
  onKeepMine,
  onTakeTheirs,
}: {
  conflict: { current: IssueView; fields: string[] };
  mine: IssueView;
  onKeepMine: (fields: string[]) => void;
  onTakeTheirs: () => void;
}) {
  // Only the fields that actually differ; the server may name more than it changed.
  const changed = conflict.fields.filter(
    (field) =>
      JSON.stringify((conflict.current as unknown as Record<string, unknown>)[field]) !==
      JSON.stringify((mine as unknown as Record<string, unknown>)[field]),
  );

  return (
    <div className="banner" role="alert" style={{ marginBottom: 'var(--space-5)', alignItems: 'flex-start' }}>
      <Icon.Warning />
      <div className="col" style={{ flex: 1 }}>
        <strong>Someone else changed this issue while you were editing.</strong>
        <span className="meta">Nothing has been overwritten. Choose which version to keep.</span>
        {changed.length > 0 && (
          <table className="table" style={{ marginTop: 'var(--space-4)' }}>
            <thead>
              <tr>
                <th>Field</th>
                <th>Theirs (saved)</th>
                <th>Yours</th>
              </tr>
            </thead>
            <tbody>
              {changed.map((field) => (
                <tr key={field}>
                  <td className="mono meta">{field}</td>
                  <td className="wrap-anywhere">{display((conflict.current as unknown as Record<string, unknown>)[field])}</td>
                  <td className="wrap-anywhere">{display((mine as unknown as Record<string, unknown>)[field])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row" style={{ marginTop: 'var(--space-4)' }}>
          <button className="btn btn-sm" onClick={() => onKeepMine(changed)}>
            Keep mine
          </button>
          <button className="btn btn-sm" onClick={onTakeTheirs}>
            Take theirs
          </button>
        </div>
      </div>
    </div>
  );
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}
