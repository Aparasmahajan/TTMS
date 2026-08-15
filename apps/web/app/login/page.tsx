'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost } from '@/lib/client/api';
import { Icon } from '@/components/primitives';

const FormSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
});
type FormValues = z.infer<typeof FormSchema>;

interface TenantChoice {
  id: string;
  name: string;
  slug: string;
}

/**
 * Email + password. If the email exists in more than one organisation, the server
 * answers with the choices instead of a token and this screen asks which one.
 */
export default function LoginPage() {
  return (
    <Suspense fallback={<main className="auth-layout" id="main" />}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();

  const [choices, setChoices] = useState<TenantChoice[] | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: { email: '', password: '' },
  });

  const next = params.get('next') ?? '/';

  async function submit(values: FormValues, tenantId?: string) {
    setPending(true);
    setServerError(null);
    try {
      const result = await apiPost<{ tenantChoices?: TenantChoice[]; accessToken?: string }>('/auth/login', {
        ...values,
        ...(tenantId ? { tenantId } : {}),
      });

      if (result.tenantChoices && !tenantId) {
        setChoices(result.tenantChoices);
        return;
      }

      // A tenant switch must not leave another organisation's data in the cache.
      queryClient.clear();
      router.replace(next);
      router.refresh();
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : 'Sign-in failed. Try again.');
      form.setFocus('email');
    } finally {
      setPending(false);
    }
  }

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
            <span className="panel-title">{choices ? 'Choose an organisation' : 'Sign in'}</span>
          </div>

          <div className="panel-body">
            {serverError && (
              <div className="banner banner-danger" role="alert" style={{ marginBottom: 'var(--space-5)' }}>
                <Icon.Warning />
                {serverError}
              </div>
            )}

            {choices ? (
              <div className="col">
                <p className="meta">This email belongs to more than one organisation.</p>
                {choices.map((choice) => (
                  <button
                    key={choice.id}
                    className="btn btn-lg"
                    style={{ justifyContent: 'flex-start' }}
                    disabled={pending}
                    onClick={() => submit(form.getValues(), choice.id)}
                  >
                    {choice.name}
                    <span className="meta">/{choice.slug}</span>
                  </button>
                ))}
                <button className="btn btn-quiet btn-sm" onClick={() => setChoices(null)}>
                  Use a different email
                </button>
              </div>
            ) : (
              <form onSubmit={form.handleSubmit((values) => submit(values))} noValidate>
                <div className="field">
                  <label className="field-label" htmlFor="email">
                    Email
                  </label>
                  <input
                    id="email"
                    className={form.formState.errors.email ? 'input input-invalid' : 'input'}
                    type="email"
                    autoComplete="username"
                    autoFocus
                    aria-invalid={Boolean(form.formState.errors.email)}
                    {...form.register('email')}
                  />
                  {form.formState.errors.email && (
                    <span className="field-error">{form.formState.errors.email.message}</span>
                  )}
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="password">
                    Password
                  </label>
                  <input
                    id="password"
                    className={form.formState.errors.password ? 'input input-invalid' : 'input'}
                    type="password"
                    autoComplete="current-password"
                    aria-invalid={Boolean(form.formState.errors.password)}
                    {...form.register('password')}
                  />
                  {form.formState.errors.password && (
                    <span className="field-error">{form.formState.errors.password.message}</span>
                  )}
                </div>

                <button className="btn btn-primary btn-lg" style={{ width: '100%' }} type="submit" disabled={pending}>
                  {pending ? 'Signing in…' : 'Sign in'}
                </button>
              </form>
            )}
          </div>
        </div>

        <p className="meta" style={{ marginTop: 'var(--space-5)', textAlign: 'center' }}>
          Seeded demo: <span className="mono">ada.blomqvist@northwind.example</span> / <span className="mono">password123</span>
        </p>
      </div>
    </main>
  );
}
