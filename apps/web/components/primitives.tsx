'use client';

import { type ReactNode } from 'react';
import type { IssuePriority, PermissionKey, StatusCategory } from '@ttms/shared';
import { useDialog } from '@/lib/client/hooks';

/**
 * The primitive kit. Thin-stroke geometry at 1.5px, no fills, and every marker pairs a
 * shape with text — priority and issue type are never carried by colour alone.
 */

// ---------------------------------------------------------------------------
// Icons — 1.5px stroke, 12px grid
// ---------------------------------------------------------------------------

type IconProps = { size?: number; label?: string };

function svgProps(size: number, label?: string) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    role: label ? ('img' as const) : ('presentation' as const),
    'aria-label': label,
    'aria-hidden': label ? undefined : true,
    focusable: false,
  };
}

export const Icon = {
  Square: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><rect x="3" y="3" width="10" height="10" /></svg>
  ),
  Triangle: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M8 3 14 13H2Z" /></svg>
  ),
  Circle: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><circle cx="8" cy="8" r="5" /></svg>
  ),
  Diamond: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M8 2 14 8 8 14 2 8Z" /></svg>
  ),
  Bar: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M3 8h10" /><path d="M3 5h6" /></svg>
  ),
  ChevronDown: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="m4 6 4 4 4-4" /></svg>
  ),
  ChevronRight: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="m6 4 4 4-4 4" /></svg>
  ),
  ChevronLeft: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="m10 4-4 4 4 4" /></svg>
  ),
  Close: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="m4 4 8 8M12 4l-8 8" /></svg>
  ),
  Plus: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M8 3v10M3 8h10" /></svg>
  ),
  Search: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><circle cx="7" cy="7" r="4" /><path d="m10 10 3 3" /></svg>
  ),
  Bell: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M4 11V7a4 4 0 0 1 8 0v4l1 2H3Z" /><path d="M7 13.5h2" /></svg>
  ),
  Board: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><rect x="2" y="3" width="4" height="10" /><rect x="7" y="3" width="4" height="6" /><rect x="12" y="3" width="2" height="8" /></svg>
  ),
  List: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M3 4h10M3 8h10M3 12h10" /></svg>
  ),
  Backlog: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><rect x="2" y="3" width="12" height="3" /><rect x="2" y="9" width="12" height="4" /></svg>
  ),
  Chart: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M3 13V7M8 13V3M13 13v-4" /></svg>
  ),
  Settings: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><circle cx="8" cy="8" r="2.5" /><path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M4 4l1 1M11 11l1 1M12 4l-1 1M5 11l-1 1" /></svg>
  ),
  Star: ({ size = 12, label, filled = false }: IconProps & { filled?: boolean }) => (
    <svg {...svgProps(size, label)} fill={filled ? 'currentColor' : 'none'}>
      <path d="m8 2.5 1.7 3.5 3.8.5-2.8 2.7.7 3.8L8 11.2 4.6 13l.7-3.8L2.5 6.5l3.8-.5Z" />
    </svg>
  ),
  Drag: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" /></svg>
  ),
  Watch: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M1.5 8S4 4 8 4s6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4Z" /><circle cx="8" cy="8" r="1.5" /></svg>
  ),
  Link: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M7 9a3 3 0 0 0 4 0l2-2a3 3 0 0 0-4-4L8 4" /><path d="M9 7a3 3 0 0 0-4 0L3 9a3 3 0 0 0 4 4l1-1" /></svg>
  ),
  Warning: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M8 2 15 14H1Z" /><path d="M8 6.5v3.5M8 12h.01" /></svg>
  ),
  Check: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="m3 8 3.5 3.5L13 5" /></svg>
  ),
  Print: ({ size = 12, label }: IconProps) => (
    <svg {...svgProps(size, label)}><path d="M4 6V2h8v4" /><path d="M4 12H2V6h12v6h-2" /><path d="M4 10h8v4H4z" /></svg>
  ),
};

const TYPE_ICONS: Record<string, (props: IconProps) => JSX.Element> = {
  square: Icon.Square,
  triangle: Icon.Triangle,
  circle: Icon.Circle,
  diamond: Icon.Diamond,
  bar: Icon.Bar,
};

export function TypeMarker({ iconKey, name }: { iconKey: string; name: string }) {
  const Glyph = TYPE_ICONS[iconKey] ?? Icon.Square;
  return (
    <span className="marker" title={name}>
      <Glyph label={`Type: ${name}`} />
    </span>
  );
}

