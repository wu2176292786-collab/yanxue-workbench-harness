/**
 * 词法保留 JSON 解析与比较（工作包 2-1 对拍核心，负责人裁决语义）。
 *
 * 规则（不许违反）：
 *   - 数字不按 JS Number 语义比较——记录原文词法。`100` 与 `100.0` 不相等，
 *     `1e3` 与 `1000` 不相等，-0 与 0 不相等。同一词法即同一数字。
 *   - "100"（字符串）与 100（数字）不相等。
 *   - 数组顺序敏感（业务语义里顺序有含义，规范化排序会吞掉真实差异）。
 *   - 对象键序不敏感（JSON 对象的键序没有语义）。
 *   - 超出安全整数范围的数字词法也不做数值化——词法相等仍算相等
 *     （对拍是两侧一致性检查，不是数值验证；精度验证在导入器侧）。
 *
 * compareLex 返回差异列表 [{path, kind, jsonl, pg}]；kind 区分：
 *   missing / type / number-lexeme / value / array-length / key-set。
 */

/** 解析 JSON 文本为词法保留树：数字表示为 {__num: '<lexeme>'}。 */
export function parseLex(text) {
  if (typeof text !== 'string') throw new Error('parseLex expects a string');
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++; };
  const peek = () => text[i];

  function parseValue() {
    ws();
    const ch = peek();
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"') return parseString();
    if (ch === 't') { expect('true'); return true; }
    if (ch === 'f') { expect('false'); return false; }
    if (ch === 'n') { expect('null'); return null; }
    return parseNumber();
  }

  function expect(word) {
    if (text.slice(i, i + word.length) !== word) throw new Error(`invalid json at ${i}: expected ${word}`);
    i += word.length;
  }

  function parseObject() {
    const obj = {};
    i++; // {
    ws();
    if (peek() === '}') { i++; return obj; }
    while (true) {
      ws();
      const key = parseString();
      ws();
      if (peek() !== ':') throw new Error(`invalid json at ${i}: expected :`);
      i++;
      obj[key] = parseValue();
      ws();
      const ch = peek();
      if (ch === ',') { i++; continue; }
      if (ch === '}') { i++; return obj; }
      throw new Error(`invalid json at ${i}: expected , or }`);
    }
  }

  function parseArray() {
    const arr = [];
    i++; // [
    ws();
    if (peek() === ']') { i++; return arr; }
    while (true) {
      arr.push(parseValue());
      ws();
      const ch = peek();
      if (ch === ',') { i++; continue; }
      if (ch === ']') { i++; return arr; }
      throw new Error(`invalid json at ${i}: expected , or ]`);
    }
  }

  function parseString() {
    if (peek() !== '"') throw new Error(`invalid json at ${i}: expected string`);
    i++;
    let out = '';
    while (i < n) {
      const ch = text[i];
      if (ch === '"') { i++; return out; }
      if (ch === '\\') {
        const esc = text[i + 1];
        if (esc === 'u') {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        }
        const map = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (!(esc in map)) throw new Error(`invalid escape \\${esc} at ${i}`);
        out += map[esc];
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
    throw new Error('unterminated string');
  }

  function parseNumber() {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) throw new Error(`invalid json at ${i}: expected number`);
    const lexeme = m[0];
    i += lexeme.length;
    return { __num: lexeme };
  }

  const value = parseValue();
  ws();
  if (i !== n) throw new Error(`trailing content at ${i}`);
  return value;
}

/** 词法树节点描述（错误报告用，不含业务原文——只报类型/词法长度/键路径）。 */
function describe(v) {
  if (v === null) return { type: 'null' };
  if (typeof v === 'boolean') return { type: 'boolean', value: v };
  if (typeof v === 'string') return { type: 'string', length: v.length };
  if (Array.isArray(v)) return { type: 'array', length: v.length };
  if (v && typeof v === 'object' && typeof v.__num === 'string') return { type: 'number', lexeme: v.__num };
  if (v && typeof v === 'object') return { type: 'object', keys: Object.keys(v).length };
  return { type: typeof v };
}

/**
 * 比较两棵词法树。normalizer(path, valueA, valueB) 返回：
 *   undefined —— 不干预（按默认规则比较）；
 *   {a, b}    —— 替换两侧值再比较；
 *   'skip'    —— 跳过这个节点（只能用于目录里显式声明的排除点）。
 * path 形如 $、$.items[2]、$.items[2].amountMinor。
 */
export function compareLex(a, b, normalizer = null, path = '$', diffs = []) {
  if (normalizer) {
    const decision = normalizer(path, a, b);
    if (decision === 'skip') return diffs;
    if (decision && typeof decision === 'object') { a = decision.a; b = decision.b; }
  }
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta !== tb) {
    diffs.push({ path, kind: 'type', jsonl: describe(a), pg: describe(b) });
    return diffs;
  }
  if (ta === 'number') {
    if (a.__num !== b.__num) diffs.push({ path, kind: 'number-lexeme', jsonl: describe(a), pg: describe(b) });
    return diffs;
  }
  if (ta === 'string' || ta === 'boolean') {
    if (a !== b) diffs.push({ path, kind: 'value', jsonl: describe(a), pg: describe(b) });
    return diffs;
  }
  if (ta === 'null') return diffs;
  if (ta === 'array') {
    if (a.length !== b.length) {
      diffs.push({ path, kind: 'array-length', jsonl: describe(a), pg: describe(b) });
      return diffs;
    }
    for (let idx = 0; idx < a.length; idx++) {
      compareLex(a[idx], b[idx], normalizer, `${path}[${idx}]`, diffs);
    }
    return diffs;
  }
  // object
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  const onlyA = ka.filter((k) => !(k in b));
  const onlyB = kb.filter((k) => !(k in a));
  if (onlyA.length || onlyB.length) {
    diffs.push({
      path, kind: 'key-set',
      jsonl: { type: 'object', keysOnlyHere: onlyA.length, firstKeys: onlyA.slice(0, 3) },
      pg: { type: 'object', keysOnlyHere: onlyB.length, firstKeys: onlyB.slice(0, 3) },
    });
  }
  for (const key of ka) {
    if (!(key in b)) continue;
    compareLex(a[key], b[key], normalizer, `${path}.${key}`, diffs);
  }
  return diffs;
}

function typeOf(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'string') return 'string';
  if (Array.isArray(v)) return 'array';
  if (v && typeof v === 'object' && typeof v.__num === 'string') return 'number';
  if (v && typeof v === 'object') return 'object';
  return typeof v;
}

/** 序列化回 JSON（数字用原词法）——报告/落盘用。 */
export function stringifyLex(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stringifyLex).join(',')}]`;
  if (v && typeof v === 'object' && typeof v.__num === 'string') return v.__num;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stringifyLex(v[k])}`).join(',')}}`;
  }
  throw new Error('unserializable value');
}
