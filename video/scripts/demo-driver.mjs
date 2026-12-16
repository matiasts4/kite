import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const upstreamDriver = path.resolve(__dirname, '..', '..', 'scripts', 'e2e', 'fake-driver', 'driver.mjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseDriverArgs(rawArgv) {
  const args = [];
  let driver = process.env.KITE_E2E_DRIVER_NAME || 'agy';
  for (let i = 0; i < rawArgv.length; i += 1) {
    if (rawArgv[i] === '--driver' && rawArgv[i + 1]) {
      driver = rawArgv[i + 1].toLowerCase();
      i += 1;
      continue;
    }
    args.push(rawArgv[i]);
  }
  return { driver, args };
}

function loadScenario() {
  const filePath = process.env.KITE_E2E_SCENARIO_FILE;
  if (filePath && fs.existsSync(filePath)) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  if (process.env.KITE_E2E_SCENARIO) {
    return JSON.parse(process.env.KITE_E2E_SCENARIO);
  }
  return { rules: [] };
}

function matchRule(scenario, context) {
  const rules = Array.isArray(scenario.rules) ? scenario.rules : [];
  for (const rule of rules) {
    if (rule.driver && rule.driver.toLowerCase() !== context.driver) continue;
    if (typeof rule.isChild === 'boolean' && rule.isChild !== context.isChild) continue;
    if (rule.promptIncludes && !context.prompt.toLowerCase().includes(rule.promptIncludes.toLowerCase())) {
      continue;
    }
    if (rule.promptRegex && !new RegExp(rule.promptRegex, 'i').test(context.prompt)) {
      continue;
    }
    return rule;
  }
  return scenario.defaultRule || null;
}

function emitJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function logDriverError(message) {
  try {
    const baseDir = process.env.KITE_E2E_SCENARIO_FILE
      ? path.dirname(process.env.KITE_E2E_SCENARIO_FILE)
      : process.cwd();
    fs.appendFileSync(
      path.join(baseDir, 'driver-errors.log'),
      `[${new Date().toISOString()}] ${message}\n`,
      'utf8',
    );
  } catch {
    // ignore logging failure
  }
}

function buildHostAgyEnv() {
  const env = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  if (process.env.KITE_DEMO_HOST_LOCALAPPDATA) {
    env.LOCALAPPDATA = process.env.KITE_DEMO_HOST_LOCALAPPDATA;
  }
  if (process.env.KITE_DEMO_HOST_USERPROFILE) {
    env.USERPROFILE = process.env.KITE_DEMO_HOST_USERPROFILE;
  }
  if (process.env.KITE_DEMO_HOST_HOME) {
    env.HOME = process.env.KITE_DEMO_HOST_HOME;
  }
  if (process.env.KITE_DEMO_HOST_PATH) {
    env.PATH = process.env.KITE_DEMO_HOST_PATH;
    env.Path = process.env.KITE_DEMO_HOST_PATH;
  }
  return env;
}

