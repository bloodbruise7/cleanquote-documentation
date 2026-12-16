import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_BYTES,
  MAX_WIDTH_PX,
  checkScreenshots,
  expectedSrcPrefixForGuide,
  extractMdxImages,
  isDescriptiveAlt,
  isValidIsoDate,
  parseWebp,
} from './screenshot-check.mjs';

const VALID_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

function makeChunk(fourcc, payload) {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 4, 'ascii');
  header.writeUInt32LE(payload.length, 4);
  const pad = payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([header, payload, pad]);
}

function makeRiff(chunks) {
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([header, body]);
}

function makeVp8(width, height, extraChunks = [], { padPayload = 0, keyframe = true, startCode = [0x9d, 0x01, 0x2a] } = {}) {
  const payload = Buffer.alloc(10 + padPayload);
  payload[0] = keyframe ? 0x10 : 0x11; // bit 0 = 0 for keyframe
  payload[3] = startCode[0];
  payload[4] = startCode[1];
  payload[5] = startCode[2];
  payload.writeUInt16LE(width & 0x3fff, 6);
  payload.writeUInt16LE(height & 0x3fff, 8);
  return makeRiff([makeChunk('VP8 ', payload), ...extraChunks]);
}

function makeVp8l(width, height, extraChunks = [], { signature = 0x2f } = {}) {
  const payload = Buffer.alloc(5);
  payload[0] = signature;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  payload.writeUInt32LE(bits >>> 0, 1);
  return makeRiff([makeChunk('VP8L', payload), ...extraChunks]);
}

function makeVp8x(width, height, { flags = 0, extraChunks = [] } = {}) {
  const payload = Buffer.alloc(10);
  payload[0] = flags;
  const w = width - 1;
  const h = height - 1;
  payload[4] = w & 0xff;
  payload[5] = (w >>> 8) & 0xff;
  payload[6] = (w >>> 16) & 0xff;
  payload[7] = h & 0xff;
  payload[8] = (h >>> 8) & 0xff;
  payload[9] = (h >>> 16) & 0xff;
  return makeRiff([makeChunk('VP8X', payload), ...extraChunks]);
}

