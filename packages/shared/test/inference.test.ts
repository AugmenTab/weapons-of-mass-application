import { describe, expect, it } from 'vitest';
import { inferenceConfigProblem, InferenceDeniedError } from '../src';

describe('inference configuration', () => {
  it.each([
    ['nothing set', {}],
    ['codex named', { LLM_BACKEND: 'codex', JUDGE_LLM_BACKEND: 'codex', LLM_CLI_CONCURRENCY: '1' }],
    ['blank selectors', { LLM_BACKEND: '', JUDGE_LLM_BACKEND: ' ', LLM_CLI_CONCURRENCY: '' }],
    ['a stale Anthropic key', { ANTHROPIC_API_KEY: 'sk-ant-not-real' }],
  ])('%s resolves to Codex', (_n, env) => {
    expect(inferenceConfigProblem(env)).toBeNull();
  });

  it.each([
    [{ LLM_BACKEND: 'anthropic' }, 'provider_not_permitted'],
    [{ LLM_BACKEND: 'api' }, 'provider_not_permitted'],
    [{ LLM_BACKEND: 'ollama' }, 'provider_not_permitted'],
    [{ LLM_BACKEND: 'codex', JUDGE_LLM_BACKEND: 'claude-code' }, 'provider_not_permitted'],
    [{ LLM_BACKEND: 'Codex' }, 'selector_invalid'],
    [{ LLM_BACKEND: 'codex,anthropic' }, 'selector_invalid'],
    [{ LLM_CLI_CONCURRENCY: '2' }, 'concurrency_not_one'],
    [{ LLM_CLI_CONCURRENCY: '1e0' }, 'concurrency_not_one'],
    [{ OPENAI_BASE_URL: 'https://proxy.example' }, 'endpoint_override'],
    [{ ANTHROPIC_BASE_URL: 'https://proxy.example' }, 'endpoint_override'],
  ])('%j is refused as %s', (env, reason) => {
    expect(inferenceConfigProblem(env)).toBe(reason);
  });

  it('a denial carries codes and counts only', () => {
    const e = new InferenceDeniedError('timeout', { attempts: 2 });
    expect(e.message).toBe('inference stopped: timeout');
    expect(e.report).toEqual({
      reason: 'timeout',
      calls: 0,
      attempts: 2,
      elapsed_ms: 0,
      next_retry_at: null,
    });
  });
});