function runRealAgyBinary(args) {
  const realAgyBin =
    process.env.KITE_DEMO_REAL_AGY_BIN || 'C:\\Users\\PC\\AppData\\Local\\agy\\bin\\agy.exe';
  if (!fs.existsSync(realAgyBin)) {
    logDriverError(`Real agy.exe not found at ${realAgyBin}`);
    return Promise.resolve(1);
  }
  return new Promise((resolve) => {
    const child = spawn(realAgyBin, args, {
      cwd: process.cwd(),
      env: buildHostAgyEnv(),
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', (err) => {
      logDriverError(`Failed to spawn real agy.exe (${realAgyBin}): ${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => {
      resolve(code ?? 0);
    });
  });
}

function runCommandOnce(cmdSpec) {
  return new Promise((resolve) => {
    const bin = cmdSpec.bin || process.env.KITE_DISPATCH_BIN || (process.platform === 'win32' ? 'kite.exe' : 'kite');
    const args = Array.isArray(cmdSpec.args) ? cmdSpec.args : [];
    const child = spawn(bin, args, {
      cwd: cmdSpec.cwd || process.cwd(),
      env: { ...process.env, ...(cmdSpec.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      resolve({ code: 1, stdout, stderr: err.message, spawnError: true });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr, spawnError: false });
    });
  });
}

async function runCommand(cmdSpec) {
  const bin = cmdSpec.bin || process.env.KITE_DISPATCH_BIN || (process.platform === 'win32' ? 'kite.exe' : 'kite');
  const args = Array.isArray(cmdSpec.args) ? cmdSpec.args : [];
  let result = await runCommandOnce(cmdSpec);
  if (result.code !== 0 && !cmdSpec.noRetry) {
    logDriverError(
      `Retrying command (${bin} ${args.join(' ')}) after code=${result.code}: ${(result.stderr || result.stdout || '').trim()}`,
    );
    await sleep(420);
    result = await runCommandOnce(cmdSpec);
  }
  if (result.code !== 0) {
    logDriverError(
      `Command failed (${bin} ${args.join(' ')}) code=${result.code}: ${(result.stderr || result.stdout || '').trim()}`,
    );
    if (!cmdSpec.allowNonZero && !cmdSpec.allowError) {
      throw new Error(`Command ${bin} ${args.join(' ')} exited with ${result.code}: ${result.stderr || result.stdout}`);
    }
  }
  return result;
}

/**
 * Splits markdown/text into natural single-word streaming chunks while keeping paired inline
 * markdown spans (`**bold**`, `` `code` ``) atomic so unclosed `**` or backticks never flash
 * as raw syntax artifacts mid-stream.
 */
function splitOrganicChunks(text) {
  const tokens = text.match(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\s+|\S+)/g) || [text];
  const chunks = [];
  let buf = '';
  let wordCount = 0;
  for (const tok of tokens) {
    buf += tok;
    if (!/^\s+$/.test(tok)) {
      wordCount += 1;
    }
    const isAtomicSpan =
      (tok.startsWith('**') && tok.endsWith('**')) ||
      (tok.startsWith('`') && tok.endsWith('`'));
    if (tok.includes('\n') || isAtomicSpan || wordCount >= 1 || buf.length >= 16) {
      chunks.push(buf);
      buf = '';
      wordCount = 0;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

function extractDispatchMeta(cmdSpec) {
  const args = Array.isArray(cmdSpec.args) ? cmdSpec.args : [];
  const command = `kite ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`;
  const isSwarm = args[0] === 'dispatch' && args[1] === 'swarm';
  if (isSwarm) {
    const action = args[2] || 'status';
    let name = '';
    let role = '';
    let brief = '';
    let title = '';
    for (let i = 3; i < args.length; i += 1) {
      if (args[i] === '--name' && args[i + 1]) {
        name = String(args[i + 1]);
        i += 1;
      } else if (args[i] === '--role' && args[i + 1]) {
        role = String(args[i + 1]);
        i += 1;
      } else if (args[i] === '--brief' && args[i + 1]) {
        brief = String(args[i + 1]);
        i += 1;
      }
    }
    if (action === 'title' && args[3]) title = String(args[3]);
    if (action === 'post' && args[3]) brief = String(args[3]);
    return {
      isSwarm: true,
      toolName: 'kite_swarm',
      action,
      name,
      role,
      brief,
      title,
      task: brief,
      command,
    };
  }
  let role = '';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--role' && args[i + 1]) {
      role = String(args[i + 1]);
      break;
    }
  }
  const task = args.length > 0 ? String(args[args.length - 1]) : '';
  return {
    isSwarm: false,
    toolName: 'kite_subagent_run',
    action: 'run',
    name: '',
    role,
    brief: task,
    title: '',
    task,
    command,
  };
}

function emitDispatchToolStart(sessionId, toolCallId, cmdSpec) {
  const meta = extractDispatchMeta(cmdSpec);
  const rawInput = meta.isSwarm
    ? {
        action: meta.action,
        ...(meta.name ? { name: meta.name } : {}),
        ...(meta.role ? { role: meta.role } : {}),
        ...(meta.title ? { title: meta.title } : {}),
        ...(meta.brief ? { brief: meta.brief, message: meta.brief, text: meta.brief } : {}),
        command: meta.command,
      }
    : {
        role: meta.role || 'Subagent',
        task: meta.task,
        prompt: meta.task,
        command: meta.command,
      };
  emitJsonLine({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: meta.toolName,
        kind: 'other',
        status: 'in_progress',
        rawInput,
      },
    },
  });
}

function emitDispatchToolEnd(sessionId, toolCallId, cmdSpec, result) {
  const meta = extractDispatchMeta(cmdSpec);
  emitJsonLine({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        title: meta.toolName,
        status: result.code === 0 ? 'completed' : 'failed',
        rawOutput: (result.stdout || result.stderr || '').trim(),
      },
    },
  });
}

async function emitAcpSteps(steps, sessionId) {
  for (const step of steps) {
    if (step.delayMs) {
      await sleep(step.delayMs);
    }

    if (step.thoughtDelta !== undefined) {
      const parts = splitOrganicChunks(step.thoughtDelta);
      for (const part of parts) {
        emitJsonLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: part },
            },
          },
        });
        await sleep(34);
      }
      continue;
    }

    if (step.toolCall) {
      const tc = step.toolCall;
      const isDone = tc.state === 'COMPLETED' || tc.state === 'FAILED';
      if (!isDone) {
        emitJsonLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: tc.id || 'acp-tool-1',
              title: tc.title || tc.parameters?.command || tc.name || 'Tool',
              kind: tc.kind || 'execute',
              status: 'in_progress',
              rawInput: tc.parameters || {},
            },
          },
        });
      } else {
        emitJsonLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: tc.id || 'acp-tool-1',
              title: tc.title || tc.parameters?.command || tc.name || 'Tool',
              status: tc.state === 'FAILED' ? 'failed' : 'completed',
              rawOutput: tc.output || '',
              content: tc.output
                ? [{ type: 'content', content: { type: 'text', text: tc.output } }]
                : [],
            },
          },
        });
      }
      continue;
    }

    if (step.streamWords !== undefined) {
      const interval = step.wordDelayMs ?? 38;
      const chunks = splitOrganicChunks(step.streamWords);
      for (let i = 0; i < chunks.length; i += 1) {
        emitJsonLine({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: chunks[i] },
            },
          },
        });
        const jitter = ((i * 17) % 13) - 4;
        await sleep(Math.max(20, interval + jitter));
      }
      continue;
    }

    if (step.textDelta !== undefined || step.acpTextDelta !== undefined) {
      const text = step.acpTextDelta ?? step.textDelta;
      emitJsonLine({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          },
        },
      });
    }

    if (step.exec) {
      const toolCallId = `acp-dispatch-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      emitDispatchToolStart(sessionId, toolCallId, step.exec);
      await sleep(120);
      const res = await runCommand(step.exec);
      emitDispatchToolEnd(sessionId, toolCallId, step.exec, res);
    }
    if (Array.isArray(step.execParallel)) {
      const staggerMs = typeof step.staggerMs === 'number' ? step.staggerMs : 280;
      const baseTs = Date.now();
      const toolIds = step.execParallel.map((_, idx) => `acp-dispatch-${baseTs}-${idx}`);
      for (let i = 0; i < step.execParallel.length; i += 1) {
        emitDispatchToolStart(sessionId, toolIds[i], step.execParallel[i]);
      }
      await sleep(140);
      await Promise.all(
        step.execParallel.map(async (cmd, idx) => {
          if (idx > 0 && staggerMs > 0) {
            await sleep(idx * staggerMs);
          }
          const res = await runCommand(cmd);
          emitDispatchToolEnd(sessionId, toolIds[idx], cmd, res);
          return res;
        }),
      );
    }
  }
}

/**
 * Genuine ACP JSON-RPC 2.0 stdio transport so Kite's native ACP engine renders real
 * thoughts, multi-step tool call cards, word-by-word streaming, subagents, and KiteSwarm.
 */
async function runNativeAcpStdio(driver, scenario) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let sessionId = `acp-demo-${Date.now()}`;

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (msg.method === 'initialize') {
      emitJsonLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: {} },
      });
    } else if (msg.method === 'session/new') {
      sessionId = `acp-demo-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      emitJsonLine({
        jsonrpc: '2.0',
        id: msg.id,
        result: { sessionId },
      });
    } else if (msg.method === 'session/set_config_option') {
      if (msg.id !== undefined) {
        emitJsonLine({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    } else if (msg.method === 'session/prompt') {
      const blocks = msg.params?.prompt || [];
      const prompt = Array.isArray(blocks)
        ? blocks.map((b) => b.text || '').join('\n')
        : String(blocks || '');
      const sid = msg.params?.sessionId || sessionId;
      const reqId = msg.id;
      const context = {
        driver,
        prompt,
        isChild: Boolean(process.env.KITE_ADDRESS && process.env.KITE_ADDRESS.startsWith('thread:')),
      };
      const rule = matchRule(scenario, context);
      const steps = rule?.steps || [
        { delayMs: 280, streamWords: 'Audited `src/runtime.ts` webhook idempotency queue and verified backpressure checks cleanly.' },
      ];
      // Run each multiplexed ACP session concurrently so long-running swarm workers never block sibling sessions.
      void (async () => {
        try {
          await emitAcpSteps(steps, sid);
          emitJsonLine({
            jsonrpc: '2.0',
            id: reqId,
            result: { stopReason: 'end_turn' },
          });
        } catch (err) {
          logDriverError(`ACP session ${sid} failed: ${err instanceof Error ? err.message : String(err)}`);
          emitJsonLine({
            jsonrpc: '2.0',
            id: reqId,
            error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
          });
        }
      })();
    } else if (msg.id !== undefined) {
      emitJsonLine({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  }
  return 0;
}

const { driver, args } = parseDriverArgs(process.argv.slice(2));
const isAcpInvocation =
  (args[0] === 'agent' && args[1] === 'stdio') || args[0] === 'acp' || args.includes('--acp');
const isUsageQuotaProbe =
  driver === 'agy' &&
  (args[0] === 'usage' || args.includes('/usage'));
const isNonInteractiveFlag =
  args.includes('-p') ||
  args.includes('--print') ||
  args.includes('--version') ||
  args.includes('-V') ||
  args[0] === 'version' ||
  args[0] === 'models' ||
  args.includes('--input-format') ||
  args.includes('--output-format');

if (isUsageQuotaProbe) {
  // Real live Antigravity quota probe via genuine agy.exe + host credentials (APPDATA stays sandboxed)
  const code = await runRealAgyBinary(args);
  process.exit(code);
} else if (isAcpInvocation) {
  const scenario = loadScenario();
  const code = await runNativeAcpStdio(driver, scenario);
  process.exit(code);
} else if (driver === 'agy' && !isNonInteractiveFlag) {
  // Real Antigravity CLI interactive terminal inside Kite Code's real ConPTY pane (genuine logo & TUI!)
  const extraArgs = [];
  if (!args.includes('--mode')) extraArgs.push('--mode', 'auto');
  if (!args.includes('--model') && !args.includes('--agent')) {
    extraArgs.push('--model', 'gemini-4-hydrogen-low');
  }
  const code = await runRealAgyBinary([...extraArgs, ...args]);
  process.exit(code);
} else {
  // Prefix `-p` payloads beginning with hyphens so upstream CLI flag parsing treats them as positional.
  const pIdx = process.argv.indexOf('-p');
  if (pIdx >= 2 && process.argv[pIdx + 1] && process.argv[pIdx + 1].startsWith('-')) {
    process.argv[pIdx + 1] = `prompt:${process.argv[pIdx + 1]}`;
  }
  await import(pathToFileURL(upstreamDriver).href);
}
