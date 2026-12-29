import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { server } from './server';

const SESSION = {
  user: { display_name: 'Owner' },
  mode: 'record',
  timezone: 'America/Chicago',
  capabilities: {
    mode: 'record',
    stopped: false,
    allowed: ['local_records'],
    denied: ['model_call'],
  },
};
const STATUS = {
  mode: 'record',
  database: 'ok',
  storage: 'ok',
  inactive_services: ['Email (sending and mailbox polling)'],
  automation: null,
  denied_probes_24h: 0,
};

let meta: HTMLMetaElement;
beforeEach(() => {
  meta = document.createElement('meta');
  meta.name = 'wma-mode';
  meta.content = 'record';
  document.head.appendChild(meta);
});
afterEach(() => meta.remove());

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('Record-mode shell (00.3)', () => {
  it('redirects to the local sign-in, which never offers Google or demo entry', async () => {
    server.use(
      http.get('/api/session', () =>
        HttpResponse.json(
          { code: 'unauthenticated', message: 'Sign in required' },
          { status: 401 },
        ),
      ),
    );
    renderAt('/reports/weekly');
    expect(await screen.findByLabelText('Owner secret')).toBeInTheDocument();
    expect(screen.queryByText(/google/i)).toBeNull();
    expect(screen.queryByText(/demo/i)).toBeNull();
  });

  it('keeps input and explains a wrong secret, then lands on a usable home', async () => {
    let signedIn = false;
    server.use(
      http.post('/auth/local/signin', async ({ request }) => {
        const { secret } = (await request.json()) as { secret: string };
        if (secret !== 'right-secret') {
          return HttpResponse.json(
            { code: 'invalid_credentials', message: 'That secret did not match this instance.' },
            { status: 401 },
          );
        }
        signedIn = true;
        return HttpResponse.json({ ok: true });
      }),
      http.get('/api/session', () =>
        signedIn
          ? HttpResponse.json(SESSION)
          : HttpResponse.json({ code: 'unauthenticated' }, { status: 401 }),
      ),
      http.get('/api/local-status', () => HttpResponse.json(STATUS)),
      http.get('/api/reports/dashboard', () =>
        HttpResponse.json({ today: '2026-12-21', reminders: [], weeks: [] }),
      ),
    );
    const user = userEvent.setup();
    renderAt('/signin');
    const field = await screen.findByLabelText('Owner secret');
    expect(field).toHaveFocus();
    await user.type(field, 'wrong{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('did not match');
    expect(field).toHaveValue('wrong');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.clear(field);
    await user.type(field, 'right-secret');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Record mode' })).toBeInTheDocument();
    expect(screen.getByText('America/Chicago')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('OK')).toHaveLength(2));
    expect(screen.getByText('Email (sending and mailbox polling)')).toBeInTheDocument();
    // Only screens that exist are linked; no onboarding, survey, run or demo links.
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect([...nav.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/',
      '/ledger',
      '/ledger/new',
      '/reports',
      '/openings',
      '/leads',
      '/applications',
      '/profile',
    ]);
    for (const link of screen.getAllByRole('link')) {
      expect(link.textContent).not.toMatch(/survey|connections|runs|inbox|demo|google/i);
    }
  });

  it.each([
    [
      { stop: false, discovery: true, search: true, applications: true },
      ['Off', 'On', 'On. See Openings', /^On\. It sends what/],
    ],
    [
      { stop: false, discovery: true, search: false, applications: false },
      ['Off', 'On', 'Off. See Openings', 'Off'],
    ],
    [
      { stop: true, discovery: false, search: false, applications: true },
      ['On: nothing is read or sent', 'Off', 'Off. See Openings', 'On, but held by stop'],
    ],
  ])('says what runs beside the app: %o', async (automation, said) => {
    server.use(
      http.get('/api/session', () => HttpResponse.json(SESSION)),
      http.get('/api/local-status', () => HttpResponse.json({ ...STATUS, automation })),
      http.get('/api/reports/dashboard', () =>
        HttpResponse.json({ today: '2026-12-21', reminders: [], weeks: [] }),
      ),
    );
    renderAt('/');
    const card = await screen.findByRole('region', { name: 'Runs beside this app' });
    const facts = [...card.querySelectorAll('dd')].map((d) => d.textContent);
    said.forEach((s, i) => expect(facts[i]).toMatch(s));
    // The list of what the app does not do is about the app alone.
    expect(screen.queryByText(/inactive/i)).toBeNull();
    const never = screen.getByRole('region', { name: 'What this app never does itself' });
    expect(never).toHaveTextContent('not about the services above');
  });

  it('signs out and returns to sign-in', async () => {
    let signedIn = true;
    server.use(
      http.get('/api/session', () =>
        signedIn
          ? HttpResponse.json(SESSION)
          : HttpResponse.json({ code: 'unauthenticated' }, { status: 401 }),
      ),
      http.get('/api/local-status', () => HttpResponse.json(STATUS)),
      http.get('/api/reports/dashboard', () =>
        HttpResponse.json({ today: '2026-12-21', reminders: [], weeks: [] }),
      ),
      http.post('/auth/signout', () => {
        signedIn = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderAt('/');
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText('Owner secret')).toBeInTheDocument();
  });
});