/** Priority reads as a shape and a letter, so it survives greyscale and colour blindness. */
const PRIORITY_GLYPH: Record<IssuePriority, { text: string; title: string }> = {
  highest: { text: '↑↑', title: 'Highest' },
  high: { text: '↑', title: 'High' },
  medium: { text: '=', title: 'Medium' },
  low: { text: '↓', title: 'Low' },
  lowest: { text: '↓↓', title: 'Lowest' },
};

export function PriorityMarker({ priority, withText = false }: { priority: IssuePriority; withText?: boolean }) {
  const glyph = PRIORITY_GLYPH[priority] ?? PRIORITY_GLYPH.medium;
  return (
    <span className="row-tight meta" title={`Priority: ${glyph.title}`}>
      <span className="mono" aria-hidden>{glyph.text}</span>
      <span className={withText ? undefined : 'visually-hidden'}>{glyph.title}</span>
    </span>
  );
}

export function CategoryTag({ category, name }: { category: StatusCategory; name: string }) {
  const label = category === 'todo' ? 'To do' : category === 'in_progress' ? 'In progress' : 'Done';
  return (
    <span className="chip" title={`${name} — ${label}`}>
      {name}
    </span>
  );
}

export function Avatar({ name, size = 'md' }: { name: string | null; size?: 'sm' | 'md' }) {
  const initials = (name ?? '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? '')
    .join('');
  return (
    <span className={size === 'sm' ? 'avatar avatar-sm' : 'avatar'} title={name ?? 'Unassigned'} aria-hidden={!name}>
      {name ? initials : '–'}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Permission-aware button
// ---------------------------------------------------------------------------

export interface GuardedButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Null when permitted; the explanation when not. A disabled control always says why. */
  deniedReason?: string | null;
  permission?: PermissionKey;
}

export function GuardedButton({ deniedReason, permission: _permission, children, ...rest }: GuardedButtonProps) {
  const denied = Boolean(deniedReason);
  return (
    <button
      {...rest}
      disabled={rest.disabled || denied}
      title={deniedReason ?? rest.title}
      aria-disabled={denied || undefined}
      aria-describedby={undefined}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// States: empty, loading, error, denied
// ---------------------------------------------------------------------------

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="state">
      <div className="state-title">{title}</div>
      <p className="state-body">{body}</p>
      {action}
    </div>
  );
}

export function ErrorState({ title = 'That did not load', body, onRetry }: { title?: string; body: string; onRetry?: () => void }) {
  return (
    <div className="state" role="alert">
      <div className="state-title">{title}</div>
      <p className="state-body">{body}</p>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function DeniedState({ reason }: { reason: string }) {
  return (
    <div className="state">
      <div className="state-title">You do not have access to this</div>
      <p className="state-body">{reason}</p>
    </div>
  );
}

/** Skeletons mirror the final layout so nothing jumps when the data lands. */
export function SkeletonRows({ rows = 8, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="visually-hidden">Loading</span>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="list-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, column) => (
            <div key={column} className="skeleton" style={{ width: `${40 + ((row + column) % 5) * 12}%` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonCards({ count = 4 }: { count?: number }) {
  return (
    <div className="col" aria-busy="true">
      <span className="visually-hidden">Loading</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="card" style={{ cursor: 'default' }}>
          <div className="skeleton" style={{ width: '40%' }} />
          <div className="skeleton" style={{ width: '86%' }} />
          <div className="skeleton" style={{ width: '60%' }} />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide = false,
  labelledBy = 'modal-title',
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  labelledBy?: string;
}) {
  const ref = useDialog(true, onClose);
  return (
    <div
      className="scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={wide ? 'modal modal-wide' : 'modal'} role="dialog" aria-modal="true" aria-labelledby={labelledBy} ref={ref}>
        <div className="modal-header">
          <h2 id={labelledBy} className="panel-title">
            {title}
          </h2>
          <button className="btn btn-quiet btn-icon" onClick={onClose} aria-label="Close">
            <Icon.Close />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div
      className="progress-track"
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      title={`${done} of ${total} (${percent}%)`}
    >
      <div className="progress-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toISOString().slice(0, 10);
}

export function formatRelative(value: string | null | undefined): string {
  if (!value) return '—';
  const then = Date.parse(value);
  if (Number.isNaN(then)) return '—';
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(then).toISOString().slice(0, 10);
}
