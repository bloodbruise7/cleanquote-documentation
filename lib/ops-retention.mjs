// Daily retention sweep, run from the existing five-minute cron. Only the
// tick that falls in RETENTION_SLOT (UTC) calls the database, so 287 of 288
// ticks cost nothing here. The work itself is bounded per call inside
// public.docs_retention_sweep() (supabase/migrations/20261208070000_ops.sql).
const origin = 'https://dipqlymqsddvswjvmypk.supabase.co';

/** Minute of the UTC day the sweep runs: 09:20 (early morning in the US). */
export const RETENTION_SLOT_MINUTE = 9 * 60 + 20;
const slotWidthMinutes = 5;

export function isRetentionSlot(scheduledTime) {
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime <= 0) return false;
  const minuteOfDay = Math.floor(scheduledTime / 60_000) % 1440;
  return (
    minuteOfDay >= RETENTION_SLOT_MINUTE &&
    minuteOfDay < RETENTION_SLOT_MINUTE + slotWidthMinutes
  );
}

const countFields = [
  'sessions',
  'vectors_marked',
  'vectors_restored',
  'vectors_deleted',
  'notifications',
  'assistant_quota',
];

async function sweep(env) {
  const key = env.DOCS_SUPABASE_SERVICE_ROLE_KEY;
  const result = await fetch(origin + '/rest/v1/rpc/docs_retention_sweep', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  if (!result.ok) {
    const err = new Error('Retention sweep returned ' + result.status + '.');
    err.httpStatus = result.status;
    throw err;
  }
  return result.json();
}

/**
 * Logs one structured line: counts only, never row contents or settings.
 * Never throws, so a failed sweep cannot fail the scheduled event.
 */
export async function runScheduledRetention(
  env,
  deps = {},
  log = (entry) => console.log(JSON.stringify(entry)),
) {
  const { rpc = sweep } = deps;
  const missing = [];
  if (env?.DOCS_SUPABASE_URL?.replace(/\/$/, '') !== origin)
    missing.push('DOCS_SUPABASE_URL');
  if (!env?.DOCS_SUPABASE_SERVICE_ROLE_KEY)
    missing.push('DOCS_SUPABASE_SERVICE_ROLE_KEY');
  if (missing.length) {
    const entry = { event: 'docs-retention', status: 'unconfigured', missing };
    log(entry);
    return entry;
  }
  try {
    const counts = await rpc(env);
    const entry = { event: 'docs-retention', status: 'ok' };
    for (const field of countFields)
      entry[field] = Number.isSafeInteger(counts?.[field]) ? counts[field] : null;
    log(entry);
    return entry;
  } catch (err) {
    const entry = { event: 'docs-retention', status: 'error' };
    if (typeof err?.httpStatus === 'number') entry.httpStatus = err.httpStatus;
    if (typeof err?.name === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(err.name))
      entry.errorName = err.name;
    log(entry);
    return entry;
  }
}
