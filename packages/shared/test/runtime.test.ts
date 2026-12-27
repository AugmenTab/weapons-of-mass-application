import { afterEach, describe, expect, it } from 'vitest';
import {
  assertExternalCapability,
  CapabilityDeniedError,
  capabilityView,
  EXTERNAL_CAPABILITIES,
  LOCAL_CAPABILITIES,
  resolveRuntime,
  RuntimeConfigError,
  setStopProbe,
} from '../src';

afterEach(() => setStopProbe(null));

describe('runtime mode contract (00.2)', () => {
  it('Record allows exactly the local capabilities and denies every external one', () => {
    const rt = resolveRuntime({ WMA_MODE: 'record' });
    expect(rt.instance).toBe('personal');
    for (const c of LOCAL_CAPABILITIES) expect(rt.capabilities[c]).toBe(true);
    for (const c of EXTERNAL_CAPABILITIES) expect(rt.capabilities[c]).toBe(false);
    const view = capabilityView(rt);
    expect(view.denied).toEqual([...EXTERNAL_CAPABILITIES]);
    expect(view.allowed).toEqual([...LOCAL_CAPABILITIES]);
  });

  it('discover reads public sources and can do nothing else', () => {
    const env = { WMA_MODE: 'discover', WMA_HOME: '/tmp/x' };
    const rt = resolveRuntime(env);
    expect(EXTERNAL_CAPABILITIES.filter((c) => rt.capabilities[c])).toEqual([
      'external_read',
      'lead_fetch',
      'scheduler_dispatch',
    ]);
    for (const c of [
      'model_call',
      'mailbox_poll',
      'outbound_email',
      'browser_action',
      'job_board_write',
    ] as const)
      expect(() => assertExternalCapability(c, env)).toThrow(CapabilityDeniedError);
    expect(() => assertExternalCapability('external_read', { ...env, WMA_STOP: '1' })).toThrow(
      CapabilityDeniedError,
    );
    expect(() => resolveRuntime({ WMA_MODE: 'discover' })).toThrow(RuntimeConfigError);
  });

  it('apply opens and sends a form, and can do nothing else', () => {
    const env = { WMA_MODE: 'apply', WMA_HOME: '/tmp/x' };
    const rt = resolveRuntime(env);
    expect([rt.instance, EXTERNAL_CAPABILITIES.filter((c) => rt.capabilities[c])]).toEqual([
      'personal',
      ['external_read', 'job_board_write', 'browser_action'],
    ]);
    for (const c of ['external_read', 'job_board_write', 'browser_action'] as const)
      expect(() => assertExternalCapability(c, { ...env, WMA_STOP: '1' })).toThrow(
        CapabilityDeniedError,
      );
    expect(() => resolveRuntime({ WMA_MODE: 'apply' })).toThrow(RuntimeConfigError);
  });

  it('covers the commercial and lead denials named by the handoff', () => {
    for (const c of [
      'lead_fetch',
      'client_outreach',
      'proposal_submit',
      'terms_accept',
      'contract_execute',
      'payment_action',
      'model_call',
      'mailbox_poll',
      'workflow_dispatch',
    ] as const) {
      expect(() => assertExternalCapability(c, { WMA_MODE: 'record' })).toThrow(
        CapabilityDeniedError,
      );
    }
  });

  it.each([
    ['missing', {}],
    ['empty', { WMA_MODE: '' }],
    ['misspelled', { WMA_MODE: 'recrod' }],
    ['upper case', { WMA_MODE: 'RECORD' }],
    ['a future mode', { WMA_MODE: 'assisted' }],
  ])('a %s mode fails closed', (_n, env) => {
    expect(() => resolveRuntime(env)).toThrow(RuntimeConfigError);
    expect(() => assertExternalCapability('model_call', env)).toThrow(CapabilityDeniedError);
  });

  it('legacy is never available inside a personal configuration', () => {
    expect(() => resolveRuntime({ WMA_MODE: 'legacy', WMA_HOME: '/tmp/x' })).toThrow(
      RuntimeConfigError,
    );
    expect(() =>
      assertExternalCapability('outbound_email', { WMA_MODE: 'legacy', WMA_HOME: '/tmp/x' }),
    ).toThrow(CapabilityDeniedError);
  });

  it('real-looking provider credentials grant nothing', () => {
    const env = {
      WMA_MODE: 'record',
      ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEFAKEFAKE',
      GOOGLE_CLIENT_ID: '123-fake.apps.googleusercontent.com',
      DEMO_LOGIN_TOKEN: 'demo-token',
      LLM_BACKEND: 'claude-code',
    };
    for (const c of EXTERNAL_CAPABILITIES) {
      expect(() => assertExternalCapability(c, env)).toThrow(CapabilityDeniedError);
    }
  });

  it('the stop flag wins over an opted-in legacy mode, including one set at runtime', () => {
    expect(() => assertExternalCapability('model_call', { WMA_MODE: 'legacy' })).not.toThrow();
    expect(() =>
      assertExternalCapability('model_call', { WMA_MODE: 'legacy', WMA_STOP: '1' }),
    ).toThrow(CapabilityDeniedError);
    let flag = false;
    setStopProbe(() => flag);
    expect(() =>
      assertExternalCapability('workflow_dispatch', { WMA_MODE: 'legacy' }),
    ).not.toThrow();
    flag = true;
    expect(() => assertExternalCapability('workflow_dispatch', { WMA_MODE: 'legacy' })).toThrow(
      CapabilityDeniedError,
    );
    expect(resolveRuntime({ WMA_MODE: 'legacy' }, { stopFlagPresent: true }).stopped).toBe(true);
  });

  it('denials carry a safe message that names no configuration', () => {
    const e = new CapabilityDeniedError('outbound_email');
    expect(e.safeMessage).toBe('Sending email is turned off in Record mode.');
    expect(e.code).toBe('capability_denied');
  });
});
