import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorMessage } from '../api';
import { personalApi } from './api';

/** Local owner sign-in: the secret from the owner-only file, sent by POST only. */
export function PersonalSignInPage() {
  const navigate = useNavigate();
  const id = useId();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!secret.trim()) {
      setError('Enter the owner secret.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await personalApi.signIn(secret);
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="content personal-signin">
      <h1>WoMA · Record mode</h1>
      <p className="muted">
        A private local workspace. Sign in with the owner secret from your instance&apos;s
        owner-only file (its location is printed by <code>pnpm personal:up</code>).
      </p>
      <form onSubmit={submit} className="card stack" noValidate>
        <label htmlFor={`${id}-secret`}>Owner secret</label>
        <input
          id={`${id}-secret`}
          name="secret"
          type="password"
          autoComplete="current-password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          autoFocus
        />
        {error && (
          <p id={`${id}-error`} role="alert" className="field-error">
            {error}
          </p>
        )}
        <button type="submit" className="button" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
