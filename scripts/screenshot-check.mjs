import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REGISTRY_PATH = 'content/screenshots.json';
export const DOCS_DIR = 'content/docs';
export const IMAGES_DIR = 'public/docs-images';
export const IMAGES_URL_PREFIX = '/docs-images/';
export const MAX_BYTES = 300 * 1024; // 300 KiB
export const MAX_WIDTH_PX = 1600;
export const MIN_ALT_LENGTH = 15;
export const FULL_RATIO_MIN_TOTAL = 20;
export const MAX_FULL_BELOW_THRESHOLD = 2;
export const MAX_FULL_PERCENT = 10;

const SRC_PATH_RE =
  /^\/docs-images\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9][a-z0-9-]*\.webp$/;
const GUIDE_PATH_RE = /^content\/docs\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\.mdx$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_KINDS = new Set(['crop', 'full']);
const ALLOWED_ATTRS = new Set([
  'src',
  'alt',
  'width',
  'height',
  'kind',
  'caption',
]);

const GENERIC_ALT_WORDS = new Set([
  'a',
  'alt',
  'an',
  'and',
  'app',
  'at',
  'by',
  'capture',
  'cleanquote',
  'example',
  'fig',
  'figure',
  'for',
  'from',
  'graphic',
  'here',
  'image',
  'images',
  'img',
  'in',
  'is',
  'it',
  'just',
  'my',
  'of',
  'on',
  'only',
  'or',
  'our',
  'page',
  'photo',
  'pic',
  'picture',
  'placeholder',
  'sample',
  'screen',
  'screenshot',
  'screenshots',
  'showing',
  'shows',
  'snapshot',
  'tbd',
  'text',
  'that',
  'the',
  'this',
  'to',
  'todo',
  'ui',
  'view',
  'window',
  'with',
  'your',
]);

function toPosix(filePath) {
  return String(filePath).replaceAll('\\', '/');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidIsoDate(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function expectedSrcPrefixForGuide(guide) {
  if (typeof guide !== 'string' || !GUIDE_PATH_RE.test(guide)) return null;
  const rel = guide.slice('content/docs/'.length, -'.mdx'.length);
  const parts = rel.split('/');
  if (parts.length === 1) return `${IMAGES_URL_PREFIX}root/${parts[0]}/`;
  return `${IMAGES_URL_PREFIX}${parts[0]}/${parts.slice(1).join('-')}/`;
}

export function isDescriptiveAlt(alt) {
  if (typeof alt !== 'string') return false;
  const normalized = alt.trim().replace(/\s+/g, ' ');
  if (normalized.length < MIN_ALT_LENGTH) return false;
  const words = normalized.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const meaningful = words.filter(
    (word) =>
      word.length >= 2 && /[a-z]/.test(word) && !GENERIC_ALT_WORDS.has(word),
  );
  return meaningful.length >= 1;
}

/**
 * Dependency-free WebP RIFF parser supporting VP8 (lossy), VP8L (lossless),
 * and VP8X (extended) headers, plus EXIF / XMP metadata detection.
 */
export function parseWebp(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);

  if (buf.length < 12) {
    return { ok: false, error: 'file is too short to be a WebP image' };
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF') {
    return { ok: false, error: 'missing RIFF header' };
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 4 || 8 + riffSize > buf.length) {
    return { ok: false, error: 'truncated or invalid RIFF size' };
  }
  if (buf.toString('ascii', 8, 12) !== 'WEBP') {
    return { ok: false, error: 'missing WEBP form type' };
  }

  const end = 8 + riffSize;
  let offset = 12;
  let vp8x = null;
  let vp8 = null;
  let vp8l = null;
  let hasExif = false;
  let hasXmp = false;

  while (offset < end) {
    if (offset + 8 > end) {
      return { ok: false, error: 'truncated WebP chunk header' };
    }
    const fourcc = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > end) {
      return { ok: false, error: `truncated ${fourcc} chunk` };
    }
    const nextOffset = dataEnd + (chunkSize & 1);
    if (nextOffset > end) {
      return { ok: false, error: `missing padding byte after ${fourcc} chunk` };
    }

    if (fourcc === 'VP8X') {
      if (chunkSize !== 10) {
        return { ok: false, error: 'invalid VP8X chunk length' };
      }
      const flags = buf[dataStart];
      if ((flags & 0x08) !== 0) hasExif = true;
      if ((flags & 0x04) !== 0) hasXmp = true;
      if (!vp8x) {
        const width =
          1 +
          (buf[dataStart + 4] |
            (buf[dataStart + 5] << 8) |
            (buf[dataStart + 6] << 16));
        const height =
          1 +
          (buf[dataStart + 7] |
            (buf[dataStart + 8] << 8) |
            (buf[dataStart + 9] << 16));
        vp8x = { width, height, format: 'VP8X' };
      }
    } else if (fourcc === 'VP8 ') {
      if (chunkSize < 10) {
        return { ok: false, error: 'invalid VP8 chunk length' };
      }
      if ((buf[dataStart] & 1) !== 0) {
        return { ok: false, error: 'VP8 frame is not a keyframe' };
      }
      if (
        buf[dataStart + 3] !== 0x9d ||
        buf[dataStart + 4] !== 0x01 ||
        buf[dataStart + 5] !== 0x2a
      ) {
        return { ok: false, error: 'invalid VP8 start code' };
      }
      if (!vp8) {
        vp8 = {
          width: buf.readUInt16LE(dataStart + 6) & 0x3fff,
          height: buf.readUInt16LE(dataStart + 8) & 0x3fff,
          format: 'VP8 ',
        };
      }
    } else if (fourcc === 'VP8L') {
      if (chunkSize < 5) {
        return { ok: false, error: 'invalid VP8L chunk length' };
      }
      if (buf[dataStart] !== 0x2f) {
        return { ok: false, error: 'invalid VP8L signature' };
      }
      if (!vp8l) {
        const bits = buf.readUInt32LE(dataStart + 1);
        vp8l = {
          width: (bits & 0x3fff) + 1,
          height: ((bits >>> 14) & 0x3fff) + 1,
          format: 'VP8L',
        };
      }
    } else if (fourcc === 'EXIF') {
      hasExif = true;
    } else if (fourcc === 'XMP ') {
      hasXmp = true;
    }

    offset = nextOffset;
  }

  const dims = vp8x ?? vp8 ?? vp8l;
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    return { ok: false, error: 'no VP8, VP8L, or VP8X dimensions chunk found' };
  }

  return {
    ok: true,
    width: dims.width,
    height: dims.height,
    format: dims.format,
    hasExif,
    hasXmp,
  };
}

