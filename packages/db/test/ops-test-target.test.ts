import { describe, expect, it } from 'vitest';
import {
  assessResetTarget,
  containerFactsFromInspect,
  type ContainerFacts,
} from '../src/ops/test-target';

const testContainer = (over: Partial<ContainerFacts> = {}): ContainerFacts => ({
  name: 'woma-test-postgres-1',
  running: true,
  labels: { 'woma.disposable': '1', 'woma.role': 'test' },
  bindings: [{ hostIp: '127.0.0.1', hostPort: '55432' }],
  ...over,
});
const URL_OK = 'postgres://wma:wma@127.0.0.1:55432/wma_test';

describe('destructive test-database guard (00-E)', () => {
  it('accepts the disposable test container on its own loopback port', () => {
    expect(assessResetTarget({ db: 'wma_test', url: URL_OK, container: testContainer() })).toEqual({
      ok: true,
    });
    expect(
      assessResetTarget({
        db: 'wma_test_ci1',
        url: 'postgres://wma:wma@localhost:55432/wma_test_ci1',
        container: testContainer(),
      }).ok,
    ).toBe(true);
  });

  it.each(['wma', 'postgres', 'woma', 'wma_test;drop', 'wma_testing', 'WMA_TEST', ''])(
    'refuses the unapproved database name %j',
    (db) => {
      const v = assessResetTarget({ db, url: URL_OK, container: testContainer() });
      expect(v.ok).toBe(false);
    },
  );

  it('refuses a container without the disposable test marker (the legacy dev container)', () => {
    const v = assessResetTarget({
      db: 'wma_test',
      url: URL_OK,
      container: testContainer({ name: 'wma-postgres', labels: {} }),
    });
    expect(v).toEqual({ ok: false, reasons: [expect.stringMatching(/disposable test marker/)] });
  });

  it('refuses a test target that points at personal storage', () => {
    const personal = { pgPort: 54320, ownerUser: 'woma_owner', database: 'woma' };
    // The URL claims the test name but resolves to the personal instance's port.
    const atPersonalPort = assessResetTarget({
      db: 'wma_test',
      url: 'postgres://wma:wma@127.0.0.1:54320/wma_test',
      container: testContainer(),
      personal,
    });
    expect(atPersonalPort.ok).toBe(false);
    if (!atPersonalPort.ok) {
      expect(atPersonalPort.reasons.join('\n')).toMatch(/personal instance port/);
      expect(atPersonalPort.reasons.join('\n')).toMatch(/does not resolve to the test container/);
    }
    const ownerRole = assessResetTarget({
      db: 'wma_test',
      url: 'postgres://woma_owner:x@127.0.0.1:55432/wma_test',
      container: testContainer(),
      personal,
    });
    expect(ownerRole.ok).toBe(false);
    const markedPersonal = assessResetTarget({
      db: 'wma_test',
      url: URL_OK,
      container: testContainer({
        labels: { 'woma.disposable': '1', 'woma.role': 'test', 'woma.personal': '1' },
      }),
    });
    expect(markedPersonal.ok).toBe(false);
  });

  it('refuses a container/port mismatch', () => {
    const v = assessResetTarget({
      db: 'wma_test',
      url: 'postgres://wma:wma@127.0.0.1:5432/wma_test',
      container: testContainer(),
    });
    expect(v).toEqual({
      ok: false,
      reasons: ['the test database URL does not resolve to the test container'],
    });
  });

  it('refuses non-loopback URLs, all-interface bindings, missing or stopped containers', () => {
    expect(
      assessResetTarget({
        db: 'wma_test',
        url: 'postgres://wma:wma@db.example.test:55432/wma_test',
        container: testContainer(),
      }).ok,
    ).toBe(false);
    expect(
      assessResetTarget({
        db: 'wma_test',
        url: URL_OK,
        container: testContainer({ bindings: [{ hostIp: '0.0.0.0', hostPort: '55432' }] }),
      }).ok,
    ).toBe(false);
    expect(assessResetTarget({ db: 'wma_test', url: URL_OK, container: null }).ok).toBe(false);
    expect(
      assessResetTarget({
        db: 'wma_test',
        url: URL_OK,
        container: testContainer({ running: false }),
      }).ok,
    ).toBe(false);
    expect(
      assessResetTarget({
        db: 'wma_test',
        url: 'postgres://wma:wma@127.0.0.1:55432/other_db',
        container: testContainer(),
      }).ok,
    ).toBe(false);
  });

  it('reads labels and loopback bindings from docker inspect output', () => {
    const facts = containerFactsFromInspect({
      Name: '/woma-test-postgres-1',
      State: { Running: true },
      Config: { Labels: { 'woma.disposable': '1', 'woma.role': 'test' } },
      NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '', HostPort: '55432' }] } },
    });
    // An empty HostIp is Docker's all-interfaces binding and must not read as loopback.
    expect(facts?.bindings).toEqual([{ hostIp: '0.0.0.0', hostPort: '55432' }]);
    expect(facts?.name).toBe('woma-test-postgres-1');
  });
});
