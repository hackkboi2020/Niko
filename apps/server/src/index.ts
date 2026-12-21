import { loadConfig, VERSION, type ProviderKind } from './config.ts';
import { createNiko, lanAddresses } from './server.ts';

const HELP = `NIKO — Nero Integrated Knowledge Observer (server)

Usage: niko-server [options]

Options:
  --port <n>             HTTP port (default 8787, env NIKO_PORT)
  --host <addr>          Bind address (default 0.0.0.0, env NIKO_HOST)
  --provider <kind>      auto | ollama | llamacpp | openai | mock (default auto)
  --model <name>         Model name (default ${'qwen3.5:4b'}, env NIKO_MODEL)
  --ollama-url <url>     Ollama base URL (default http://127.0.0.1:11434)
  --llm-url <url>        OpenAI-compatible base URL for llama.cpp/LM Studio (default http://127.0.0.1:8080)
  --context <tokens>     Context window budget (default 8192, env NIKO_CONTEXT_TOKENS)
  --token <secret>       Require x-niko-token / Bearer auth (env NIKO_TOKEN)
  --db <path>            SQLite database path (default ./data/niko.db)
  --discover-port <n>    UDP discovery port (default 8788)
  --no-discovery         Disable UDP discovery responder
  --mock                 Run with the built-in demo provider (no LLM needed)
  --version              Print version
  --help                 Show this help

Environment: NIKO_PROVIDER, NIKO_MODEL, OLLAMA_URL, NIKO_LLM_URL, NIKO_LLM_API_KEY,
NIKO_CONTEXT_TOKENS, NIKO_MAX_OUTPUT_TOKENS, NIKO_TOKEN, NIKO_DB, NIKO_TOOLS,
NIKO_STT_URL, NIKO_STT_MODE, TAVILY_API_KEY, BRAVE_API_KEY, NIKO_MAX_SESSIONS.
`;

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (['mock', 'no-discovery', 'help', 'version'].includes(key)) {
      out[key] = true;
      continue;
    }
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = val;
      i++;
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (args.version) {
    console.log(`NIKO server v${VERSION}`);
    return;
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (typeof args.port === 'string') env.NIKO_PORT = args.port;
  if (typeof args.host === 'string') env.NIKO_HOST = args.host;
  if (typeof args.provider === 'string') env.NIKO_PROVIDER = args.provider;
  if (typeof args.model === 'string') env.NIKO_MODEL = args.model;
  if (typeof args['ollama-url'] === 'string') env.OLLAMA_URL = args['ollama-url'];
  if (typeof args['llm-url'] === 'string') env.NIKO_LLM_URL = args['llm-url'];
  if (typeof args.context === 'string') env.NIKO_CONTEXT_TOKENS = args.context;
  if (typeof args.token === 'string') env.NIKO_TOKEN = args.token;
  if (typeof args.db === 'string') env.NIKO_DB = args.db;
  if (typeof args['discover-port'] === 'string') env.NIKO_DISCOVERY_PORT = args['discover-port'];
  if (args['no-discovery']) env.NIKO_DISCOVERY = 'false';
  if (args.mock) {
    env.NIKO_PROVIDER = 'mock';
    if (args.model === undefined) env.NIKO_MODEL = 'mock';
  }
  const cfg = loadConfig(env);
  if (cfg.provider === 'mock' && !args.model && !process.env.NIKO_MODEL) cfg.model = 'mock';

  const runtime = createNiko(cfg);
  const { port, discoveryPort, close } = await runtime.listen();

  const lines = [
    '',
    '  ███ NIKO — Nero Integrated Knowledge Observer',
    `  server    v${cfg.version}`,
    `  provider  ${cfg.provider}${cfg.provider === 'mock' ? ' (demo mode)' : ''}   model: ${cfg.model}`,
    `  context   ${cfg.contextTokens} tokens   sessions: ${cfg.maxConcurrentSessions}   queue: ${cfg.maxQueue}`,
    `  memory    ${cfg.dbPath}`,
    `  local     http://127.0.0.1:${port}`,
  ];
  for (const ip of lanAddresses()) lines.push(`  network   http://${ip}:${port}   (use this URL on phones / other PCs)`);
  if (discoveryPort) lines.push(`  discovery udp://0.0.0.0:${discoveryPort} (apps can auto-find NIKO)`);
  if (cfg.token) lines.push('  auth      token required (x-niko-token)');
  if (cfg.provider !== 'mock') {
    const probe = await runtime.provider.probe();
    lines.push(`  llm       ${probe.reachable ? (probe.modelPresent === false ? 'reachable, model missing' : 'ready') : 'not reachable yet'} — ${probe.detail ?? ''}`);
  }
  if (!cfg.sttUrl) lines.push('  voice     STT not configured (optional: set NIKO_STT_URL; Android uses built-in speech recognition)');
  lines.push('');
  console.log(lines.join('\n'));

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    console.log('\n[niko] shutting down…');
    close()
      .then(() => process.exit(0))
      .catch(() => process.exit(0));
    setTimeout(() => process.exit(0), 2500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`[niko] fatal: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});