function decodeJsString(inner) {
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      out += ch;
      continue;
    }
    const next = inner[++i];
    if (next === '\r') {
      if (inner[i + 1] === '\n') i++;
      continue;
    }
    if (next === '\n') continue;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === 'v') out += '\v';
    else if (next === '0') out += '\0';
    else if (next === 'x' && /^[0-9a-fA-F]{2}/.test(inner.slice(i + 1, i + 3))) {
      out += String.fromCharCode(parseInt(inner.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (next === 'u') {
      if (inner[i + 1] === '{') {
        const close = inner.indexOf('}', i + 2);
        const hex = close === -1 ? '' : inner.slice(i + 2, close);
        if (/^[0-9a-fA-F]+$/.test(hex)) {
          const cp = parseInt(hex, 16);
          if (cp <= 0x10ffff) {
            out += String.fromCodePoint(cp);
            i = close;
            continue;
          }
        }
        out += '\\u';
      } else if (/^[0-9a-fA-F]{4}/.test(inner.slice(i + 1, i + 5))) {
        out += String.fromCharCode(parseInt(inner.slice(i + 1, i + 5), 16));
        i += 4;
      } else {
        out += '\\u';
      }
    } else {
      out += next;
    }
  }
  return out;
}

function parseJsxExpression(source, startIndex, startLine) {
  // startIndex points at '{'
  let i = startIndex + 1;
  let line = startLine;
  let depth = 1;
  let quote = null;
  let escaped = false;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '\n') line++;
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) return { unclosed: true, endIndex: source.length, line };
      for (let k = i + 2; k < end; k++) if (source[k] === '\n') line++;
      i = end + 2;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i + 2);
      if (end === -1) return { unclosed: true, endIndex: source.length, line };
      line++;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
    }
    i++;
  }
  if (depth !== 0) return { unclosed: true, endIndex: source.length, line };
  const raw = source.slice(startIndex + 1, i - 1);
  const trimmed = raw.trim();
  if (/^[+-]?\d+$/.test(trimmed)) {
    return {
      unclosed: false,
      endIndex: i,
      line,
      attr: { type: 'number', value: Number(trimmed), raw: trimmed, line: startLine },
    };
  }
  if (
    trimmed.length >= 2 &&
    ((trimmed[0] === '"' && trimmed.at(-1) === '"') ||
      (trimmed[0] === "'" && trimmed.at(-1) === "'") ||
      (trimmed[0] === '`' && trimmed.at(-1) === '`' && !trimmed.includes('${')))
  ) {
    // Verify the literal ends cleanly with no unescaped interior quotes or extra tokens.
    const delim = trimmed[0];
    let ok = true;
    let esc = false;
    for (let k = 1; k < trimmed.length - 1; k++) {
      const c = trimmed[k];
      if (esc) {
        esc = false;
      } else if (c === '\\') {
        esc = true;
      } else if (c === delim) {
        ok = false;
        break;
      }
    }
    if (ok && !esc) {
      return {
        unclosed: false,
        endIndex: i,
        line,
        attr: {
          type: 'string',
          value: decodeJsString(trimmed.slice(1, -1)),
          raw: trimmed,
          line: startLine,
        },
      };
    }
  }
  return {
    unclosed: false,
    endIndex: i,
    line,
    attr: { type: 'expression', value: trimmed, raw: trimmed, line: startLine },
  };
}

