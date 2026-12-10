import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import { SIMILARITY_CUTOFF } from '../lib/brain-answer.ts';
import {
  cosineSimilarity,
  evaluateRetrieval,
  formatReport,
  loadManifest,
  rankChunks,
  recommendCutoff,
} from './brain-eval.mjs';

const execFileAsync = promisify(execFile);

test('every expected URL in brain-eval.json exists as an anchored chunk in the current manifest', async () => {
  const evalSet = JSON.parse(
    await readFile(new URL('./brain-eval.json', import.meta.url), 'utf8'),
  );
  const manifest = await loadManifest('content/docs');
  const manifestUrls = new Set(manifest.chunks.map((c) => c.url));

  assert.ok(
    evalSet.inScope.length >= 20,
    `expected at least 20 in-scope questions, got ${evalSet.inScope.length}`,
  );
  assert.ok(
    evalSet.outOfScope.length >= 8,
    `expected at least 8 out-of-scope questions, got ${evalSet.outOfScope.length}`,
  );

  for (const item of evalSet.inScope) {
    assert.ok(item.id && typeof item.question === 'string' && item.question.length > 10);
    assert.ok(
      Array.isArray(item.expectedUrls) && item.expectedUrls.length >= 1,
      `missing expectedUrls for ${item.id}`,
    );
    for (const url of item.expectedUrls) {
      assert.ok(
        url.includes('#'),
        `expected URL must include a heading anchor: ${url}`,
      );
      assert.ok(
        manifestUrls.has(url),
        `expected URL missing from current manifest: ${url}`,
      );
    }
  }

  // Page-intro chunks are strictly 1-sentence frontmatter descriptions, so keeping
  // only anchored chunks citable avoids citing summaries without actionable steps.
  const introChunks = manifest.chunks.filter((c) => !c.url.includes('#'));
  assert.ok(introChunks.length > 0);
  for (const intro of introChunks) {
    assert.ok(
      !intro.body.includes('\n'),
      `page-intro chunk ${intro.url} has multi-line body; revisit whether page intros should become citable`,
    );
  }
});

test('offline retrieval evaluation computes recall@1, recall@3, spreads, and cutoff recommendation from mocked vectors', async () => {
  const evalSet = JSON.parse(
    await readFile(new URL('./brain-eval.json', import.meta.url), 'utf8'),
  );
  const manifest = await loadManifest('content/docs');

  // Build orthogonal synthetic basis vectors for chunks. Noise dimensions sit
  // after every chunk dimension so they never collide as the guide set grows.
  const chunkCount = manifest.chunks.length;
  const dims = Math.max(
    768,
    chunkCount + evalSet.inScope.length + evalSet.outOfScope.length,
  );
  const basis = (index) => {
    const v = new Array(dims).fill(0);
    v[index % dims] = 1;
    return v;
  };
  const mix = (primaryIdx, primaryWeight, noiseIdx) => {
    const v = new Array(dims).fill(0);
    const secondaryWeight = Math.sqrt(Math.max(0, 1 - primaryWeight * primaryWeight));
    v[primaryIdx % dims] = primaryWeight;
    v[noiseIdx % dims] = secondaryWeight;
    return v;
  };

  const urlToIndex = new Map(manifest.chunks.map((c, i) => [c.url, i]));
  const chunkVectors = manifest.chunks.map((_c, i) => basis(i));
  const queryVectors = new Map();

  // In-scope queries align closely (cosine ~0.82) with their expected anchored chunk.
  for (const [n, item] of evalSet.inScope.entries()) {
    const targetIdx = urlToIndex.get(item.expectedUrls[0]);
    queryVectors.set(item.id, mix(targetIdx, 0.82, chunkCount + n));
  }
  // Out-of-scope queries stay below SIMILARITY_CUTOFF (cosine ~0.35).
  for (const [n, item] of evalSet.outOfScope.entries()) {
    queryVectors.set(
      item.id,
      mix(0, 0.35, chunkCount + evalSet.inScope.length + n),
    );
  }

  assert.equal(SIMILARITY_CUTOFF, 0.55);
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);

  const summary = evaluateRetrieval({
    chunks: manifest.chunks,
    chunkVectors,
    inScope: evalSet.inScope,
    outOfScope: evalSet.outOfScope,
    queryVectors,
    cutoff: SIMILARITY_CUTOFF,
    anchoredOnly: true,
  });

  assert.equal(summary.recallAt1, 1);
  assert.equal(summary.recallAt3, 1);
  assert.equal(summary.aboveCutoffRecallAt1, 1);
  assert.equal(summary.outOfScopeFalsePositives, 0);
  assert.ok(summary.inScopeSpread.min >= 0.81 && summary.inScopeSpread.max <= 0.83);
  assert.ok(summary.outOfScopeSpread.max <= 0.4);
  assert.equal(summary.recommendation.separated, true);
  assert.equal(summary.recommendation.recommended, SIMILARITY_CUTOFF);

  // Confirm rankChunks excludes unanchored page intros when anchoredOnly=true.
  const introIdx = manifest.chunks.findIndex((c) => !c.url.includes('#'));
  const rankedAnchored = rankChunks(
    basis(introIdx),
    manifest.chunks.map((c, i) => ({ ...c, vector: chunkVectors[i] })),
    { anchoredOnly: true, limit: 3 },
  );
  assert.ok(rankedAnchored.every((r) => r.url.includes('#')));

  // Confirm recommendCutoff suggests a midpoint when current cutoff falls outside a clean gap.
  const shifted = recommendCutoff([0.75, 0.8], [0.3, 0.4], 0.85);
  assert.equal(shifted.separated, true);
  assert.equal(shifted.recommended, 0.58);

  const report = formatReport(summary, 'mocked-unit-test');
  assert.match(report, /recall@1=100\.0%/);
  assert.match(report, /false positives >= cutoff: 0/);
});

test('running brain-eval.mjs without GEMINI_API_KEY exits 0 with a skip message', async () => {
  const env = { ...process.env };
  delete env.GEMINI_API_KEY;
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    ['scripts/brain-eval.mjs'],
    { env },
  );
  assert.equal(stderr, '');
  assert.match(stdout, /Skipping live retrieval evaluation: GEMINI_API_KEY is not set/);
});
