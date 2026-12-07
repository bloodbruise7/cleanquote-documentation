import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const MIB = 1024 * 1024;
// Cloudflare Workers Free plan compressed limit is 3 MiB (2.9 MiB budget);
// Paid plan compressed limit is 10 MiB (9.5 MiB budget). Override with WORKER_GZIP_BUDGET_MIB.
export const DEFAULT_BUDGET_MIB = 2.9;

export function measureGzippedBundle(filePath, budgetMiB = DEFAULT_BUDGET_MIB) {
  const raw = readFileSync(filePath);
  const gzipped = gzipSync(raw, { level: 9 });
  const budgetBytes = Math.floor(budgetMiB * MIB);
  return {
    filePath,
    rawBytes: raw.length,
    gzipBytes: gzipped.length,
    budgetMiB,
    budgetBytes,
    withinBudget: gzipped.length <= budgetBytes,
  };
}

function main() {
  const args = process.argv.slice(2);
  let filePath = '.worker-check/worker.js';
  let budgetMiB = Number(
    process.env.WORKER_GZIP_BUDGET_MIB ?? DEFAULT_BUDGET_MIB,
  );

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max-mib' && args[i + 1]) {
      budgetMiB = Number(args[++i]);
    } else if (!args[i].startsWith('--')) {
      filePath = args[i];
    }
  }

  if (!Number.isFinite(budgetMiB) || budgetMiB <= 0) {
    throw new Error(`Invalid bundle budget: ${budgetMiB}`);
  }

  const result = measureGzippedBundle(filePath, budgetMiB);
  const rawMiB = (result.rawBytes / MIB).toFixed(2);
  const gzipMiB = (result.gzipBytes / MIB).toFixed(2);
  console.log(
    `Worker bundle ${result.filePath}: raw ${rawMiB} MiB, gzip ${gzipMiB} MiB (budget ${result.budgetMiB} MiB).`,
  );
  if (!result.withinBudget) {
    console.error(
      `Bundle exceeds gzip budget: ${gzipMiB} MiB > ${result.budgetMiB} MiB.`,
    );
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
