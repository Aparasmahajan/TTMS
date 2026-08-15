import { AppShell } from '@/components/shell/AppShell';

export const dynamic = 'force-dynamic';

/**
 * `modal` is a parallel route slot. Opening an issue from the board fills it via the
 * intercepting route in @modal/(.)browse/[key], so the board stays mounted underneath.
 */
export default function AppLayout({
  children,
  modal,
}: {
  children: React.ReactNode;
  modal: React.ReactNode;
}) {
  return (
    <AppShell>
      {children}
      {modal}
    </AppShell>
  );
}
