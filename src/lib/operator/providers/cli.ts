// Kite Code — CLI Subscription Planner Provider
// Invokes local AI subscription CLIs (Grok, Claude, Antigravity, OpenCode) through Tauri background process.

import { invokeCommand } from '../../ipc';
import type { PlannerProvider, ProviderMessage, PlannerProviderResult } from './types';

export interface CliProviderOptions {
  engine: string;
  model?: string;
  defaultTimeoutSecs?: number;
}

export class CliPlannerProvider implements PlannerProvider {
  public readonly id: string;
  public readonly model?: string;
  private engine: string;
  private timeoutSecs: number;

  constructor(options: CliProviderOptions) {
    this.engine = options.engine;
    this.id = `cli-${options.engine}`;
    const trimmedModel = options.model?.trim();
    this.model = trimmedModel || undefined;
    // Allow sufficient headroom for headless CLI cold startup while prewarm amortizes Turn 1.
    this.timeoutSecs = options.defaultTimeoutSecs ?? 60;
  }

  public async plan(
    messages: ProviderMessage[],
    options?: { timeoutSecs?: number }
  ): Promise<PlannerProviderResult> {
    const startTime = Date.now();
    const prompt = messages.map((m) => `${m.role.toUpperCase()}:\n${m.content}`).join('\n\n');
    const hasStaticSystemPrefix = messages.length > 1 && messages[0]?.role === 'system';
    const staticPrefix = hasStaticSystemPrefix ? `SYSTEM:\n${messages[0].content}` : undefined;
    const deltaPrompt = hasStaticSystemPrefix
      ? messages
          .slice(1)
          .map((m) => `${m.role.toUpperCase()}:\n${m.content}`)
          .join('\n\n')
      : undefined;

    const res = await invokeCommand<{
      success?: boolean;
      stdout?: string;
      stderr?: string;
      error?: string;
      latencyMs?: number;
      model?: string;
    }>('query_operator_agent', {
      engine: this.engine,
      prompt,
      ...(staticPrefix ? { staticPrefix } : {}),
      ...(deltaPrompt ? { deltaPrompt } : {}),
      model: this.model,
      timeoutSecs: options?.timeoutSecs ?? this.timeoutSecs,
    });

    const latencyMs = res?.latencyMs ?? (Date.now() - startTime);

    if (!res || res.success === false) {
      const errorMessage =
        res?.error || `CLI ${this.engine} falló sin devolver salida válida.`;
      const err = new Error(errorMessage) as Error & { errorCategory?: string };
      if (/tiempo de espera agotado|timed out|timeout/i.test(errorMessage)) {
        err.errorCategory = 'timeout';
      }
      throw err;
    }

    return {
      rawText: res.stdout || '',
      latencyMs,
      model: res.model || this.model || this.engine,
    };
  }
}
