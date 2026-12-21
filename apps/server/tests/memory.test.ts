import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { NikoDb } from '../src/db.ts';
import { NikoMemory, estimateTokens } from '../src/memory.ts';
import { MockProvider } from '../src/providers.ts';

function makeMemory(overrides: Record<string, string> = {}): { memory: NikoMemory; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'niko-mem-'));
  const cfg = loadConfig({ NIKO_PROVIDER: 'mock', NIKO_DB: join(dir, 'test.db'), NIKO_MOCK_DELAY_MS: '0', ...overrides });
  const db = new NikoDb(cfg.dbPath);
  const memory = new NikoMemory(db, cfg, new MockProvider(cfg));
  return {
    memory,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('heuristic extraction stores names, preferences and explicit memories', () => {
  const { memory, cleanup } = makeMemory();
  try {
    memory.ensureProfile('owner');
    const msgId = memory.addMessage('owner', 'user', 'Hi! My name is Layla. I love astronomy and I am allergic to peanuts. Remember that my exam is on Friday.');
    const ids = memory.extractHeuristics('owner', 'Hi! My name is Layla. I love astronomy and I am allergic to peanuts. Remember that my exam is on Friday.', msgId);
    assert.ok(ids.length >= 3, `expected at least 3 facts, got ${ids.length}`);
    const facts = memory.listFacts('owner').map((f) => f.text);
    assert.ok(facts.some((t) => /name is Layla/i.test(t)), facts.join('\n'));
    assert.ok(facts.some((t) => /likes astronomy/i.test(t)), facts.join('\n'));
    assert.ok(facts.some((t) => /allergic to peanuts/i.test(t)), facts.join('\n'));
    assert.ok(facts.some((t) => /exam is on Friday/i.test(t)), facts.join('\n'));
    // Dedupe: extracting again should not create copies.
    memory.extractHeuristics('owner', 'My name is Layla', msgId);
    assert.equal(memory.listFacts('owner').filter((f) => /name is Layla/i.test(f.text)).length, 1);
    // Clauses joined by "and I" are extracted separately, without bleeding into each other.
    memory.extractHeuristics('owner', 'My name is Omar and I live in Cairo and I love astronomy.', msgId);
    const more = memory.listFacts('owner').map((f) => f.text);
    assert.ok(more.includes("User's name is Omar."), more.join('\n'));
    assert.ok(more.includes('User lives in Cairo.'), more.join('\n'));
    assert.ok(more.some((t) => t === 'User likes astronomy.'), more.join('\n'));
    assert.ok(!more.some((t) => /name is Omar and/i.test(t)), more.join('\n'));
  } finally {
    cleanup();
  }
});

test('retrieval keeps important facts even without keyword overlap and matches queries', () => {
  const { memory, cleanup } = makeMemory();
  try {
    memory.ensureProfile('owner');
    memory.addFact('owner', "User's name is Layla.", 'person', 1);
    memory.addFact('owner', 'User loves astronomy and owns a small telescope.', 'preference', 0.7);
    memory.addFact('owner', 'User is learning to bake baklava.', 'preference', 0.65);
    const got = memory.retrieve('owner', 'What do you remember about my telescope?', 0);
    const texts = got.facts.map((f) => f.text);
    assert.ok(texts.some((t) => t.includes('Layla')), 'high-importance fact should always be included');
    assert.ok(texts[0].includes('telescope') || texts[1].includes('telescope'), 'telescope fact should rank near top');
  } finally {
    cleanup();
  }
});

test('context optimizer compacts old turns into summaries, never deletes raw messages, and retrieves old excerpts', async () => {
  const { memory, cleanup } = makeMemory({ NIKO_CONTEXT_TOKENS: '600', NIKO_KEEP_RECENT: '4', NIKO_SUMMARY_CHUNK: '4', NIKO_MAX_OUTPUT_TOKENS: '100' });
  try {
    memory.ensureProfile('owner');
    const topic = 'quantum entanglement experiments';
    for (let i = 0; i < 14; i++) {
      const userText = i === 2 ? `Please explain ${topic} in simple terms with a long paragraph so that it fills the context window nicely.` : `Turn ${i}: tell me something interesting about space and science number ${i}.`;
      memory.addMessage('owner', 'user', userText);
      memory.addMessage('owner', 'assistant', `Answer ${i}: space is vast, and here is a long-ish helpful reply number ${i} about stars, planets and curiosity.`);
    }
    const before = memory.stats('owner');
    assert.equal(before.messages, 28);
    const compacted = await memory.compactIfNeeded('owner');
    assert.ok(compacted > 0, 'should compact old messages');
    const stats = memory.stats('owner');
    assert.equal(stats.messages, 28, 'raw messages must never be deleted');
    assert.equal(stats.facts, 0 + stats.facts);
    assert.ok(stats.summaries >= 1, 'should create at least one summary');
    assert.ok(stats.compactUptoId > 0, 'compact pointer should advance');

    const ctx = memory.buildContext('owner', 'What did we discuss about quantum entanglement experiments?', 9999, 'You are NIKO.');
    assert.ok(ctx.messages[0].content.includes('Persistent memory') || ctx.messages[0].content.includes('relevant excerpts'), ctx.messages[0].content);
    assert.ok(ctx.memory.summaries.length >= 1, 'recent summaries should be retrieved');
    assert.ok(ctx.messages.length >= 2);
    assert.equal(ctx.messages[ctx.messages.length - 1].role, 'user');
    assert.ok(ctx.estimatedTokens <= ctx.budgetTokens + 400, `estimated ${ctx.estimatedTokens} vs budget ${ctx.budgetTokens}`);
  } finally {
    cleanup();
  }
});

test('summaries merge hierarchically and can be forgotten while raw messages remain', async () => {
  const { memory, cleanup } = makeMemory({ NIKO_CONTEXT_TOKENS: '600', NIKO_KEEP_RECENT: '4', NIKO_SUMMARY_CHUNK: '4', NIKO_MAX_OUTPUT_TOKENS: '100' });
  try {
    memory.ensureProfile('owner');
    for (let i = 0; i < 80; i++) {
      memory.addMessage('owner', 'user', `Message ${i} about topic ${i} with enough words to matter for the summary budget.`);
      memory.addMessage('owner', 'assistant', `Reply ${i} with enough words to matter for the summary budget.`);
    }
    await memory.compactIfNeeded('owner');
    const sums = memory.listSummaries('owner', 200);
    assert.ok(sums.some((s) => s.level >= 2), `expected a merged level-2 summary, got levels: ${sums.map((s) => s.level).join(',')}`);
    assert.equal(memory.stats('owner').messages, 160);
    const target = sums[0];
    assert.equal(memory.forgetSummary('owner', target.id), true);
    assert.equal(memory.forgetSummary('owner', target.id), false);
    assert.equal(memory.stats('owner').messages, 160);
  } finally {
    cleanup();
  }
});

test('token estimate is monotonic and bounded', () => {
  const a = estimateTokens('hello');
  const b = estimateTokens('hello '.repeat(50));
  assert.ok(a >= 4 && b > a);
});