function parseScreenshotTag(source, startIndex, startLine) {
  // startIndex points at '<' of '<Screenshot'
  let i = startIndex + '<Screenshot'.length;
  let line = startLine;
  const attrs = Object.create(null);
  const duplicateAttrs = [];
  const invalidAttrs = [];

  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) {
      if (source[i] === '\n') line++;
      i++;
    }
    if (i >= source.length) {
      return {
        endIndex: i,
        line,
        tag: {
          line: startLine,
          selfClosing: false,
          unclosed: true,
          attrs,
          duplicateAttrs,
          invalidAttrs,
        },
      };
    }
    if (source[i] === '/' && source[i + 1] === '>') {
      return {
        endIndex: i + 2,
        line,
        tag: {
          line: startLine,
          selfClosing: true,
          unclosed: false,
          attrs,
          duplicateAttrs,
          invalidAttrs,
        },
      };
    }
    if (source[i] === '>') {
      return {
        endIndex: i + 1,
        line,
        tag: {
          line: startLine,
          selfClosing: false,
          unclosed: false,
          attrs,
          duplicateAttrs,
          invalidAttrs,
        },
      };
    }
    if (source[i] === '{') {
      const expr = parseJsxExpression(source, i, line);
      invalidAttrs.push({ line, reason: 'spread or bare JSX expression is not allowed' });
      if (expr.unclosed) {
        return {
          endIndex: expr.endIndex,
          line: expr.line,
          tag: {
            line: startLine,
            selfClosing: false,
            unclosed: true,
            attrs,
            duplicateAttrs,
            invalidAttrs,
          },
        };
      }
      i = expr.endIndex;
      line = expr.line;
      continue;
    }

    const nameStart = i;
    const nameLine = line;
    if (!/[A-Za-z_$]/.test(source[i])) {
      invalidAttrs.push({ line, reason: `unexpected character '${source[i]}'` });
      i++;
      continue;
    }
    while (i < source.length && /[A-Za-z0-9_$-]/.test(source[i])) i++;
    const name = source.slice(nameStart, i);

    while (i < source.length && /\s/.test(source[i])) {
      if (source[i] === '\n') line++;
      i++;
    }

    let parsed;
    if (source[i] !== '=') {
      parsed = { type: 'boolean', value: true, raw: '', line: nameLine };
    } else {
      i++; // skip '='
      while (i < source.length && /\s/.test(source[i])) {
        if (source[i] === '\n') line++;
        i++;
      }
      if (i >= source.length) {
        return {
          endIndex: i,
          line,
          tag: {
            line: startLine,
            selfClosing: false,
            unclosed: true,
            attrs,
            duplicateAttrs,
            invalidAttrs,
          },
        };
      }
      const ch = source[i];
      if (ch === '"' || ch === "'") {
        const valLine = line;
        const valStart = i + 1;
        i++;
        while (i < source.length && source[i] !== ch) {
          if (source[i] === '\n') line++;
          i++;
        }
        if (i >= source.length) {
          return {
            endIndex: i,
            line,
            tag: {
              line: startLine,
              selfClosing: false,
              unclosed: true,
              attrs,
              duplicateAttrs,
              invalidAttrs,
            },
          };
        }
        const value = source.slice(valStart, i);
        i++; // closing quote
        parsed = { type: 'string', value, raw: ch + value + ch, line: valLine };
      } else if (ch === '{') {
        const expr = parseJsxExpression(source, i, line);
        if (expr.unclosed) {
          return {
            endIndex: expr.endIndex,
            line: expr.line,
            tag: {
              line: startLine,
              selfClosing: false,
              unclosed: true,
              attrs,
              duplicateAttrs,
              invalidAttrs,
            },
          };
        }
        parsed = expr.attr;
        i = expr.endIndex;
        line = expr.line;
      } else {
        const valStart = i;
        while (i < source.length && !/[\s/>]/.test(source[i])) i++;
        parsed = {
          type: 'expression',
          value: source.slice(valStart, i),
          raw: source.slice(valStart, i),
          line,
        };
        invalidAttrs.push({
          line: nameLine,
          reason: `attribute '${name}' must be quoted or wrapped in braces`,
        });
      }
    }

    if (name in attrs) {
      duplicateAttrs.push({ name, line: nameLine });
    } else {
      attrs[name] = parsed;
    }
  }

  return {
    endIndex: i,
    line,
    tag: {
      line: startLine,
      selfClosing: false,
      unclosed: true,
      attrs,
      duplicateAttrs,
      invalidAttrs,
    },
  };
}

