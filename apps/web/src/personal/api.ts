import { request } from '../api';

export interface CapabilityView {
  mode: 'record' | 'legacy';
  stopped: boolean;
  allowed: string[];
  denied: string[];
}

export interface PersonalSession {
  user: { display_name: string };
  mode: 'record';
  timezone: string;
  capabilities: CapabilityView;
}

export interface LocalStatus {
  mode: 'record';
  database: 'ok' | 'unavailable';
  storage: 'ok' | 'unavailable' | 'not_configured';
  inactive_services: string[];
  /** Null where this app runs without the services beside it. */
  automation: { stop: boolean; discovery: boolean; search: boolean; applications: boolean } | null;
  denied_probes_24h: number;
}

export const personalApi = {
  signIn: (secret: string) =>
    request<{ ok: true }>('POST', '/auth/local/signin', { json: { secret } }),
  signOut: () => request<void>('POST', '/auth/signout'),
  session: () => request<PersonalSession>('GET', '/api/session'),
  localStatus: () => request<LocalStatus>('GET', '/api/local-status'),
  health: () => request<{ status: string; mode: string }>('GET', '/health'),
};
