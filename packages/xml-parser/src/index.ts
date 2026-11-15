const WS = " \t\r\n";
const TAG_END = "/>";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const ENTITY_RE = /&(#\d+|#[xX][0-9a-fA-F]+|[a-z][a-z0-9]*);/g;

function decodeEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(ENTITY_RE, (match, body) => {
    if (body[0] !== "#") return NAMED_ENTITIES[body] ?? match;
    const hex = body[1] === "x" || body[1] === "X";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (Number.isNaN(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      return match;
    }
    return String.fromCodePoint(code);
  });
}

type Attrs = Record<string, string>;

// Assigns an own property even for keys like "__proto__".
function setOwn<T>(obj: Record<string, T>, key: string, value: T) {
  if (key === "__proto__") {
    Object.defineProperty(obj, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    obj[key] = value;
  }
}

interface RawNode {
  name: string;
  attrs: Attrs;
  text: string;
  children: RawNode[];
  end: number;
}

export type XmlValue = string | { [key: string]: XmlValue } | XmlValue[];

export interface Warning {
  offset: number;
  message?: string;
}

export interface ParseResult {
  node: Record<string, XmlValue>;
  warnings: Warning[];
}

export interface ParseOptions {
  ignoreAttributes?: boolean;
  removeNSPrefix?: boolean;
}

function findNext(input: string, chars: string, offset: number): number {
  while (offset < input.length && !chars.includes(input[offset])) offset++;
  return offset;
}

function scanTag(input: string, offset: number, warnings: Warning[]) {
  const nameStart = offset + 1;
  let i = nameStart;

  if (input[i] === "/") {
    i++;
    while (i < input.length && input[i] !== ">") i++;
    return { isClose: true, end: i + 1 };
  }

  if (input[i] === "!") {
    if (input.startsWith("!--", i)) {
      const end = input.indexOf("-->", i + 3);
      if (end >= 0) return { isComment: true, end: end + 3 };
      warnings.push({ offset: i, message: "Unclosed comment" });
      return { isComment: true, end: input.length };
    }
    warnings.push({ offset: i, message: "Malformed tag" });
    return null;
  }

  const sep = findNext(input, WS + TAG_END, i);
  const name = input.slice(i, sep);
  i = sep;

  const attrs: Attrs = {};
  while (i < input.length) {
    while (WS.includes(input[i])) i++;
    if (TAG_END.includes(input[i])) break;
    if (input[i] === "=") {
      warnings.push({ offset: i, message: "Unexpected equals sign" });
      i++;
      continue;
    }
    const keyStart = i;
    while (
      i < input.length &&
      input[i] !== "=" &&
      !WS.includes(input[i]) &&
      !TAG_END.includes(input[i])
    )
      i++;
    const key = input.slice(keyStart, i);
    if (Object.hasOwn(attrs, key))
      warnings.push({ offset: i, message: `Duplicate attribute: ${key}` });
    while (WS.includes(input[i])) i++;
    let value = "";
    if (input[i] === "=") {
      i++;
      while (WS.includes(input[i])) i++;
      if (i < input.length && (input[i] === '"' || input[i] === "'")) {
        const quote = input[i];
        i++;
        const valStart = i;
        while (i < input.length && input[i] !== quote) i++;
        value = decodeEntities(input.slice(valStart, i));
        if (input[i] === quote) i++;
        else warnings.push({ offset: i, message: `Unclosed string literal: ${key}` });
      } else {
        const valStart = i;
        while (i < input.length && !WS.includes(input[i]) && !TAG_END.includes(input[i])) i++;
        value = decodeEntities(input.slice(valStart, i));
      }
    } else {
      value = "true";
    }
    if (!key.startsWith("xmlns")) setOwn(attrs, key, value);
  }

  const isClosed = input[i] === "/";
  if (isClosed) i++;

  if (input[i] !== ">") {
    warnings.push({ offset: i, message: `Malformed tag: ${name}` });
  }
  i++;

  return { name, attrs, isClosed, isComment: false, isClose: false, end: i };
}

function cleanName(name: string, removeNSPrefix: boolean): string {
  if (!removeNSPrefix) return name;
  const idx = name.indexOf(":");
  return idx < 0 ? name : name.slice(idx + 1);
}

function convert(node: RawNode, options: Required<ParseOptions>): XmlValue {
  const result: Record<string, XmlValue> = {};

  if (!options.ignoreAttributes) {
    for (const [k, v] of Object.entries(node.attrs)) {
      result[`@${k}`] = v;
    }
  }

  if (node.children.length > 0) {
    const groups = new Map<string, RawNode[]>();
    for (const child of node.children) {
      const name = cleanName(child.name, options.removeNSPrefix);
      const items = groups.get(name);
      if (items) items.push(child);
      else groups.set(name, [child]);
    }
    for (const [name, items] of groups) {
      const vals = items.map((c) => convert(c, options));
      setOwn(result, name, vals.length === 1 ? vals[0] : vals);
    }
    return result;
  }

  const hasAttrs = Object.keys(node.attrs).length > 0;
  const text = node.text;

  if (!hasAttrs) {
    return text || {};
  }

  if (text) result["#text"] = text;
  return result;
}

// Skips whitespace, processing instructions, comments and the DOCTYPE
// declaration (including an internal subset) that may precede the root element.
function skipProlog(input: string, warnings: Warning[]): number {
  let i = 0;
  while (i < input.length) {
    while (i < input.length && WS.includes(input[i])) i++;
    if (input.startsWith("<?", i)) {
      const end = input.indexOf("?>", i + 2);
      i = end >= 0 ? end + 2 : input.length;
    } else if (input.startsWith("<!--", i)) {
      const end = input.indexOf("-->", i + 4);
      i = end >= 0 ? end + 3 : input.length;
    } else if (input.startsWith("<!DOCTYPE", i)) {
      const start = i;
      let depth = 0;
      let quote = "";
      i += 9;
      while (i < input.length) {
        const c = input[i++];
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      if (input[i - 1] !== ">") warnings.push({ offset: start, message: "Unclosed DOCTYPE" });
    } else {
      break;
    }
  }
  return i;
}

function parseNode(input: string, offset: number, warnings: Warning[]): RawNode | null {
  const tagStart = findNext(input, "<", offset);
  if (tagStart >= input.length) return null;

  const scanned = scanTag(input, tagStart, warnings);
  if (!scanned || scanned.isClose || scanned.isComment) return null;
  if (!scanned.name) {
    warnings.push({ offset: tagStart, message: "Empty tag name" });
    return null;
  }

  const { name, attrs, isClosed, end } = scanned;
  let i = end;

  if (isClosed) return { name, attrs, text: "", children: [], end: i };

  const children: RawNode[] = [];
  let text = "";

  while (i < input.length) {
    const nextOpen = findNext(input, "<", i);
    if (nextOpen < input.length) {
      const before = input.slice(i, nextOpen);
      text += decodeEntities(before);

      const closeMatch = input[nextOpen + 1] === "/";
      const commentMatch = !closeMatch && input.startsWith("<!--", nextOpen);
      const cdataMatch = !closeMatch && !commentMatch && input.startsWith("<![CDATA[", nextOpen);

      if (closeMatch) {
        const closeEnd = input.indexOf(">", nextOpen + 2);
        const closeName = input.slice(nextOpen + 2, closeEnd);
        if (cleanName(closeName, true) !== cleanName(name, true)) {
          warnings.push({
            offset: nextOpen,
            message: `Unmatched closing tag: ${closeName}, expected: ${name}`,
          });
        }
        i = closeEnd + 1;
        break;
      }

      if (commentMatch) {
        const commentEnd = input.indexOf("-->", nextOpen + 4);
        i = commentEnd >= 0 ? commentEnd + 3 : input.length;
        continue;
      }

      if (cdataMatch) {
        const cdataEnd = input.indexOf("]]>", nextOpen + 9);
        if (cdataEnd >= 0) {
          text += input.slice(nextOpen + 9, cdataEnd);
          i = cdataEnd + 3;
          continue;
        }
        warnings.push({ offset: nextOpen, message: "Unclosed CDATA section" });
        i = input.length;
        continue;
      }

      const child = parseNode(input, nextOpen, warnings);
      if (child) {
        children.push(child);
        i = child.end;
      } else {
        i = nextOpen + 1;
      }
    } else {
      text += decodeEntities(input.slice(i));
      i = input.length;
    }
  }

  return { name, attrs, text: text.trim(), children, end: i };
}

export function parseXml(input: string, options?: ParseOptions): ParseResult {
  const opts: Required<ParseOptions> = {
    ignoreAttributes: options?.ignoreAttributes ?? false,
    removeNSPrefix: options?.removeNSPrefix ?? true,
  };
  const warnings: Warning[] = [];
  const start = skipProlog(input, warnings);
  if (start >= input.length) return { node: {}, warnings };

  const root = parseNode(input, start, warnings);
  if (!root) {
    warnings.push({ offset: 0, message: "No root element found" });
    return { node: {}, warnings };
  }

  const name = cleanName(root.name, opts.removeNSPrefix);
  return { node: { [name]: convert(root, opts) }, warnings };
}