/**
 * Extracts `<Screenshot>` tags, Markdown images (`![...](...)` / `![...][...]`),
 * and raw `<img>` tags from MDX while skipping frontmatter, fenced code blocks,
 * inline code spans, and (by default) MDX comments.
 */
export function extractMdxImages(source, { includeComments = false } = {}) {
  const screenshots = [];
  const markdownImages = [];
  const rawImgTags = [];

  let i = 0;
  let line = 1;

  // Skip leading YAML frontmatter.
  const front = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(source);
  if (front) {
    for (let k = 0; k < front[0].length; k++) {
      if (front[0][k] === '\n') line++;
    }
    i = front[0].length;
  }

  let atLineStart = true;
  let fenceChar = null;
  let fenceLen = 0;

  while (i < source.length) {
    const ch = source[i];

    if (atLineStart) {
      let wsEnd = i;
      while (wsEnd < source.length && (source[wsEnd] === ' ' || source[wsEnd] === '\t')) {
        wsEnd++;
      }
      const fc = source[wsEnd];
      if (fc === '`' || fc === '~') {
        let runEnd = wsEnd;
        while (runEnd < source.length && source[runEnd] === fc) runEnd++;
        const runLen = runEnd - wsEnd;
        if (!fenceChar && runLen >= 3) {
          // Backtick info strings may not contain backticks in CommonMark.
          const nl = source.indexOf('\n', runEnd);
          const lineEnd = nl === -1 ? source.length : nl;
          const rest = source.slice(runEnd, lineEnd);
          if (fc === '~' || !rest.includes('`')) {
            fenceChar = fc;
            fenceLen = runLen;
            i = nl === -1 ? source.length : nl + 1;
            if (nl !== -1) line++;
            atLineStart = true;
            continue;
          }
        } else if (fenceChar && fc === fenceChar && runLen >= fenceLen) {
          const nl = source.indexOf('\n', runEnd);
          const lineEnd = nl === -1 ? source.length : nl;
          if (/^[ \t\r]*$/.test(source.slice(runEnd, lineEnd))) {
            fenceChar = null;
            fenceLen = 0;
            i = nl === -1 ? source.length : nl + 1;
            if (nl !== -1) line++;
            atLineStart = true;
            continue;
          }
        }
      }
      if (fenceChar) {
        const nl = source.indexOf('\n', i);
        i = nl === -1 ? source.length : nl + 1;
        if (nl !== -1) line++;
        atLineStart = true;
        continue;
      }
    }

    if (ch === '\n') {
      line++;
      atLineStart = true;
      i++;
      continue;
    }

    if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
      atLineStart = false;
    }

    // Inline code span.
    if (ch === '`') {
      let runEnd = i;
      while (runEnd < source.length && source[runEnd] === '`') runEnd++;
      const runLen = runEnd - i;
      const needle = '`'.repeat(runLen);
      let search = runEnd;
      let closedAt = -1;
      while (search < source.length) {
        const idx = source.indexOf(needle, search);
        if (idx === -1) break;
        const beforeOk = idx === runEnd || source[idx - 1] !== '`';
        const afterOk = source[idx + runLen] !== '`';
        if (beforeOk && afterOk) {
          closedAt = idx;
          break;
        }
        search = idx + 1;
      }
      if (closedAt !== -1) {
        for (let k = runEnd; k < closedAt; k++) if (source[k] === '\n') line++;
        i = closedAt + runLen;
        continue;
      }
      i = runEnd;
      continue;
    }

    // MDX comment: {/* ... */}
    if (!includeComments && ch === '{' && source.slice(i, i + 3) === '{/*') {
      const end = source.indexOf('*/}', i + 3);
      if (end === -1) break;
      for (let k = i + 3; k < end; k++) if (source[k] === '\n') line++;
      i = end + 3;
      continue;
    }

    // <Screenshot ... />
    if (
      ch === '<' &&
      source.startsWith('<Screenshot', i) &&
      (i + 11 >= source.length || /[\s/>]/.test(source[i + 11]))
    ) {
      const parsed = parseScreenshotTag(source, i, line);
      screenshots.push(parsed.tag);
      i = parsed.endIndex;
      line = parsed.line;
      continue;
    }

    // Raw <img> tag (case-insensitive).
    if (
      ch === '<' &&
      source.slice(i, i + 4).toLowerCase() === '<img' &&
      (i + 4 >= source.length || /[\s/>]/.test(source[i + 4]))
    ) {
      rawImgTags.push({ line });
      i += 4;
      continue;
    }

    // Markdown image: ![alt](url) or ![alt][ref] (skipping escaped '\!').
    if (ch === '!' && source[i + 1] === '[' && source[i - 1] !== '\\') {
      const slice = source.slice(i);
      const mdMatch =
        /^!\[(?:\\.|[^\]\n])*\]\((?:\\.|[^)\n])*\)/.exec(slice) ??
        /^!\[(?:\\.|[^\]\n])*\]\[(?:\\.|[^\]\n])*\]/.exec(slice);
      if (mdMatch) {
        markdownImages.push({ line });
        i += mdMatch[0].length;
        continue;
      }
    }

    i++;
  }

  return { screenshots, markdownImages, rawImgTags };
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

