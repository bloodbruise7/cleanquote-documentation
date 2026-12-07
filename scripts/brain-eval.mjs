import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SIMILARITY_CUTOFF } from '../lib/brain-answer.ts';
import { embed } from '../lib/brain-gemini.ts';
import { manifestFor, sections } from './brain-sync.mjs';

async function readDocsRows(root, dir = root) {
  const rows = [];
  for (const item of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) rows.push(...(await readDocsRows(root, full)));
    else if (item.isFile() && item.name.endsWith('.mdx')) {
      rows.push(
        ...sections(await readFile(full, 'utf8'), path.relative(root, full)),
      );
    }
  }
  return rows;
}

export async function loadManifest(docsRoot = 'content/docs') {
  return manifestFor(await readDocsRows(docsRoot));
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
    return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function rankChunks(
  queryVector,
  indexedChunks,
  { anchoredOnly = true, limit = 6 } = {},
) {
  return indexedChunks
    .filter((item) => !anchoredOnly || item.url.includes('#'))
    .map((item) => ({
      title: item.title,
      url: item.url,
      score: cosineSimilarity(queryVector, item.vector),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function scoreSpread(scores) {
  if (!scores.length) return { min: 0, median: 0, max: 0 };
  const sorted = [...scores].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  return {
    min: sorted[0],
    median,
    max: sorted[sorted.length - 1],
  };
}

export function recommendCutoff(
  inScopeTopScores,
  outOfScopeTopScores,
  currentCutoff = SIMILARITY_CUTOFF,
) {
  if (!inScopeTopScores.length || !outOfScopeTopScores.length) {
    return {
      recommended: currentCutoff,
      separated: false,
      reason: 'Insufficient samples to change the cutoff.',
    };
  }
  const minIn = Math.min(...inScopeTopScores);
  const maxOut = Math.max(...outOfScopeTopScores);
  if (minIn > maxOut) {
    const midpoint = Math.round(((minIn + maxOut) / 2 + 1e-12) * 100) / 100;
    const currentInGap = currentCutoff > maxOut && currentCutoff <= minIn;
    return {
      recommended: currentInGap ? currentCutoff : midpoint,
      separated: true,
      reason: currentInGap
        ? `Current cutoff ${currentCutoff.toFixed(2)} sits cleanly between max out-of-scope (${maxOut.toFixed(3)}) and min in-scope (${minIn.toFixed(3)}).`
        : `Clean margin between max out-of-scope (${maxOut.toFixed(3)}) and min in-scope (${minIn.toFixed(3)}); midpoint is ${midpoint.toFixed(2)}.`,
    };
  }
  // Overlapping distributions: scan candidate cutoffs in 0.01 increments for best F1.
  let bestThreshold = currentCutoff;
  let bestF1 = -1;
  for (let step = 30; step <= 90; step++) {
    const t = step / 100;
    const tp = inScopeTopScores.filter((s) => s >= t).length;
    const fp = outOfScopeTopScores.filter((s) => s >= t).length;
    const fn = inScopeTopScores.length - tp;
    const denom = 2 * tp + fp + fn;
    const f1 = denom > 0 ? (2 * tp) / denom : 0;
    if (
      f1 > bestF1 ||
      (f1 === bestF1 &&
        Math.abs(t - currentCutoff) < Math.abs(bestThreshold - currentCutoff))
    ) {
      bestF1 = f1;
      bestThreshold = t;
    }
  }
  return {
    recommended: Number(bestThreshold.toFixed(2)),
    separated: false,
    reason: `Distributions overlap (min in-scope ${minIn.toFixed(3)} <= max out-of-scope ${maxOut.toFixed(3)}); F1-optimal cutoff is ${bestThreshold.toFixed(2)}.`,
  };
}

export function evaluateRetrieval({
  chunks,
  chunkVectors,
  inScope,
  outOfScope,
  queryVectors,
  cutoff = SIMILARITY_CUTOFF,
  anchoredOnly = true,
}) {
  const indexedChunks = chunks.map((chunk, i) => ({
    ...chunk,
    vector: chunkVectors[i],
  }));

  const introChunks = chunks.filter((c) => !c.url.includes('#'));
  const anchoredChunks = chunks.filter((c) => c.url.includes('#'));

  let hitAt1 = 0;
  let hitAt3 = 0;
  let aboveCutoffHitAt1 = 0;
  let aboveCutoffHitAt3 = 0;
  const inScopeTopScores = [];
  const misses = [];

  for (const item of inScope) {
    const vector = queryVectors.get(item.id);
    const ranked = rankChunks(vector, indexedChunks, { anchoredOnly, limit: 6 });
    const top1 = ranked[0];
    const topScore = top1?.score ?? 0;
    inScopeTopScores.push(topScore);

    const expected = new Set(item.expectedUrls);
    const inTop1 = Boolean(top1 && expected.has(top1.url));
    const inTop3 = ranked.slice(0, 3).some((r) => expected.has(r.url));

    if (inTop1) hitAt1++;
    if (inTop3) hitAt3++;
    if (inTop1 && topScore >= cutoff) aboveCutoffHitAt1++;
    if (
      inTop3 &&
      ranked.slice(0, 3).some((r) => expected.has(r.url) && r.score >= cutoff)
    ) {
      aboveCutoffHitAt3++;
    }
    if (!inTop1 || topScore < cutoff) {
      misses.push({
        id: item.id,
        expectedUrls: item.expectedUrls,
        topUrl: top1?.url ?? null,
        topScore: Number(topScore.toFixed(4)),
      });
    }
  }

  const outOfScopeTopScores = [];
  let outOfScopeFalsePositives = 0;
  for (const item of outOfScope) {
    const vector = queryVectors.get(item.id);
    const ranked = rankChunks(vector, indexedChunks, { anchoredOnly, limit: 3 });
    const topScore = ranked[0]?.score ?? 0;
    outOfScopeTopScores.push(topScore);
    if (topScore >= cutoff) outOfScopeFalsePositives++;
  }

  const totalInScope = inScope.length;
  const totalOutOfScope = outOfScope.length;
  return {
    cutoff,
    anchoredOnly,
    totalInScope,
    totalOutOfScope,
    recallAt1: totalInScope ? hitAt1 / totalInScope : 0,
    recallAt3: totalInScope ? hitAt3 / totalInScope : 0,
    aboveCutoffRecallAt1: totalInScope ? aboveCutoffHitAt1 / totalInScope : 0,
    aboveCutoffRecallAt3: totalInScope ? aboveCutoffHitAt3 / totalInScope : 0,
    inScopeSpread: scoreSpread(inScopeTopScores),
    outOfScopeSpread: scoreSpread(outOfScopeTopScores),
    outOfScopeFalsePositives,
    recommendation: recommendCutoff(inScopeTopScores, outOfScopeTopScores, cutoff),
    misses,
    pageIntroSummary: {
      totalIntroChunks: introChunks.length,
      anchoredChunks: anchoredChunks.length,
      introUrls: introChunks.map((c) => c.url),
    },
  };
}

/**
 * Deterministic 768-dim lexical feature-hash embedding for offline harness runs
 * without network calls. Not a substitute for real gemini-embedding-2 calibration.
 */
export function deterministicLocalVector(text, dims = 768) {
  const vec = new Array(dims).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  for (const token of tokens) {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
      hash ^= token.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const bucket = (hash >>> 0) % dims;
    const sign = hash & 1 ? 1 : -1;
    vec[bucket] += sign;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => v / norm);
}

export function formatReport(summary, mode) {
  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  const spread = (s) =>
    `min=${s.min.toFixed(3)} median=${s.median.toFixed(3)} max=${s.max.toFixed(3)}`;
  return [
    `Retrieval eval (${mode}) — cutoff=${summary.cutoff.toFixed(2)}, anchoredOnly=${summary.anchoredOnly}`,
    `Corpus: ${summary.pageIntroSummary.anchoredChunks} anchored chunks, ${summary.pageIntroSummary.totalIntroChunks} page-intro chunks (uncitable summaries)`,
    `In-scope (${summary.totalInScope}): recall@1=${pct(summary.recallAt1)} recall@3=${pct(summary.recallAt3)} | >=cutoff: @1=${pct(summary.aboveCutoffRecallAt1)} @3=${pct(summary.aboveCutoffRecallAt3)}`,
    `In-scope score spread:     ${spread(summary.inScopeSpread)}`,
    `Out-of-scope (${summary.totalOutOfScope}) spread: ${spread(summary.outOfScopeSpread)} (false positives >= cutoff: ${summary.outOfScopeFalsePositives})`,
    `Recommendation: ${summary.recommendation.recommended.toFixed(2)} — ${summary.recommendation.reason}`,
  ].join('\n');
}

async function main() {
  const offline = process.argv.includes('--offline');
  if (!offline && !process.env.GEMINI_API_KEY) {
    console.log(
      'Skipping live retrieval evaluation: GEMINI_API_KEY is not set. Run with a private GEMINI_API_KEY to calibrate against gemini-embedding-2, or pass --offline to run the local deterministic harness.',
    );
    return;
  }

  const evalSet = JSON.parse(
    await readFile(new URL('./brain-eval.json', import.meta.url), 'utf8'),
  );
  const manifest = await loadManifest('content/docs');

  let chunkVectors;
  const queryVectors = new Map();

  if (offline) {
    chunkVectors = manifest.chunks.map((c) =>
      deterministicLocalVector(`${c.title} ${c.body}`),
    );
    for (const item of [...evalSet.inScope, ...evalSet.outOfScope]) {
      queryVectors.set(item.id, deterministicLocalVector(item.question));
    }
  } else {
    const env = {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GEMINI_EMBEDDING_MODEL:
        process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2',
    };
    chunkVectors = [];
    for (const chunk of manifest.chunks) {
      chunkVectors.push(
        await embed(
          { kind: 'document', title: chunk.title, body: chunk.body },
          env,
        ),
      );
    }
    for (const item of [...evalSet.inScope, ...evalSet.outOfScope]) {
      queryVectors.set(
        item.id,
        await embed(
          { kind: 'query', purpose: 'assistant', text: item.question },
          env,
        ),
      );
    }
  }

  const summary = evaluateRetrieval({
    chunks: manifest.chunks,
    chunkVectors,
    inScope: evalSet.inScope,
    outOfScope: evalSet.outOfScope,
    queryVectors,
    cutoff: SIMILARITY_CUTOFF,
    anchoredOnly: true,
  });

  console.log(
    formatReport(
      summary,
      offline
        ? 'offline-deterministic'
        : process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2',
    ),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
