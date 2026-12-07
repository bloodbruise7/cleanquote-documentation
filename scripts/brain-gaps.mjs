import {
  claim,
  prOpened,
  release,
  summary,
  verifyEvidenceRefs,
} from './gap-client.mjs';

const [action, ...rest] = process.argv.slice(2);

async function main() {
  switch (action) {
    case 'claim': {
      console.log(JSON.stringify(await claim()));
      return;
    }
    case 'summary': {
      console.log(JSON.stringify(await summary()));
      return;
    }
    case 'release': {
      const [id, token] = rest;
      console.log(JSON.stringify(await release({ id, token })));
      return;
    }
    case 'pr_opened': {
      const [id, token, url] = rest;
      console.log(JSON.stringify(await prOpened({ id, token, url })));
      return;
    }
    case 'verify-refs': {
      const result = verifyEvidenceRefs(rest);
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
      return;
    }
    default: {
      throw new Error(
        'Use claim | summary | pr_opened <id> <token> <PR URL> | release <id> <token> | verify-refs <sha:path...>.',
      );
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Gap operation failed.');
  process.exit(1);
});