export function checkScreenshots(rootDir = process.cwd()) {
  const errors = [];
  const addError = (file, rule, message, line = null) => {
    errors.push({ file: toPosix(file), line, rule, message });
  };

  // 1. Read and validate registry.
  const registryFull = path.join(rootDir, REGISTRY_PATH);
  let registryEntries = [];
  if (!existsSync(registryFull)) {
    addError(REGISTRY_PATH, 'registry-missing', 'screenshot registry file is missing');
  } else {
    try {
      const parsed = JSON.parse(readFileSync(registryFull, 'utf8'));
      if (!isPlainObject(parsed)) {
        addError(REGISTRY_PATH, 'registry-schema', 'registry root must be a JSON object');
      } else {
        if (parsed.version !== 1) {
          addError(REGISTRY_PATH, 'registry-schema', 'registry version must be 1');
        }
        if (!Array.isArray(parsed.images)) {
          addError(REGISTRY_PATH, 'registry-schema', 'registry images must be an array');
        } else {
          registryEntries = parsed.images;
        }
      }
    } catch (err) {
      addError(
        REGISTRY_PATH,
        'registry-json',
        `invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2. Scan files on disk under public/docs-images/.
  const imagesRoot = path.join(rootDir, IMAGES_DIR);
  const diskFiles = new Map(); // url src -> { rel, full, bytes, parsed }
  for (const full of walkFiles(imagesRoot)) {
    const rel = toPosix(path.relative(rootDir, full));
    const sub = toPosix(path.relative(imagesRoot, full));
    const src = IMAGES_URL_PREFIX + sub;
    const ext = path.posix.extname(rel);
    if (ext !== '.webp') {
      addError(rel, 'image-format', `only lowercase .webp files are allowed under ${IMAGES_DIR}`);
      diskFiles.set(src, { rel, full, bytes: statSync(full).size, parsed: null });
      continue;
    }
    if (!SRC_PATH_RE.test(src)) {
      addError(
        rel,
        'image-path',
        `path must follow ${IMAGES_DIR}/<category>/<guide-slug>/<name>.webp (lowercase kebab-case)`,
      );
    }
    const buf = readFileSync(full);
    const bytes = buf.byteLength;
    if (bytes > MAX_BYTES) {
      addError(
        rel,
        'image-size',
        `file is ${bytes} bytes, exceeding the ${MAX_BYTES}-byte (300 KB) limit`,
      );
    }
    const parsed = parseWebp(buf);
    if (!parsed.ok) {
      addError(rel, 'image-webp', `invalid WebP: ${parsed.error}`);
    } else {
      if (parsed.width > MAX_WIDTH_PX) {
        addError(
          rel,
          'image-width',
          `pixel width ${parsed.width} exceeds the ${MAX_WIDTH_PX}px limit`,
        );
      }
      if (parsed.hasExif) {
        addError(rel, 'image-metadata', 'WebP contains EXIF metadata (strip metadata before committing)');
      }
      if (parsed.hasXmp) {
        addError(rel, 'image-metadata', 'WebP contains XMP metadata (strip metadata before committing)');
      }
    }
    diskFiles.set(src, { rel, full, bytes, parsed });
  }

  // 3. Validate each registry entry.
  const registryBySrc = new Map();
  let fullCount = 0;

  for (let idx = 0; idx < registryEntries.length; idx++) {
    const entry = registryEntries[idx];
    const label = `images[${idx}]`;
    if (!isPlainObject(entry)) {
      addError(REGISTRY_PATH, 'registry-entry', `${label} must be an object`);
      continue;
    }
    const { src, guide, kind, width, height, bytes, app_sha: appSha, review } = entry;

    if (typeof src !== 'string' || !SRC_PATH_RE.test(src)) {
      addError(
        REGISTRY_PATH,
        'registry-src',
        `${label}.src must match ${IMAGES_URL_PREFIX}<category>/<guide-slug>/<name>.webp`,
      );
    } else if (registryBySrc.has(src)) {
      addError(REGISTRY_PATH, 'registry-duplicate', `${label}.src duplicates ${src}`);
    } else {
      registryBySrc.set(src, entry);
    }

    if (typeof guide !== 'string' || !GUIDE_PATH_RE.test(guide)) {
      addError(
        REGISTRY_PATH,
        'registry-guide',
        `${label}.guide must be a content/docs/**/*.mdx path`,
      );
    } else {
      if (!existsSync(path.join(rootDir, guide))) {
        addError(REGISTRY_PATH, 'registry-guide', `${label}.guide does not exist: ${guide}`);
      }
      const expectedPrefix = expectedSrcPrefixForGuide(guide);
      if (
        typeof src === 'string' &&
        SRC_PATH_RE.test(src) &&
        expectedPrefix &&
        !src.startsWith(expectedPrefix)
      ) {
        addError(
          REGISTRY_PATH,
          'registry-path-mismatch',
          `${label}.src must live under ${expectedPrefix} for guide ${guide}`,
        );
      }
    }

    if (!VALID_KINDS.has(kind)) {
      addError(REGISTRY_PATH, 'registry-kind', `${label}.kind must be "crop" or "full"`);
    } else if (kind === 'full') {
      fullCount++;
    }

    if (!Number.isInteger(width) || width <= 0) {
      addError(REGISTRY_PATH, 'registry-dimensions', `${label}.width must be a positive integer`);
    } else if (width > MAX_WIDTH_PX) {
      addError(
        REGISTRY_PATH,
        'registry-dimensions',
        `${label}.width (${width}) exceeds ${MAX_WIDTH_PX}px`,
      );
    }
    if (!Number.isInteger(height) || height <= 0) {
      addError(REGISTRY_PATH, 'registry-dimensions', `${label}.height must be a positive integer`);
    }
    if (!Number.isInteger(bytes) || bytes <= 0) {
      addError(REGISTRY_PATH, 'registry-bytes', `${label}.bytes must be a positive integer`);
    } else if (bytes > MAX_BYTES) {
      addError(
        REGISTRY_PATH,
        'registry-bytes',
        `${label}.bytes (${bytes}) exceeds ${MAX_BYTES} bytes`,
      );
    }

    if (typeof appSha !== 'string' || !SHA_RE.test(appSha)) {
      addError(
        REGISTRY_PATH,
        'registry-app-sha',
        `${label}.app_sha must be a 40-character lowercase hex commit SHA`,
      );
    }

    if (!isPlainObject(review)) {
      addError(REGISTRY_PATH, 'registry-review', `${label}.review must be an object`);
    } else {
      if (review.fake_data_ok !== true) {
        addError(
          REGISTRY_PATH,
          'registry-review',
          `${label}.review.fake_data_ok must be true`,
        );
      }
      if (review.matches_step !== true) {
        addError(
          REGISTRY_PATH,
          'registry-review',
          `${label}.review.matches_step must be true`,
        );
      }
      if (typeof review.reviewer !== 'string' || review.reviewer.trim().length === 0) {
        addError(
          REGISTRY_PATH,
          'registry-review',
          `${label}.review.reviewer must be a non-empty string`,
        );
      }
      if (!isValidIsoDate(review.date)) {
        addError(
          REGISTRY_PATH,
          'registry-review',
          `${label}.review.date must be a valid YYYY-MM-DD date`,
        );
      }
    }

    if (typeof src === 'string' && SRC_PATH_RE.test(src)) {
      const file = diskFiles.get(src);
      if (!file) {
        addError(
          REGISTRY_PATH,
          'registry-orphan',
          `${label} references missing file public${src}`,
        );
      } else {
        if (Number.isInteger(bytes) && file.bytes !== bytes) {
          addError(
            REGISTRY_PATH,
            'registry-bytes-mismatch',
            `${label}.bytes is ${bytes}, but public${src} is ${file.bytes} bytes`,
          );
        }
        if (file.parsed?.ok) {
          if (Number.isInteger(width) && file.parsed.width !== width) {
            addError(
              REGISTRY_PATH,
              'registry-dimensions-mismatch',
              `${label}.width is ${width}, but public${src} is ${file.parsed.width}px wide`,
            );
          }
          if (Number.isInteger(height) && file.parsed.height !== height) {
            addError(
              REGISTRY_PATH,
              'registry-dimensions-mismatch',
              `${label}.height is ${height}, but public${src} is ${file.parsed.height}px tall`,
            );
          }
        }
      }
    }
  }

  // Full-screen share limit.
  const total = registryEntries.length;
  if (total >= FULL_RATIO_MIN_TOTAL) {
    if (fullCount * 10 > total) {
      const pct = ((fullCount / total) * 100).toFixed(1);
      addError(
        REGISTRY_PATH,
        'full-screen-cap',
        `${fullCount} of ${total} screenshots (${pct}%) are kind="full"; at most ${MAX_FULL_PERCENT}% allowed`,
      );
    }
  } else if (fullCount > MAX_FULL_BELOW_THRESHOLD) {
    addError(
      REGISTRY_PATH,
      'full-screen-cap',
      `${fullCount} screenshots are kind="full"; at most ${MAX_FULL_BELOW_THRESHOLD} allowed when total is under ${FULL_RATIO_MIN_TOTAL}`,
    );
  }

  // 4. Scan all MDX guides under content/docs/.
  const docsRoot = path.join(rootDir, DOCS_DIR);
  const refsBySrc = new Map(); // src -> Set<guide>
  const recordRef = (src, guide) => {
    if (!refsBySrc.has(src)) refsBySrc.set(src, new Set());
    refsBySrc.get(src).add(guide);
  };
  let guideCount = 0;
  let tagCount = 0;

  for (const full of walkFiles(docsRoot)) {
    if (!full.endsWith('.mdx')) continue;
    guideCount++;
    const rel = toPosix(path.relative(rootDir, full));
    const text = readFileSync(full, 'utf8');
    const { screenshots, markdownImages, rawImgTags } = extractMdxImages(text);

    for (const mdImg of markdownImages) {
      addError(
        rel,
        'mdx-markdown-image',
        'Markdown image syntax is not allowed in guides; use <Screenshot>',
        mdImg.line,
      );
    }
    for (const rawImg of rawImgTags) {
      addError(
        rel,
        'mdx-raw-img',
        'raw <img> elements are not allowed in guides; use <Screenshot>',
        rawImg.line,
      );
    }

    for (const tag of screenshots) {
      tagCount++;
      if (tag.unclosed) {
        addError(rel, 'mdx-screenshot-syntax', 'unclosed <Screenshot> tag', tag.line);
        continue;
      }
      if (!tag.selfClosing) {
        addError(
          rel,
          'mdx-screenshot-syntax',
          '<Screenshot> must be self-closing (<Screenshot ... />)',
          tag.line,
        );
      }
      for (const dup of tag.duplicateAttrs) {
        addError(
          rel,
          'mdx-screenshot-attr',
          `duplicate attribute '${dup.name}' on <Screenshot>`,
          dup.line,
        );
      }
      for (const inv of tag.invalidAttrs) {
        addError(rel, 'mdx-screenshot-attr', inv.reason, inv.line);
      }
      for (const name of Object.keys(tag.attrs)) {
        if (!ALLOWED_ATTRS.has(name)) {
          addError(
            rel,
            'mdx-screenshot-attr',
            `unknown attribute '${name}' on <Screenshot>`,
            tag.attrs[name].line,
          );
        }
      }

      const srcAttr = tag.attrs.src;
      const altAttr = tag.attrs.alt;
      const widthAttr = tag.attrs.width;
      const heightAttr = tag.attrs.height;
      const kindAttr = tag.attrs.kind;
      const captionAttr = tag.attrs.caption;

      let validSrc = null;
      if (!srcAttr || srcAttr.type !== 'string') {
        addError(rel, 'mdx-screenshot-src', '<Screenshot> requires a literal string src', tag.line);
      } else if (!srcAttr.value.startsWith(IMAGES_URL_PREFIX)) {
        addError(
          rel,
          'mdx-screenshot-src',
          `<Screenshot> src must start with ${IMAGES_URL_PREFIX}`,
          srcAttr.line,
        );
      } else if (!SRC_PATH_RE.test(srcAttr.value)) {
        addError(
          rel,
          'mdx-screenshot-src',
          `<Screenshot> src must match ${IMAGES_URL_PREFIX}<category>/<guide-slug>/<name>.webp`,
          srcAttr.line,
        );
      } else {
        validSrc = srcAttr.value;
        recordRef(validSrc, rel);
      }

      if (!altAttr || altAttr.type !== 'string') {
        addError(rel, 'mdx-screenshot-alt', '<Screenshot> requires a literal string alt', tag.line);
      } else if (altAttr.value.trim().length < MIN_ALT_LENGTH) {
        addError(
          rel,
          'mdx-screenshot-alt',
          `<Screenshot> alt must be at least ${MIN_ALT_LENGTH} characters`,
          altAttr.line,
        );
      } else if (!isDescriptiveAlt(altAttr.value)) {
        addError(
          rel,
          'mdx-screenshot-alt',
          '<Screenshot> alt must describe the UI, not just say "screenshot" or "image"',
          altAttr.line,
        );
      }

      if (captionAttr && captionAttr.type !== 'string') {
        addError(
          rel,
          'mdx-screenshot-caption',
          '<Screenshot> caption must be a literal string when provided',
          captionAttr.line,
        );
      }

      if (!kindAttr || kindAttr.type !== 'string' || !VALID_KINDS.has(kindAttr.value)) {
        addError(
          rel,
          'mdx-screenshot-kind',
          '<Screenshot> requires kind="crop" or kind="full"',
          tag.line,
        );
      }

      if (
        !widthAttr ||
        widthAttr.type !== 'number' ||
        !Number.isInteger(widthAttr.value) ||
        widthAttr.value <= 0
      ) {
        addError(
          rel,
          'mdx-screenshot-dimensions',
          '<Screenshot> requires a positive integer literal width={px}',
          tag.line,
        );
      }
      if (
        !heightAttr ||
        heightAttr.type !== 'number' ||
        !Number.isInteger(heightAttr.value) ||
        heightAttr.value <= 0
      ) {
        addError(
          rel,
          'mdx-screenshot-dimensions',
          '<Screenshot> requires a positive integer literal height={px}',
          tag.line,
        );
      }

      if (validSrc) {
        const file = diskFiles.get(validSrc);
        if (!file) {
          addError(
            rel,
            'mdx-screenshot-missing',
            `<Screenshot> points to missing file public${validSrc}`,
            srcAttr.line,
          );
        } else if (file.parsed?.ok) {
          if (widthAttr?.type === 'number' && widthAttr.value !== file.parsed.width) {
            addError(
              rel,
              'mdx-screenshot-dimensions',
              `<Screenshot> width=${widthAttr.value} does not match file width ${file.parsed.width}`,
              widthAttr.line,
            );
          }
          if (heightAttr?.type === 'number' && heightAttr.value !== file.parsed.height) {
            addError(
              rel,
              'mdx-screenshot-dimensions',
              `<Screenshot> height=${heightAttr.value} does not match file height ${file.parsed.height}`,
              heightAttr.line,
            );
          }
        }
        const entry = registryBySrc.get(validSrc);
        if (!entry) {
          addError(
            rel,
            'mdx-screenshot-unregistered',
            `<Screenshot> src ${validSrc} is not registered in ${REGISTRY_PATH}`,
            srcAttr.line,
          );
        } else {
          if (entry.guide !== rel) {
            addError(
              rel,
              'mdx-screenshot-wrong-guide',
              `${validSrc} is registered for ${entry.guide}, not ${rel}`,
              srcAttr.line,
            );
          }
          if (kindAttr?.type === 'string' && VALID_KINDS.has(kindAttr.value) && entry.kind !== kindAttr.value) {
            addError(
              rel,
              'mdx-screenshot-kind',
              `<Screenshot> kind="${kindAttr.value}" does not match registry kind="${entry.kind}"`,
              kindAttr.line,
            );
          }
        }
      }
    }
  }

  // 5. Ensure every file on disk is registered and referenced by its listed guide only.
  for (const [src, file] of diskFiles) {
    const entry = registryBySrc.get(src);
    if (!entry) {
      addError(
        file.rel,
        'image-orphan',
        `file is not listed in ${REGISTRY_PATH}`,
      );
      continue;
    }
    const guides = refsBySrc.get(src) ?? new Set();
    if (!guides.has(entry.guide)) {
      addError(
        file.rel,
        'image-unreferenced',
        `file is registered for ${entry.guide} but never referenced by <Screenshot> in that guide`,
      );
    }
    for (const other of guides) {
      if (other !== entry.guide) {
        addError(
          file.rel,
          'image-shared',
          `file is also referenced in ${other} (registered only for ${entry.guide})`,
        );
      }
    }
  }

  return {
    errors,
    stats: {
      guides: guideCount,
      images: diskFiles.size,
      registered: registryEntries.length,
      tags: tagCount,
      full: fullCount,
    },
  };
}

export function formatError(err) {
  const loc = err.line ? `${err.file}:${err.line}` : err.file;
  return `FAIL ${loc} [${err.rule}] ${err.message}`;
}

function main() {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const { errors, stats } = checkScreenshots(rootDir);
  for (const err of errors) {
    console.error(formatError(err));
  }
  if (errors.length > 0) {
    console.error(
      `Screenshot check failed: ${errors.length} issue(s) across ${stats.guides} guide(s) and ${stats.images} image(s).`,
    );
    process.exit(1);
  }
  console.log(
    `Screenshot check passed (${stats.guides} guides, ${stats.images} images, ${stats.tags} <Screenshot> tag(s), ${stats.full} full-screen).`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
