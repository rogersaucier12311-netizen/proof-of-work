/**
 * ts-cli-demo smoke tests — end-to-end via the built CLI.
 *
 * Runs the real `dist/cli.js` in a child process and asserts on exit codes
 * and output. Localhost only; no external network. The stub provider is
 * deterministic and makes no network calls.
 *
 * Run with: `npm test` (builds first, then `node --test dist/tests/`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Tests run from the repo root (`node --test dist/tests/`), so resolve the
// built CLI and the bundled spec from the working directory.
// The entry point is whatever package.json declares in `bin`
// (currently ./dist/src/cli.js); ./dist/cli.js is the older contracted
// layout and is accepted as a fallback.
const REPO_ROOT = process.cwd();

function resolveCli(): string {
  try {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      bin?: Record<string, string>;
    };
    const bin = pkg.bin?.['ts-cli-demo'];
    if (bin) {
      const fromPkg = path.join(REPO_ROOT, bin.replace(/^\.\//, ''));
      if (existsSync(fromPkg)) return fromPkg;
    }
  } catch {
    // Fall through to the candidate paths below.
  }
  for (const candidate of ['dist/src/cli.js', 'dist/cli.js']) {
    const p = path.join(REPO_ROOT, candidate);
    if (existsSync(p)) return p;
  }
  // Last resort: the current bin path, so a missing build fails loudly
  // with a clear spawn error instead of a misleading assertion.
  return path.join(REPO_ROOT, 'dist', 'src', 'cli.js');
}

const CLI = resolveCli();
const SPEC = path.join(REPO_ROOT, 'examples', 'openapi-server', 'openapi.yaml');
const OLLAMA_TAGS = `${(process.env.OLLAMA_HOST ?? 'http://localhost:11434').replace(/\/$/, '')}/api/tags`;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], timeoutMs = 30000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: REPO_ROOT });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`ts-cli-demo ${args.join(' ')} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (d: unknown) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d: unknown) => {
      stderr += String(d);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** True when an Ollama server answers on OLLAMA_HOST (default localhost:11434). */
async function ollamaIsUp(): Promise<boolean> {
  try {
    const res = await fetch(OLLAMA_TAGS, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

test('--version exits 0 and reports 0.1.0', async () => {
  const { code, stdout } = await runCli(['--version']);
  assert.equal(code, 0);
  assert.match(stdout, /0\.1\.0/);
});

test('--help exits 0 and names the CLI', async () => {
  const { code, stdout } = await runCli(['--help']);
  assert.equal(code, 0);
  assert.match(stdout, /ts-cli-demo/);
});

test('models --provider stub lists models', async () => {
  const { code, stdout, stderr } = await runCli(['models', '--provider', 'stub']);
  assert.equal(code, 0, `expected exit 0, got ${code}; stderr: ${stderr}`);
  assert.ok(stdout.trim().length > 0, 'expected the stub provider to list at least one model');
});

test('run --prompt with the stub provider completes with a success outcome', async () => {
  const { code, stdout, stderr } = await runCli([
    'run',
    '--prompt',
    'smoke test',
    '--provider',
    'stub',
  ]);
  assert.equal(code, 0, `expected exit 0, got ${code}; stderr: ${stderr}`);
  assert.ok(stdout.trim().length > 0, 'expected the stub run to produce output');
});

test('openapi list against the bundled spec lists the pets tools', async (t) => {
  if (!existsSync(SPEC)) {
    t.skip(`bundled spec not present at ${SPEC}`);
    return;
  }
  const { code, stdout, stderr } = await runCli(['openapi', 'list', '--spec', SPEC]);
  assert.equal(code, 0, `expected exit 0, got ${code}; stderr: ${stderr}`);
  assert.match(stdout, /pet/i, 'expected the pets operations to be listed');
});

test('ollama models with Ollama absent reports "not running" instead of crashing', async (t) => {
  if (await ollamaIsUp()) {
    t.skip('Ollama is running on this machine, so the not-running path cannot be exercised');
    return;
  }
  const { code, stdout, stderr } = await runCli(['models', '--provider', 'ollama']);
  const combined = `${stdout}\n${stderr}`;
  assert.match(combined, /not running/i, 'expected a friendly "not running" message');
  assert.doesNotMatch(
    combined,
    /ECONNREFUSED/,
    'the raw connection error must not leak to the user',
  );
  assert.ok(
    code === 0 || code === 1,
    `expected a clean exit (0, or 1 for the not-running error), got ${code}`,
  );
});
