import Link from 'next/link';
import type { StatusModel } from '@/lib/ops-status';

// Presentational only: everything here comes from lib/ops-status.ts, which
// carries setting names and present/missing flags, never setting values.

function yesNo(value: boolean | null) {
  return value === null ? 'unknown' : value ? 'yes' : 'no';
}
function short(value: string | null, length = 12) {
  return value ? value.slice(0, length) : 'unknown';
}
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{children}</td>
    </tr>
  );
}

export function StatusView({ model }: { model: StatusModel }) {
  const { deployment, index, outbox, gaps, retention, settings } = model;
  return (
    <main className="portal-wrap">
      <nav>
        <Link href="/admin">Support dashboard</Link>{' '}
        <Link href="/admin/settings">Support settings</Link>
      </nav>
      <h1>Release status</h1>
      <p>
        Generated {model.generatedAt.replace('T', ' ').slice(0, 19)} UTC. Values
        of settings are never shown here.
      </p>
      {model.missingRequired.length > 0 && (
        <p className="portal-alert" role="alert">
          Missing required settings: {model.missingRequired.join(', ')}
        </p>
      )}

      <section className="portal-panel">
        <h2>Deployment</h2>
        <table>
          <tbody>
            <Row label="Mode">
              {deployment.mode === 'live'
                ? 'Live (PORTAL_LIVE=true)'
                : 'Staged (launch gate closed)'}
            </Row>
            <Row label="Worker version">{deployment.version ?? 'unknown'}</Row>
            <Row label="Build commit">{deployment.commit ?? 'unknown'}</Row>
            <Row label="Deployed manifest">{short(deployment.manifest)}</Row>
          </tbody>
        </table>
      </section>

      <section className="portal-panel">
        <h2>Search index</h2>
        <p>
          <strong>{index.phase}</strong>: {index.meaning}
        </p>
        {index.servingNote && <p>{index.servingNote}</p>}
        {index.cronStale && (
          <p className="portal-alert" role="alert">
            No scheduled tick for {index.lastTickMinutes} minutes. Check the
            Worker&apos;s cron trigger.
          </p>
        )}
        <table>
          <tbody>
            <Row label="Index target manifest">
              {short(index.targetManifest)} (matches deployment:{' '}
              {yesNo(index.targetMatchesDeployment)})
            </Row>
            <Row label="Embedding model">
              {index.model ?? 'unknown'} · {index.inputFormat ?? 'unknown'}{' '}
              (matches configured model: {yesNo(index.configuredModelMatches)})
            </Row>
            <Row label="Last cron tick">
              {index.lastTick
                ? index.lastTick.replace('T', ' ').slice(0, 16) +
                  ' UTC (' +
                  index.lastTickMinutes +
                  ' min ago)'
                : 'never'}
            </Row>
            <Row label="Published revision matches target">
              {yesNo(index.revisionMatches)}
            </Row>
            <Row label="Serving">
              {index.servingModel ?? 'nothing'} · manifest{' '}
              {short(index.servingManifest)}
            </Row>
            <Row label="Chunks (target / cached / searchable)">
              {index.targetChunks ?? '–'} / {index.cachedChunks ?? '–'} /{' '}
              {index.searchableChunks ?? '–'}
            </Row>
            <Row label="Vector cache (rows / marked unused)">
              {index.vectorRows ?? '–'} / {index.vectorUnused ?? '–'}
            </Row>
          </tbody>
        </table>
      </section>

      <section className="portal-panel">
        <h2>Notification outbox</h2>
        {outbox ? (
          <>
            <p>{outbox.note}</p>
            <table>
              <tbody>
                {outbox.byState.length === 0 && (
                  <Row label="Notifications">none</Row>
                )}
                {outbox.byState.map(([state, total]) => (
                  <Row key={state} label={state}>
                    {total}
                  </Row>
                ))}
                <Row label="Pending and due now">{outbox.pendingDue}</Row>
                <Row label="Oldest due pending">
                  {outbox.oldestDueMinutes === null
                    ? 'none'
                    : outbox.oldestDueMinutes + ' min'}
                </Row>
                <Row label="Next scheduled retry">
                  {outbox.nextRetryAt
                    ? outbox.nextRetryAt.replace('T', ' ').slice(0, 16) + ' UTC'
                    : 'none'}
                </Row>
                <Row label="Failed or unknown (needs review)">
                  {outbox.needsReview}
                </Row>
              </tbody>
            </table>
          </>
        ) : (
          <p>Unavailable.</p>
        )}
      </section>

      <section className="portal-panel">
        <h2>Documentation gaps</h2>
        {gaps ? (
          <table>
            <tbody>
              {gaps.byStatus.length === 0 && <Row label="Gaps">none</Row>}
              {gaps.byStatus.map(([status, total]) => (
                <Row key={status} label={status}>
                  {total}
                </Row>
              ))}
              <Row label="Approved, waiting for the agent">
                {gaps.approvedUnclaimed}
              </Row>
              <Row label="Waiting for staff review">{gaps.awaitingReview}</Row>
            </tbody>
          </table>
        ) : (
          <p>Unavailable.</p>
        )}
      </section>

      <section className="portal-panel">
        <h2>Retention sweep</h2>
        {retention ? (
          <p>
            Last ran {retention.ranAt.replace('T', ' ').slice(0, 16)} UTC:{' '}
            {retention.result.map(([key, value]) => key + ' ' + value).join(', ')}
            .
          </p>
        ) : (
          <p>
            {model.snapshotError
              ? 'Unavailable.'
              : 'Has not run yet. It runs once a day at 09:20 UTC.'}
          </p>
        )}
      </section>

      <section className="portal-panel">
        <h2>Configuration</h2>
        <table>
          <thead>
            <tr>
              <th scope="col">Setting</th>
              <th scope="col">Kind</th>
              <th scope="col">Needed</th>
              <th scope="col">State</th>
            </tr>
          </thead>
          <tbody>
            {settings.map((s) => (
              <tr key={s.name}>
                <th scope="row">
                  <code>{s.name}</code>
                </th>
                <td>{s.kind}</td>
                <td>
                  {s.need === 'staged' ? 'while staged' : s.need}
                </td>
                <td>{s.present ? 'set' : 'missing'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
