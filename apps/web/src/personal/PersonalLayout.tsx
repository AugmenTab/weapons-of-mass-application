import { createContext, useContext, useEffect, useState } from 'react';
import { Navigate, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { ApiError } from '../api';
import { Loading } from '../components/Loading';
import { personalApi, type PersonalSession } from './api';

const SessionContext = createContext<PersonalSession | null>(null);
export const usePersonalSession = () => useContext(SessionContext);

/** Personal shell: owner session required; only screens that exist are linked. */
export function PersonalLayout() {
  const navigate = useNavigate();
  const [session, setSession] = useState<PersonalSession | null>(null);
  const [unauth, setUnauth] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    personalApi
      .session()
      .then((s) => live && setSession(s))
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) setUnauth(true);
        else setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (unauth) return <Navigate to="/signin" replace />;
  if (failed)
    return (
      <p role="alert" className="banner error">
        The local server could not be reached. Check <code>docker compose ps</code>, then reload.
      </p>
    );
  if (!session) return <Loading pad />;

  async function signOut() {
    try {
      await personalApi.signOut();
    } finally {
      navigate('/signin', { replace: true });
    }
  }

  return (
    <SessionContext.Provider value={session}>
      <div className="shell">
        <header className="topbar">
          <NavLink to="/" className="brand" aria-label="Home">
            WoMA
          </NavLink>
          <span className="badge" aria-label="Mode">
            Record mode
          </span>
          <nav aria-label="Main">
            <NavLink to="/" end>
              Home
            </NavLink>
            <NavLink to="/ledger" end>
              History
            </NavLink>
            <NavLink to="/ledger/new">Record</NavLink>
            <NavLink to="/reports">Reports</NavLink>
            <NavLink to="/openings">Openings</NavLink>
            <NavLink to="/leads">Leads</NavLink>
            <NavLink to="/applications">Applications</NavLink>
            <NavLink to="/profile">Profile</NavLink>
          </nav>
          <span className="spacer" />
          <button type="button" className="link" onClick={signOut}>
            Sign out
          </button>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </SessionContext.Provider>
  );
}
