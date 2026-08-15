'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ApiError, apiPost } from '@/lib/client/api';
import { Icon } from '@/components/primitives';

function AcceptInviteForm() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await apiPost('/auth/accept-invite', {
        token,
        password,
        ...(displayName ? { display_name: displayName } : {}),
      });
      router.replace('/');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'That did not work. Try again.');
    } finally {
      setPending(false);
    }
  }

  if (!token) {
    return (
      <div className="banner banner-danger" role="alert">
        <Icon.Warning />
        This link is missing its invitation token. Ask an administrator to resend the invitation.
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      {error && (
        <div className="banner banner-danger" role="alert" style={{ marginBottom: 'var(--space-5)' }}>
          <Icon.Warning />
          {error}
        </div>
      )}
      <div className="field">
        <label className="field-label" htmlFor="displayName">
          Your name
        </label>
        <input
          id="displayName"
          className="input"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          placeholder="Leave blank to keep the invited name"
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="password">
          Choose a password
        </label>
        <input
          id="password"
          className="input"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          minLength={8}
        />
        <span className="field-hint">At least 8 characters.</span>
      </div>
      <button className="btn btn-primary btn-lg" style={{ width: '100%' }} type="submit" disabled={pending}>
        {pending ? 'Setting up…' : 'Accept invitation'}
      </button>
    </form>
  );
}

export default function AcceptInvitePage() {
  return (
    <main className="auth-layout" id="main">
      <div className="auth-card">
        <div className="row" style={{ marginBottom: 'var(--space-7)', justifyContent: 'center' }}>
          <span className="product-mark">
            <Icon.Board size={16} />
            TTMS
          </span>
        </div>
        <div className="panel">
          <div className="panel-header">
            <span className="panel-title">Accept your invitation</span>
          </div>
          <div className="panel-body">
            <Suspense fallback={<div className="skeleton" style={{ height: 120 }} />}>
              <AcceptInviteForm />
            </Suspense>
          </div>
        </div>
      </div>
    </main>
  );
}
