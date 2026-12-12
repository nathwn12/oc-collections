const OSC_PATTERN = /(?:\u001B\]|\u009D)[\s\S]*?(?:\u0007|\u001B\\|\u009C)/g;
const ESCAPE_PATTERN = /\u001B(?:\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export function stripAnsi(text, options = {}) {
  let source = text;
  if (options.dropIncompleteTail === true) {
    const tail = incompleteEscapeStart(source);
    if (tail !== -1) source = source.slice(0, tail);
  }
  return source.replace(OSC_PATTERN, '').replace(ESCAPE_PATTERN, '');
}

export function escapeSequenceEnd(text, start) {
  if (text[start] !== '\u001B') return -1;
  const kind = text[start + 1];
  if (kind === undefined) return -1;
  if (kind === ']') {
    let at = start + 2;
    for (;;) {
      if (at >= text.length) return -1;
      const inner = text[at];
      if (inner === '\u0007' || inner === '\u009C') return at + 1;
      if (inner === '\u001B' && text[at + 1] === '\\') return at + 2;
      at += 1;
    }
  }
  if (kind === '[') {
    let at = start + 2;
    while (at < text.length && text[at] >= '0' && text[at] <= '?') at += 1;
    while (at < text.length && text[at] >= ' ' && text[at] <= '/') at += 1;
    if (at >= text.length) return -1;
    return at + 1;
  }
  return start + 2;
}

export function incompleteEscapeStart(text) {
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '\u001B') {
      index += 1;
      continue;
    }
    const end = escapeSequenceEnd(text, index);
    if (end === -1) return index;
    index = end;
  }
  return -1;
}