function withTempRepo(setup, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cq-shots-'));
  try {
    mkdirSync(path.join(dir, 'content', 'docs'), { recursive: true });
    setup(dir);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeRel(root, rel, content) {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function makeEntry(overrides = {}) {
  return {
    src: '/docs-images/getting-started/home/save-btn.webp',
    guide: 'content/docs/getting-started/home.mdx',
    kind: 'crop',
    width: 400,
    height: 120,
    bytes: 30,
    app_sha: VALID_SHA,
    review: {
      fake_data_ok: true,
      matches_step: true,
      reviewer: 'doc-reviewer',
      date: '2026-12-16',
    },
    ...overrides,
  };
}

test('parseWebp parses VP8, VP8L, and VP8X dimensions and detects EXIF/XMP metadata', () => {
  assert.deepEqual(parseWebp(makeVp8(640, 480)), {
    ok: true,
    width: 640,
    height: 480,
    format: 'VP8 ',
    hasExif: false,
    hasXmp: false,
  });

  assert.deepEqual(parseWebp(makeVp8l(1, 1)), {
    ok: true,
    width: 1,
    height: 1,
    format: 'VP8L',
    hasExif: false,
    hasXmp: false,
  });

  assert.deepEqual(parseWebp(makeVp8l(1600, 900)), {
    ok: true,
    width: 1600,
    height: 900,
    format: 'VP8L',
    hasExif: false,
    hasXmp: false,
  });

  // VP8X canvas dimensions win over a following smaller VP8L chunk.
  const subVp8l = Buffer.alloc(5);
  subVp8l[0] = 0x2f;
  subVp8l.writeUInt32LE((99 | (49 << 14)) >>> 0, 1);
  assert.deepEqual(
    parseWebp(makeVp8x(1200, 800, { extraChunks: [makeChunk('VP8L', subVp8l)] })),
    {
      ok: true,
      width: 1200,
      height: 800,
      format: 'VP8X',
      hasExif: false,
      hasXmp: false,
    },
  );

  // Odd-sized VP8L (5 bytes -> 1 pad byte) followed by EXIF and XMP chunks.
  const withExif = parseWebp(
    makeVp8l(320, 180, [makeChunk('EXIF', Buffer.from('abc'))]),
  );
  assert.equal(withExif.ok, true);
  assert.equal(withExif.hasExif, true);
  assert.equal(withExif.hasXmp, false);

  const withXmpAfterOdd = parseWebp(
    makeVp8l(320, 180, [
      makeChunk('ICCP', Buffer.from('123')),
      makeChunk('XMP ', Buffer.from('<x/>')),
    ]),
  );
  assert.equal(withXmpAfterOdd.ok, true);
  assert.equal(withXmpAfterOdd.hasExif, false);
  assert.equal(withXmpAfterOdd.hasXmp, true);

  // VP8X flag bits alone also mark EXIF / XMP.
  assert.equal(parseWebp(makeVp8x(200, 100, { flags: 0x08 })).hasExif, true);
  assert.equal(parseWebp(makeVp8x(200, 100, { flags: 0x04 })).hasXmp, true);
});

test('parseWebp rejects malformed, truncated, and non-WebP buffers', () => {
  assert.equal(parseWebp(Buffer.from('short')).ok, false);
  assert.equal(parseWebp(Buffer.from('PNG_NOT_A_WEBP_FILE')).ok, false);
  const badForm = makeVp8(100, 100);
  badForm.write('AVI ', 8, 4, 'ascii');
  assert.equal(parseWebp(badForm).ok, false);

  const truncated = makeVp8(100, 100).subarray(0, 20);
  assert.equal(parseWebp(truncated).ok, false);

  assert.equal(parseWebp(makeVp8(100, 100, [], { keyframe: false })).ok, false);
  assert.equal(parseWebp(makeVp8(100, 100, [], { startCode: [0, 0, 0] })).ok, false);
  assert.equal(parseWebp(makeVp8l(100, 100, [], { signature: 0x00 })).ok, false);
  assert.equal(parseWebp(makeRiff([makeChunk('ICCP', Buffer.from('abcd'))])).ok, false);
  assert.equal(parseWebp(makeRiff([makeChunk('VP8X', Buffer.alloc(6))])).ok, false);
});

test('isDescriptiveAlt, isValidIsoDate, and expectedSrcPrefixForGuide validate inputs', () => {
  assert.equal(isDescriptiveAlt('Too short'), false);
  assert.equal(isDescriptiveAlt('   too short   '), false);
  assert.equal(isDescriptiveAlt('Screenshot image'), false);
  assert.equal(isDescriptiveAlt('A screenshot of the image'), false);
  assert.equal(isDescriptiveAlt('Image of a CleanQuote screen'), false);
  assert.equal(isDescriptiveAlt('Screenshot 123456'), false);
  assert.equal(isDescriptiveAlt('The Save button'), true);
  assert.equal(
    isDescriptiveAlt('Save changes button in the Business Profile header'),
    true,
  );
  assert.equal(
    isDescriptiveAlt('Screenshot of the Save button highlighted in orange'),
    true,
  );

  assert.equal(isValidIsoDate('2026-12-16'), true);
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2026-02-31'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('12/16/2026'), false);

  assert.equal(
    expectedSrcPrefixForGuide('content/docs/quickstart.mdx'),
    '/docs-images/root/quickstart/',
  );
  assert.equal(
    expectedSrcPrefixForGuide('content/docs/quotes/build-quote.mdx'),
    '/docs-images/quotes/build-quote/',
  );
});

test('extractMdxImages parses Screenshot tags and ignores fenced/inline code and comments', () => {
  const mdx = [
    '---',
    'title: Example with ![ignored](x.png)',
    '---',
    'Inline `![ignored](a.png)` and `<img src="b.png" />` and ``<Screenshot src="/x" />``.',
    '',
    '```mdx',
    '![ignored](c.png)',
    '<img src="d.png" />',
    '<Screenshot src="/docs-images/a/b/c.webp" />',
    '```',
    '',
    '{/* <Screenshot src="/docs-images/a/b/comment.webp" /> ![ignored](e.png) */}',
    '',
    '<Screenshot',
    '  src="/docs-images/root/demo/one.webp"',
    '  alt="Click `Save` in the Business Profile header"',
    '  width={400}',
    '  height={120}',
    '  kind="crop"',
    "  caption={'Save after editing hours.'}",
    '/>',
    '',
    '![bad](f.png)',
    '<IMG src="g.png" />',
  ].join('\n');

  const res = extractMdxImages(mdx);
  assert.equal(res.screenshots.length, 1);
  assert.equal(res.screenshots[0].line, 14);
  assert.equal(res.screenshots[0].selfClosing, true);
  assert.equal(res.screenshots[0].attrs.src.value, '/docs-images/root/demo/one.webp');
  assert.equal(
    res.screenshots[0].attrs.alt.value,
    'Click `Save` in the Business Profile header',
  );
  assert.equal(res.screenshots[0].attrs.width.value, 400);
  assert.equal(res.screenshots[0].attrs.height.value, 120);
  assert.equal(res.screenshots[0].attrs.kind.value, 'crop');
  assert.equal(res.screenshots[0].attrs.caption.value, 'Save after editing hours.');
  assert.deepEqual(res.markdownImages, [{ line: 23 }]);
  assert.deepEqual(res.rawImgTags, [{ line: 24 }]);
});

test('checkScreenshots passes on an empty registry and on a valid multi-format fixture repo', () => {
  withTempRepo(
    (dir) => {
      writeRel(dir, 'content/screenshots.json', JSON.stringify({ version: 1, images: [] }));
      writeRel(dir, 'content/docs/quickstart.mdx', '---\ntitle: Quickstart\n---\nHello.\n');
    },
    (dir) => {
      const res = checkScreenshots(dir);
      assert.deepEqual(res.errors, []);
      assert.equal(res.stats.images, 0);
      assert.equal(res.stats.guides, 1);
    },
  );

  const vp8 = makeVp8(400, 120);
  const vp8l = makeVp8l(MAX_WIDTH_PX, 900);
  const vp8x = makeVp8x(640, 260);
  const exactMaxBytes = makeVp8(200, 100, [], { padPayload: MAX_BYTES - 30 });
  assert.equal(exactMaxBytes.length, MAX_BYTES);

  withTempRepo(
    (dir) => {
      writeRel(dir, 'public/docs-images/getting-started/home/save-btn.webp', vp8);
      writeRel(dir, 'public/docs-images/getting-started/home/overview.webp', vp8l);
      writeRel(dir, 'public/docs-images/getting-started/home/exact-limit.webp', exactMaxBytes);
      writeRel(dir, 'public/docs-images/root/quickstart/wizard.webp', vp8x);

      writeRel(
        dir,
        'content/screenshots.json',
        JSON.stringify({
          version: 1,
          images: [
            makeEntry({
              src: '/docs-images/getting-started/home/save-btn.webp',
              guide: 'content/docs/getting-started/home.mdx',
              kind: 'crop',
              width: 400,
              height: 120,
              bytes: vp8.length,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/overview.webp',
              guide: 'content/docs/getting-started/home.mdx',
              kind: 'full',
              width: MAX_WIDTH_PX,
              height: 900,
              bytes: vp8l.length,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/exact-limit.webp',
              guide: 'content/docs/getting-started/home.mdx',
              kind: 'crop',
              width: 200,
              height: 100,
              bytes: exactMaxBytes.length,
            }),
            makeEntry({
              src: '/docs-images/root/quickstart/wizard.webp',
              guide: 'content/docs/quickstart.mdx',
              kind: 'crop',
              width: 640,
              height: 260,
              bytes: vp8x.length,
            }),
          ],
        }),
      );

      writeRel(
        dir,
        'content/docs/getting-started/home.mdx',
        [
          '---',
          'title: Home',
          '---',
          '<Screenshot src="/docs-images/getting-started/home/save-btn.webp" alt="Save button in the Home settings panel" width={400} height={120} kind="crop" />',
          '<Screenshot src="/docs-images/getting-started/home/save-btn.webp" alt="Save button shown again after reviewing settings" width={400} height={120} kind="crop" />',
          '<Screenshot src="/docs-images/getting-started/home/overview.webp" alt="Full Home dashboard showing schedule and checklist" width={1600} height={900} kind="full" caption="The Home dashboard for Sudsy Pretend Cleaning Co." />',
          '<Screenshot src="/docs-images/getting-started/home/exact-limit.webp" alt="Compact status banner at maximum allowed file size" width={200} height={100} kind="crop" />',
        ].join('\n'),
      );
      writeRel(
        dir,
        'content/docs/quickstart.mdx',
        [
          '---',
          'title: Quickstart',
          '---',
          '<Screenshot src="/docs-images/root/quickstart/wizard.webp" alt="Profitable Rate Wizard step one input card" width={640} height={260} kind="crop" />',
        ].join('\n'),
      );
    },
    (dir) => {
      const res = checkScreenshots(dir);
      assert.deepEqual(res.errors, []);
      assert.equal(res.stats.images, 4);
      assert.equal(res.stats.tags, 5);
      assert.equal(res.stats.full, 1);
    },
  );
});

test('checkScreenshots catches every violated constraint', () => {
  const valid = makeVp8(400, 120);
  const tooWide = makeVp8(MAX_WIDTH_PX + 1, 100);
  const tooBig = makeVp8(200, 100, [], { padPayload: MAX_BYTES - 29 });
  const withExif = makeVp8l(200, 100, [makeChunk('EXIF', Buffer.from('meta'))]);
  const withXmp = makeVp8l(200, 100, [makeChunk('XMP ', Buffer.from('<x/>'))]);

  withTempRepo(
    (dir) => {
      writeRel(dir, 'public/docs-images/getting-started/home/save-btn.webp', valid);
      writeRel(dir, 'public/docs-images/getting-started/home/too-wide.webp', tooWide);
      writeRel(dir, 'public/docs-images/getting-started/home/too-big.webp', tooBig);
      writeRel(dir, 'public/docs-images/getting-started/home/exif.webp', withExif);
      writeRel(dir, 'public/docs-images/getting-started/home/xmp.webp', withXmp);
      writeRel(dir, 'public/docs-images/getting-started/home/orphan.webp', valid);
      writeRel(dir, 'public/docs-images/getting-started/home/unreferenced.webp', valid);
      writeRel(dir, 'public/docs-images/getting-started/home/bad.png', Buffer.from('png'));

      writeRel(
        dir,
        'content/screenshots.json',
        JSON.stringify({
          version: 1,
          images: [
            makeEntry({
              src: '/docs-images/getting-started/home/save-btn.webp',
              bytes: valid.length,
              review: {
                fake_data_ok: false,
                matches_step: false,
                reviewer: '   ',
                date: '2026-02-31',
              },
              app_sha: 'not-a-sha',
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/too-wide.webp',
              width: MAX_WIDTH_PX + 1,
              height: 100,
              bytes: tooWide.length,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/too-big.webp',
              width: 200,
              height: 100,
              bytes: tooBig.length + 1,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/exif.webp',
              width: 200,
              height: 100,
              bytes: withExif.length,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/xmp.webp',
              width: 200,
              height: 100,
              bytes: withXmp.length,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/unreferenced.webp',
              bytes: valid.length,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/missing-file.webp',
              bytes: 30,
            }),
            makeEntry({
              src: '/docs-images/getting-started/home/save-btn.webp',
              bytes: valid.length,
            }),
          ],
        }),
      );

      writeRel(
        dir,
        'content/docs/getting-started/home.mdx',
        [
          '---',
          'title: Home',
          '---',
          '<Screenshot src="/docs-images/getting-started/home/save-btn.webp" alt="short" width={999} height={999} kind="full" extra="nope" />',
          '<Screenshot src="/docs-images/getting-started/home/too-wide.webp" alt="Screenshot of the image" width={1601} height={100} kind="crop" />',
          '<Screenshot src="/docs-images/getting-started/home/too-big.webp" alt="Too big image fixture for testing limits" width={200} height={100} kind="crop" />',
          '<Screenshot src="/docs-images/getting-started/home/exif.webp" alt="Fixture containing EXIF metadata chunk" width={200} height={100} kind="crop" />',
          '<Screenshot src="/docs-images/getting-started/home/xmp.webp" alt="Fixture containing XMP metadata chunk" width={200} height={100} kind="crop"></Screenshot>',
          '<Screenshot src="/images/outside.webp" alt="Image outside docs-images directory" width={100} height={100} kind="crop" />',
          '<Screenshot src="/docs-images/getting-started/home/nope.webp" alt="Image file that does not exist on disk" width={100} height={100} kind="crop" />',
          '![Markdown image](/docs-images/getting-started/home/save-btn.webp)',
          '<img src="/docs-images/getting-started/home/save-btn.webp" alt="raw" />',
        ].join('\n'),
      );

      writeRel(
        dir,
        'content/docs/getting-started/other.mdx',
        [
          '---',
          'title: Other',
          '---',
          '<Screenshot src="/docs-images/getting-started/home/save-btn.webp" alt="Cross-guide reference that must be rejected" width={400} height={120} kind="crop" />',
        ].join('\n'),
      );
    },
    (dir) => {
      const { errors } = checkScreenshots(dir);
      const rules = new Set(errors.map((e) => e.rule));
      for (const expected of [
        'image-format',
        'image-size',
        'image-width',
        'image-metadata',
        'image-orphan',
        'image-unreferenced',
        'image-shared',
        'registry-review',
        'registry-app-sha',
        'registry-bytes',
        'registry-bytes-mismatch',
        'registry-orphan',
        'registry-duplicate',
        'mdx-screenshot-alt',
        'mdx-screenshot-dimensions',
        'mdx-screenshot-kind',
        'mdx-screenshot-attr',
        'mdx-screenshot-syntax',
        'mdx-screenshot-src',
        'mdx-screenshot-missing',
        'mdx-screenshot-wrong-guide',
        'mdx-markdown-image',
        'mdx-raw-img',
      ]) {
        assert.ok(rules.has(expected), `expected rule ${expected} in ${[...rules].join(', ')}`);
      }
    },
  );
});

test('checkScreenshots enforces full-screen cap (<=2 below 20, <=10% at or above 20)', () => {
  const img = makeVp8(200, 100);
  const runCase = (total, fullCount) =>
    withTempRepo(
      (dir) => {
        const entries = [];
        const lines = ['---', 'title: Cap', '---'];
        for (let i = 0; i < total; i++) {
          const name = `shot-${i}.webp`;
          const src = `/docs-images/quotes/cap/${name}`;
          const kind = i < fullCount ? 'full' : 'crop';
          writeRel(dir, `public${src}`, img);
          entries.push(
            makeEntry({
              src,
              guide: 'content/docs/quotes/cap.mdx',
              kind,
              width: 200,
              height: 100,
              bytes: img.length,
            }),
          );
          lines.push(
            `<Screenshot src="${src}" alt="Sample quote control number ${i} in test fixture" width={200} height={100} kind="${kind}" />`,
          );
        }
        writeRel(dir, 'content/screenshots.json', JSON.stringify({ version: 1, images: entries }));
        writeRel(dir, 'content/docs/quotes/cap.mdx', lines.join('\n'));
      },
      (dir) => checkScreenshots(dir).errors.filter((e) => e.rule === 'full-screen-cap'),
    );

  assert.equal(runCase(3, 2).length, 0);
  assert.equal(runCase(3, 3).length, 1);
  assert.equal(runCase(19, 2).length, 0);
  assert.equal(runCase(19, 3).length, 1);
  assert.equal(runCase(20, 2).length, 0);
  assert.equal(runCase(20, 3).length, 1);
  assert.equal(runCase(30, 3).length, 0);
  assert.equal(runCase(30, 4).length, 1);
});

test('CLI exits 0 on valid repo and non-zero on invalid repo, and real repo passes', () => {
  const scriptPath = path.resolve('scripts/screenshot-check.mjs');
  withTempRepo(
    (dir) => {
      writeRel(dir, 'content/screenshots.json', JSON.stringify({ version: 1, images: [] }));
      writeRel(dir, 'content/docs/a.mdx', '---\ntitle: A\n---\nClean.\n');
    },
    (dir) => {
      const out = execFileSync(process.execPath, [scriptPath, dir], { encoding: 'utf8' });
      assert.match(out, /Screenshot check passed/);
    },
  );

  withTempRepo(
    (dir) => {
      writeRel(dir, 'content/screenshots.json', JSON.stringify({ version: 1, images: [] }));
      writeRel(dir, 'content/docs/a.mdx', '---\ntitle: A\n---\n<img src="/x.png" />\n');
    },
    (dir) => {
      let failed = false;
      try {
        execFileSync(process.execPath, [scriptPath, dir], { stdio: 'pipe' });
      } catch {
        failed = true;
      }
      assert.equal(failed, true);
    },
  );

  const repoResult = checkScreenshots(process.cwd());
  assert.deepEqual(repoResult.errors, []);
  assert.equal(repoResult.stats.images, repoResult.stats.registered);
  assert.ok(repoResult.stats.tags >= repoResult.stats.images);
});
