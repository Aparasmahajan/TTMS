'use client';

import { useTransientStore } from '@/lib/client/stores';
import { Modal } from '@/components/primitives';

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Global',
    items: [
      ['c', 'Create issue'],
      ['/', 'Search'],
      ['.', 'Command palette'],
      ['?', 'This sheet'],
      ['Esc', 'Close the topmost thing'],
    ],
  },
  {
    title: 'Navigation',
    items: [
      ['g b', 'Board'],
      ['g k', 'Backlog'],
      ['g l', 'List'],
      ['g s', 'Settings'],
    ],
  },
  {
    title: 'Board',
    items: [
      ['↑ ↓ ← →', 'Move focus between cards'],
      ['Enter', 'Open the focused issue'],
      ['a', 'Assign'],
      ['i', 'Assign to me'],
      ['1…9', 'Transition to the nth allowed status'],
      ['Space', 'Pick up a card, then arrows to move, Space to drop'],
    ],
  },
  {
    title: 'Issue',
    items: [
      ['e', 'Edit summary'],
      ['m', 'Comment'],
      ['a', 'Assign'],
      ['i', 'Assign to me'],
    ],
  },
];

export function ShortcutsSheet() {
  const close = () => useTransientStore.getState().setShortcutsOpen(false);
  return (
    <Modal title="Keyboard shortcuts" onClose={close} labelledBy="shortcuts-title">
      <div className="grid-2">
        {GROUPS.map((group) => (
          <div key={group.title}>
            <h4 style={{ marginBottom: 'var(--space-4)' }}>{group.title}</h4>
            <div className="shortcut-grid">
              {group.items.map(([keys, description]) => (
                <div key={keys} style={{ display: 'contents' }}>
                  <div>
                    {keys.split(' ').map((key) => (
                      <kbd key={key} style={{ marginRight: 2 }}>
                        {key}
                      </kbd>
                    ))}
                  </div>
                  <div className="muted">{description}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="meta" style={{ marginTop: 'var(--space-6)' }}>
        Shortcuts never fire while a text field has focus.
      </p>
    </Modal>
  );
}
