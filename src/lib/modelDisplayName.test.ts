import { describe, expect, it } from 'vitest';
import { formatModelDisplayName } from './modelDisplayName';

describe('formatModelDisplayName', () => {
  it('formats unversioned and future unseen model slugs without hardcoded model lists', () => {
    expect(formatModelDisplayName('gemini-helium')).toBe('Gemini Helium');
    expect(formatModelDisplayName('gemini-helium-xhigh')).toBe('Gemini Helium');
    expect(formatModelDisplayName('gemini-quantum-9')).toBe('Gemini Quantum 9');
    expect(formatModelDisplayName('acme-nova-ultra-preview')).toBe('Acme Nova Ultra Preview');
  });

  it('formats versioned slugs, date stamps, effort suffixes, and technical acronyms', () => {
    expect(formatModelDisplayName('gemini-4-neon')).toBe('Gemini 4 Neon');
    expect(formatModelDisplayName('gemini-2-5-flash')).toBe('Gemini 2.5 Flash');
    expect(formatModelDisplayName('claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(formatModelDisplayName('claude-haiku-4-5-20251001')).toBe('Claude Haiku 4.5');
    expect(formatModelDisplayName('claude-3-5-sonnet')).toBe('Claude 3.5 Sonnet');
    expect(formatModelDisplayName('grok-4.7')).toBe('Grok 4.7');
    expect(formatModelDisplayName('grok-3-mini')).toBe('Grok 3 Mini');
    expect(formatModelDisplayName('gpt-5-codex')).toBe('GPT 5 Codex');
    expect(formatModelDisplayName('gpt-oss-120b-medium')).toBe('GPT OSS 120B');
    expect(formatModelDisplayName('gpt-4o')).toBe('GPT 4o');
    expect(formatModelDisplayName('o3-mini')).toBe('o3 Mini');
    expect(formatModelDisplayName('deepseek-r1')).toBe('DeepSeek R1');
  });

  it('formats namespaced model IDs and strips Google models/ prefix', () => {
    expect(formatModelDisplayName('models/gemini-helium')).toBe('Gemini Helium');
    expect(formatModelDisplayName('xai/grok-4.7')).toBe('xAI · Grok 4.7');
    expect(formatModelDisplayName('opencode/deepseek-v4.1-flash-free')).toBe(
      'OpenCode · DeepSeek v4.1 Flash Free',
    );
    expect(formatModelDisplayName('opencode/nemotron-3.5-super-vl-free')).toBe(
      'OpenCode · Nemotron 3.5 Super VL Free',
    );
  });

  it('preserves already-formatted display labels idempotently', () => {
    expect(formatModelDisplayName('Gemini Helium')).toBe('Gemini Helium');
    expect(formatModelDisplayName('Orchestrator (Neon)')).toBe('Orchestrator (Neon)');
    expect(formatModelDisplayName('Claude Opus 5.5')).toBe('Claude Opus 5.5');
    expect(formatModelDisplayName('GPT-4o')).toBe('GPT-4o');
    expect(formatModelDisplayName('')).toBe('');
    expect(formatModelDisplayName('   ')).toBe('');
  });

  it('preserves distinct suffix tokens like non-reasoning without stripping real words', () => {
    expect(formatModelDisplayName('xai/grok-4.20-0309-non-reasoning')).toBe(
      'xAI · Grok 4.20 0309 Non Reasoning',
    );
  });
});
