export type PassageSegment = {
  text: string;
  bold: boolean;
};

/**
 * Client-safe tokenizer that splits Markdown **bold** spans into segments
 * without interpreting HTML or using dangerouslySetInnerHTML.
 */
export function tokenizePassage(input: string): PassageSegment[] {
  if (!input) return [];
  const segments: PassageSegment[] = [];
  const push = (text: string, bold: boolean) => {
    if (!text) return;
    const prev = segments.at(-1);
    if (prev && prev.bold === bold) {
      prev.text += text;
    } else {
      segments.push({ text, bold });
    }
  };

  let cursor = 0;
  while (cursor < input.length) {
    const open = input.indexOf('**', cursor);
    if (open === -1) {
      push(input.slice(cursor), false);
      break;
    }
    const lineEnd = input.indexOf('\n', open + 2);
    const searchLimit = lineEnd === -1 ? input.length : lineEnd;
    const close = input.indexOf('**', open + 2);
    if (close === -1 || close >= searchLimit) {
      // Unclosed ** on this line: render literally as plain text.
      push(input.slice(cursor, open + 2), false);
      cursor = open + 2;
      continue;
    }
    const inner = input.slice(open + 2, close);
    if (!inner || !inner.trim() || inner.startsWith('*') || inner.endsWith('*')) {
      push(input.slice(cursor, open + 2), false);
      cursor = open + 2;
      continue;
    }
    if (open > cursor) {
      push(input.slice(cursor, open), false);
    }
    push(inner, true);
    cursor = close + 2;
  }

  return segments;
}
