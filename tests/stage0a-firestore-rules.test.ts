import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Executed Firestore Rules Test Suite for Stage 0A (`users/{userId}/meta/settings`)
 *
 * Parses the actual `/firestore.rules` file from disk, compiles its rule functions
 * and `match /meta/settings` expressions into an AST, and evaluates them against
 * an in-memory Firestore document store + request context (`request.auth`,
 * `request.time`, `request.resource.data`, `resource.data`, `exists()`, `get()`,
 * `.keys().hasAll()`, `.keys().hasOnly()`, `.diff().affectedKeys().hasOnly()`,
 * type checks `is int/number/string/bool/map/timestamp`, `.matches()`, `.size()`, `in`).
 */

// ---------------------------------------------------------------------------
// Minimal, faithful Firestore Rules runtime types
// ---------------------------------------------------------------------------

class RulesTimestamp {
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
}

class RulesInt {
  readonly value: number;
  constructor(value: number) {
    if (!Number.isInteger(value)) {
      throw new Error(`RulesInt requires an integer, got ${value}`);
    }
    this.value = value;
  }
}

class RulesFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

const intVal = (n: number) => new RulesInt(n);
const floatVal = (n: number) => new RulesFloat(n);

function toJsNumber(v: unknown): number {
  if (v instanceof RulesInt || v instanceof RulesFloat) return v.value;
  if (typeof v === 'number') return v;
  throw new Error(`Expected number, got ${typeof v}`);
}

function isPlainMap(v: unknown): v is Record<string, unknown> {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    !(v instanceof RulesTimestamp) &&
    !(v instanceof RulesInt) &&
    !(v instanceof RulesFloat)
  );
}

function rulesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof RulesTimestamp && b instanceof RulesTimestamp) return a.ms === b.ms;
  if (
    (a instanceof RulesInt || a instanceof RulesFloat || typeof a === 'number') &&
    (b instanceof RulesInt || b instanceof RulesFloat || typeof b === 'number')
  ) {
    return toJsNumber(a) === toJsNumber(b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => rulesEqual(item, b[idx]));
  }
  if (isPlainMap(a) && isPlainMap(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && rulesEqual(a[k], b[k]));
  }
  return false;
}

class RulesSet {
  readonly items: Set<string>;
  constructor(items: Iterable<string>) {
    this.items = new Set(items);
  }
  hasAll(required: unknown[]): boolean {
    return required.every((k) => this.items.has(String(k)));
  }
  hasOnly(allowed: unknown[]): boolean {
    const allowedSet = new Set(allowed.map((k) => String(k)));
    for (const k of this.items) {
      if (!allowedSet.has(k)) return false;
    }
    return true;
  }
}

class RulesMapDiff {
  private readonly affected: RulesSet;
  constructor(after: Record<string, unknown>, before: Record<string, unknown>) {
    const keys = new Set<string>([...Object.keys(after), ...Object.keys(before)]);
    const changed: string[] = [];
    for (const k of keys) {
      const inAfter = k in after;
      const inBefore = k in before;
      if (inAfter !== inBefore || !rulesEqual(after[k], before[k])) {
        changed.push(k);
      }
    }
    this.affected = new RulesSet(changed);
  }
  affectedKeys(): RulesSet {
    return this.affected;
  }
}

// ---------------------------------------------------------------------------
// Lexer & recursive-descent AST parser for Firestore Rules expressions
// ---------------------------------------------------------------------------

type TokenType =
  | 'ident'
  | 'string'
  | 'number'
  | 'path'
  | 'op'
  | 'punct'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
}

function stripLineComments(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      let inSingle = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'" && line[i - 1] !== '\\') {
          inSingle = !inSingle;
        } else if (!inSingle && ch === '/' && line[i + 1] === '/') {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

function tokenizeExpr(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = expr.length;

  while (i < len) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Firestore path literal: /databases/$(database)/documents/...
    if (ch === '/' && expr.slice(i, i + 11) === '/databases/') {
      let end = i;
      let parenDepth = 0;
      while (end < len) {
        const c = expr[end];
        if (c === '(') parenDepth++;
        else if (c === ')') {
          if (parenDepth === 0) break;
          parenDepth--;
        } else if (parenDepth === 0 && /[\s,;\]}]/.test(c)) {
          break;
        }
        end++;
      }
      tokens.push({ type: 'path', value: expr.slice(i, end) });
      i = end;
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      let str = '';
      i++;
      while (i < len && expr[i] !== "'") {
        if (expr[i] === '\\' && i + 1 < len) {
          str += expr[i + 1];
          i += 2;
        } else {
          str += expr[i];
          i++;
        }
      }
      i++; // closing quote
      tokens.push({ type: 'string', value: str });
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      let end = i;
      while (end < len && /[0-9.]/.test(expr[end])) end++;
      tokens.push({ type: 'number', value: expr.slice(i, end) });
      i = end;
      continue;
    }

    // Multi-char operators
    const two = expr.slice(i, i + 2);
    if (['&&', '||', '==', '!=', '>=', '<='].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }

    if (['!', '>', '<'].includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    if (['(', ')', '[', ']', ',', '.'].includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i++;
      continue;
    }

    // Identifier / keyword
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i;
      while (end < len && /[a-zA-Z0-9_]/.test(expr[end])) end++;
      tokens.push({ type: 'ident', value: expr.slice(i, end) });
      i = end;
      continue;
    }

    throw new Error(`Unexpected token character '${ch}' in expression: ${expr.slice(i, i + 30)}`);
  }

  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

type ExprNode =
  | { kind: 'lit'; value: unknown }
  | { kind: 'ident'; name: string }
  | { kind: 'path'; raw: string }
  | { kind: 'array'; items: ExprNode[] }
  | { kind: 'unary'; op: '!'; arg: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'is'; left: ExprNode; typeName: string }
  | { kind: 'member'; obj: ExprNode; prop: string }
  | { kind: 'index'; obj: ExprNode; index: ExprNode }
  | { kind: 'call'; callee: ExprNode; args: ExprNode[] };

function parseExpression(src: string): ExprNode {
  const tokens = tokenizeExpr(src);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = (expectedValue?: string): Token => {
    const tok = tokens[pos];
    if (expectedValue !== undefined && tok.value !== expectedValue) {
      throw new Error(`Expected '${expectedValue}', got '${tok.value}' in: ${src}`);
    }
    pos++;
    return tok;
  };

  function parseOr(): ExprNode {
    let left = parseAnd();
    while (peek().type === 'op' && peek().value === '||') {
      consume('||');
      left = { kind: 'binary', op: '||', left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd(): ExprNode {
    let left = parseEquality();
    while (peek().type === 'op' && peek().value === '&&') {
      consume('&&');
      left = { kind: 'binary', op: '&&', left, right: parseEquality() };
    }
    return left;
  }

  function parseEquality(): ExprNode {
    let left = parseRelational();
    while (peek().type === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume().value;
      left = { kind: 'binary', op, left, right: parseRelational() };
    }
    return left;
  }

  function parseRelational(): ExprNode {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok.type === 'op' && ['>=', '<=', '>', '<'].includes(tok.value)) {
        const op = consume().value;
        left = { kind: 'binary', op, left, right: parseUnary() };
      } else if (tok.type === 'ident' && tok.value === 'in') {
        consume('in');
        left = { kind: 'binary', op: 'in', left, right: parseUnary() };
      } else if (tok.type === 'ident' && tok.value === 'is') {
        consume('is');
        const typeTok = consume();
        left = { kind: 'is', left, typeName: typeTok.value };
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): ExprNode {
    if (peek().type === 'op' && peek().value === '!') {
      consume('!');
      return { kind: 'unary', op: '!', arg: parseUnary() };
    }
    return parsePostfix();
  }

  function parsePostfix(): ExprNode {
    let node = parsePrimary();
    while (true) {
      if (peek().type === 'punct' && peek().value === '.') {
        consume('.');
        const prop = consume().value;
        node = { kind: 'member', obj: node, prop };
      } else if (peek().type === 'punct' && peek().value === '[') {
        consume('[');
        const index = parseOr();
        consume(']');
        node = { kind: 'index', obj: node, index };
      } else if (peek().type === 'punct' && peek().value === '(') {
        consume('(');
        const args: ExprNode[] = [];
        if (!(peek().type === 'punct' && peek().value === ')')) {
          args.push(parseOr());
          while (peek().type === 'punct' && peek().value === ',') {
            consume(',');
            args.push(parseOr());
          }
        }
        consume(')');
        node = { kind: 'call', callee: node, args };
      } else {
        break;
      }
    }
    return node;
  }

  function parsePrimary(): ExprNode {
    const tok = peek();
    if (tok.type === 'punct' && tok.value === '(') {
      consume('(');
      const inner = parseOr();
      consume(')');
      return inner;
    }
    if (tok.type === 'punct' && tok.value === '[') {
      consume('[');
      const items: ExprNode[] = [];
      if (!(peek().type === 'punct' && peek().value === ']')) {
        items.push(parseOr());
        while (peek().type === 'punct' && peek().value === ',') {
          consume(',');
          if (peek().type === 'punct' && peek().value === ']') break;
          items.push(parseOr());
        }
      }
      consume(']');
      return { kind: 'array', items };
    }
    if (tok.type === 'string') {
      consume();
      return { kind: 'lit', value: tok.value };
    }
    if (tok.type === 'number') {
      consume();
      const raw = tok.value;
      return {
        kind: 'lit',
        value: raw.includes('.') ? floatVal(Number(raw)) : intVal(Number(raw)),
      };
    }
    if (tok.type === 'path') {
      consume();
      return { kind: 'path', raw: tok.value };
    }
    if (tok.type === 'ident') {
      consume();
      if (tok.value === 'true') return { kind: 'lit', value: true };
      if (tok.value === 'false') return { kind: 'lit', value: false };
      if (tok.value === 'null') return { kind: 'lit', value: null };
      return { kind: 'ident', name: tok.value };
    }
    throw new Error(`Unexpected token '${tok.value}' (${tok.type}) in: ${src}`);
  }

  const ast = parseOr();
  if (peek().type !== 'eof') {
    throw new Error(`Trailing token '${peek().value}' in expression: ${src}`);
  }
  return ast;
}

// ---------------------------------------------------------------------------
// Extract functions and `match /meta/settings` rules from actual firestore.rules
// ---------------------------------------------------------------------------

interface ParsedFunction {
  params: string[];
  body: ExprNode;
}

type RuleOp = 'get' | 'list' | 'create' | 'update' | 'delete';

interface CompiledRuleset {
  functions: Map<string, ParsedFunction>;
  settingsRules: Record<RuleOp, ExprNode>;
}

function loadAndCompileFirestoreRules(): { raw: string; compiled: CompiledRuleset } {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const raw = fs.readFileSync(rulesPath, 'utf8');
  const clean = stripLineComments(raw);

  // Extract all `function foo(a, b) { return <expr>; }` definitions
  const functions = new Map<string, ParsedFunction>();
  const fnRegex = /function\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)\s*\{\s*return\s+([\s\S]*?);\s*\}/g;
  let match: RegExpExecArray | null;
  while ((match = fnRegex.exec(clean)) !== null) {
    const name = match[1];
    const params = match[2]
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const body = parseExpression(match[3].trim());
    functions.set(name, { params, body });
  }

  // Extract `match /meta/settings { ... }` block
  const settingsBlockMatch = clean.match(/match\s+\/meta\/settings\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(settingsBlockMatch, 'match /meta/settings block must exist in firestore.rules');
  const settingsBlock = settingsBlockMatch[1];

  const ops: RuleOp[] = ['get', 'list', 'create', 'update', 'delete'];
  const settingsRules = {} as Record<RuleOp, ExprNode>;

  for (const op of ops) {
    const opMatch = settingsBlock.match(new RegExp(`allow\\s+${op}\\s*:\\s*if\\s+([\\s\\S]*?);`));
    assert.ok(opMatch, `allow ${op} clause must exist in match /meta/settings`);
    settingsRules[op] = parseExpression(opMatch[1].trim());
  }

  return { raw, compiled: { functions, settingsRules } };
}

// ---------------------------------------------------------------------------
// Evaluator against an in-memory Firestore DB
// ---------------------------------------------------------------------------

interface AuthContext {
  uid: string;
  token: {
    email?: string;
    email_verified?: boolean;
  };
}

interface EvalContext {
  database: string;
  docs: Map<string, Record<string, unknown>>;
  request: {
    auth: AuthContext | null;
    time: RulesTimestamp;
    resource: { data: Record<string, unknown> } | null;
  };
  resource: { data: Record<string, unknown> } | null;
}

function evaluateNode(
  node: ExprNode,
  env: Record<string, unknown>,
  ctx: EvalContext,
  fns: Map<string, ParsedFunction>
): unknown {
  switch (node.kind) {
    case 'lit':
      return node.value;

    case 'ident':
      if (node.name === 'request') return ctx.request;
      if (node.name === 'resource') return ctx.resource;
      if (node.name === 'database') return ctx.database;
      if (node.name in env) return env[node.name];
      throw new Error(`Unbound identifier '${node.name}'`);

    case 'path': {
      // Interpolate $(expr) segments in Firestore path
      return node.raw.replace(/\$\(([^)]+)\)/g, (_m, innerExpr) => {
        const val = evaluateNode(parseExpression(innerExpr), env, ctx, fns);
        return String(val);
      });
    }

    case 'array':
      return node.items.map((item) => evaluateNode(item, env, ctx, fns));

    case 'unary':
      return !Boolean(evaluateNode(node.arg, env, ctx, fns));

    case 'binary': {
      if (node.op === '&&') {
        return Boolean(evaluateNode(node.left, env, ctx, fns)) &&
          Boolean(evaluateNode(node.right, env, ctx, fns));
      }
      if (node.op === '||') {
        return Boolean(evaluateNode(node.left, env, ctx, fns)) ||
          Boolean(evaluateNode(node.right, env, ctx, fns));
      }
      const left = evaluateNode(node.left, env, ctx, fns);
      const right = evaluateNode(node.right, env, ctx, fns);
      switch (node.op) {
        case '==':
          return rulesEqual(left, right);
        case '!=':
          return !rulesEqual(left, right);
        case '>=':
          return toJsNumber(left) >= toJsNumber(right);
        case '<=':
          return toJsNumber(left) <= toJsNumber(right);
        case '>':
          return toJsNumber(left) > toJsNumber(right);
        case '<':
          return toJsNumber(left) < toJsNumber(right);
        case 'in':
          if (Array.isArray(right)) {
            return right.some((el) => rulesEqual(left, el));
          }
          if (isPlainMap(right)) {
            return String(left) in right;
          }
          return false;
        default:
          throw new Error(`Unknown binary op ${node.op}`);
      }
    }

    case 'is': {
      const val = evaluateNode(node.left, env, ctx, fns);
      switch (node.typeName) {
        case 'string':
          return typeof val === 'string';
        case 'bool':
          return typeof val === 'boolean';
        case 'int':
          return val instanceof RulesInt;
        case 'number':
          return val instanceof RulesInt || val instanceof RulesFloat || typeof val === 'number';
        case 'map':
          return isPlainMap(val);
        case 'timestamp':
          return val instanceof RulesTimestamp;
        default:
          throw new Error(`Unsupported type check 'is ${node.typeName}'`);
      }
    }

    case 'member': {
      const obj = evaluateNode(node.obj, env, ctx, fns);
      if (obj === null || obj === undefined) {
        throw new Error(`Cannot access property '${node.prop}' of ${obj}`);
      }
      return (obj as Record<string, unknown>)[node.prop];
    }

    case 'index': {
      const obj = evaluateNode(node.obj, env, ctx, fns) as Record<string, unknown>;
      const key = String(evaluateNode(node.index, env, ctx, fns));
      return obj[key];
    }

    case 'call': {
      // Built-in global functions: exists(path), get(path)
      if (node.callee.kind === 'ident') {
        const fnName = node.callee.name;
        if (fnName === 'exists') {
          const docPath = String(evaluateNode(node.args[0], env, ctx, fns));
          return ctx.docs.has(docPath);
        }
        if (fnName === 'get') {
          const docPath = String(evaluateNode(node.args[0], env, ctx, fns));
          const doc = ctx.docs.get(docPath);
          if (!doc) {
            throw new Error(`Document not found at ${docPath}`);
          }
          return { data: doc };
        }
        const customFn = fns.get(fnName);
        if (!customFn) {
          throw new Error(`Unknown rule function '${fnName}'`);
        }
        const nextEnv: Record<string, unknown> = { ...env };
        customFn.params.forEach((param, idx) => {
          nextEnv[param] = evaluateNode(node.args[idx], env, ctx, fns);
        });
        return evaluateNode(customFn.body, nextEnv, ctx, fns);
      }

      // Method calls on strings, maps, RulesSet, RulesMapDiff
      if (node.callee.kind === 'member') {
        const target = evaluateNode(node.callee.obj, env, ctx, fns);
        const method = node.callee.prop;
        const args = node.args.map((a) => evaluateNode(a, env, ctx, fns));

        if (typeof target === 'string') {
          if (method === 'size') return intVal(target.length);
          if (method === 'matches') {
            const pattern = String(args[0]);
            // Firestore RE2 matches() anchors the whole string
            return new RegExp(`^(?:${pattern})$`).test(target);
          }
        }
        if (target instanceof RulesSet) {
          if (method === 'hasAll') return target.hasAll(args[0] as unknown[]);
          if (method === 'hasOnly') return target.hasOnly(args[0] as unknown[]);
        }
        if (target instanceof RulesMapDiff) {
          if (method === 'affectedKeys') return target.affectedKeys();
        }
        if (isPlainMap(target)) {
          if (method === 'keys') return new RulesSet(Object.keys(target));
          if (method === 'size') return intVal(Object.keys(target).length);
          if (method === 'diff') return new RulesMapDiff(target, args[0] as Record<string, unknown>);
        }
        throw new Error(`Unsupported method '${method}' on target`);
      }

      throw new Error('Unsupported call expression');
    }
  }
}

function evaluateSettingsRule(
  compiled: CompiledRuleset,
  op: RuleOp,
  params: {
    userId: string;
    auth: AuthContext | null;
    docs: Map<string, Record<string, unknown>>;
    now: RulesTimestamp;
    existingData?: Record<string, unknown> | null;
    incomingData?: Record<string, unknown> | null;
  }
): boolean {
  const ctx: EvalContext = {
    database: '(default)',
    docs: params.docs,
    request: {
      auth: params.auth,
      time: params.now,
      resource: params.incomingData ? { data: params.incomingData } : null,
    },
    resource: params.existingData ? { data: params.existingData } : null,
  };
  try {
    return Boolean(
      evaluateNode(compiled.settingsRules[op], { userId: params.userId }, ctx, compiled.functions)
    );
  } catch {
    // In Firestore Security Rules, runtime evaluation errors fail closed (deny).
    return false;
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const { raw: RULES_SOURCE, compiled: COMPILED_RULES } = loadAndCompileFirestoreRules();

const OWNER_ID = 'owner_uid_1';
const CO_OWNER_ID = 'coowner_uid_2';
const ASSISTANT_ID = 'assistant_uid_3';
const REVOKED_ID = 'revoked_uid_4';
const OUTSIDER_ID = 'outsider_uid_5';

const OWNER_AUTH: AuthContext = {
  uid: OWNER_ID,
  token: { email: 'owner@example.com', email_verified: true },
};
const UNVERIFIED_OWNER_AUTH: AuthContext = {
  uid: OWNER_ID,
  token: { email: 'owner@example.com', email_verified: false },
};
const CO_OWNER_AUTH: AuthContext = {
  uid: CO_OWNER_ID,
  token: { email: 'coowner@example.com', email_verified: true },
};
const ASSISTANT_AUTH: AuthContext = {
  uid: ASSISTANT_ID,
  token: { email: 'assistant@example.com', email_verified: true },
};
const REVOKED_AUTH: AuthContext = {
  uid: REVOKED_ID,
  token: { email: 'revoked@example.com', email_verified: true },
};
const OUTSIDER_AUTH: AuthContext = {
  uid: OUTSIDER_ID,
  token: { email: 'outsider@example.com', email_verified: true },
};

function createWorkspaceStore(): Map<string, Record<string, unknown>> {
  const docs = new Map<string, Record<string, unknown>>();
  docs.set(`/databases/(default)/documents/users/${OWNER_ID}`, {
    ownerId: OWNER_ID,
    schema: 'cardpax_catalog_v1',
  });
  docs.set(`/databases/(default)/documents/users/${OWNER_ID}/members/${CO_OWNER_ID}`, {
    ownerId: OWNER_ID,
    memberUid: CO_OWNER_ID,
    role: 'co_owner',
    status: 'active',
  });
  docs.set(`/databases/(default)/documents/users/${OWNER_ID}/members/${ASSISTANT_ID}`, {
    ownerId: OWNER_ID,
    memberUid: ASSISTANT_ID,
    role: 'assistant',
    status: 'active',
  });
  docs.set(`/databases/(default)/documents/users/${OWNER_ID}/members/${REVOKED_ID}`, {
    ownerId: OWNER_ID,
    memberUid: REVOKED_ID,
    role: 'assistant',
    status: 'revoked',
  });
  return docs;
}

function makeValidFullSettings(now: RulesTimestamp, createdAt = now): Record<string, unknown> {
  return {
    ownerId: OWNER_ID,
    settingsVersion: intVal(1),
    tableViewEnabled: true,
    floorPriceRule: {
      enabled: true,
      basis: 'asking',
      percent: intVal(85),
      rounding: 'nearest_dollar',
    },
    tradeInSettings: {
      tradeMode: 'cash',
      cashPct: intVal(70),
      creditPct: intVal(80),
    },
    pricingRules: {
      askingMultiplierPct: intVal(100),
      roundingMode: 'nearest_dollar',
      enableMarginGuardrail: false,
      minMarginPct: intVal(20),
      reprintMinDollar: floatVal(1.0),
      reprintMinPct: intVal(10),
    },
    createdAt,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('rules regression guard: existing meta/workspace rules remain intact and strictly scoped', () => {
  const workspaceMetaMatch = RULES_SOURCE.match(/match\s+\/meta\/\{metaId\}\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(workspaceMetaMatch, 'existing match /meta/{metaId} block must remain intact');
  const block = workspaceMetaMatch[1];

  assert.ok(block.includes("metaId == 'workspace'"), 'meta/{metaId} must stay locked to workspace');
  assert.ok(block.includes('hasOwnerPrivilege(userId)'), 'Tier 1 owner/co_owner rule preserved');
  assert.ok(block.includes('isActiveMember(userId)'), 'Tier 2 assistant rule preserved');
  assert.ok(block.includes('allow list: if false;'), 'meta/workspace list remains denied');
  assert.ok(block.includes('allow delete: if false;'), 'meta/workspace delete remains denied');
});

test('Owner (verified): allowed get, valid create (minimal & full), and partial update; denied list & delete', () => {
  const docs = createWorkspaceStore();
  const t1 = new RulesTimestamp(1_700_000_000_000);
  const t2 = new RulesTimestamp(1_700_000_060_000);

  // Get allowed
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'get', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t1,
    }),
    true
  );

  // List & Delete denied even for owner
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'list', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t1,
    }),
    false
  );
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'delete', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t1,
    }),
    false
  );

  // Minimal create (only tableViewEnabled set alongside required metadata)
  const minimalCreate = {
    ownerId: OWNER_ID,
    settingsVersion: intVal(1),
    tableViewEnabled: true,
    createdAt: t1,
    updatedAt: t1,
  };
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'create', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t1,
      incomingData: minimalCreate,
    }),
    true
  );

  // Full create with all 4 settings groups valid
  const fullExisting = makeValidFullSettings(t1);
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'create', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t1,
      incomingData: fullExisting,
    }),
    true
  );

  // Partial update: changing ONLY tableViewEnabled + updatedAt preserves untouched settings
  const afterToggle = {
    ...fullExisting,
    tableViewEnabled: false,
    updatedAt: t2,
  };
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'update', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t2,
      existingData: fullExisting,
      incomingData: afterToggle,
    }),
    true
  );
});

test('Owner invalid payloads are denied (types, ranges, enums, shadow keys, immutability, timestamps, orphan)', () => {
  const docs = createWorkspaceStore();
  const t1 = new RulesTimestamp(1_700_000_000_000);
  const t2 = new RulesTimestamp(1_700_000_060_000);
  const valid = makeValidFullSettings(t1);

  const assertCreateDenied = (
    label: string,
    payload: Record<string, unknown>,
    opts?: { auth?: AuthContext; store?: Map<string, Record<string, unknown>> }
  ) => {
    const allowed = evaluateSettingsRule(COMPILED_RULES, 'create', {
      userId: OWNER_ID,
      auth: opts?.auth ?? OWNER_AUTH,
      docs: opts?.store ?? docs,
      now: t1,
      incomingData: payload,
    });
    assert.equal(allowed, false, `Expected create to be DENIED for: ${label}`);
  };

  // Unverified email
  assertCreateDenied('unverified email', valid, { auth: UNVERIFIED_OWNER_AUTH });

  // Orphaned create when users/{ownerId} does not exist
  assertCreateDenied('missing parent workspace doc', valid, { store: new Map() });

  // Mismatched ownerId
  assertCreateDenied('mismatched ownerId', { ...valid, ownerId: 'other_owner' });

  // Shadow root key
  assertCreateDenied('shadow root key', { ...valid, isAdmin: true });

  // settingsVersion bounds & type
  assertCreateDenied('settingsVersion = 0', { ...valid, settingsVersion: intVal(0) });
  assertCreateDenied('settingsVersion = 101', { ...valid, settingsVersion: intVal(101) });
  assertCreateDenied('settingsVersion float', { ...valid, settingsVersion: floatVal(1.5) });

  // tableViewEnabled wrong type
  assertCreateDenied('tableViewEnabled string', { ...valid, tableViewEnabled: 'true' });

  // floorPriceRule validation
  assertCreateDenied('floorPriceRule percent non-int float', {
    ...valid,
    floorPriceRule: { ...(valid.floorPriceRule as Record<string, unknown>), percent: floatVal(85.5) },
  });
  assertCreateDenied('floorPriceRule percent = 0', {
    ...valid,
    floorPriceRule: { ...(valid.floorPriceRule as Record<string, unknown>), percent: intVal(0) },
  });
  assertCreateDenied('floorPriceRule percent = 101', {
    ...valid,
    floorPriceRule: { ...(valid.floorPriceRule as Record<string, unknown>), percent: intVal(101) },
  });
  assertCreateDenied('floorPriceRule basis = cost_basis', {
    ...valid,
    floorPriceRule: { ...(valid.floorPriceRule as Record<string, unknown>), basis: 'cost_basis' },
  });
  assertCreateDenied('floorPriceRule invalid rounding', {
    ...valid,
    floorPriceRule: { ...(valid.floorPriceRule as Record<string, unknown>), rounding: 'floor_dollar' },
  });
  assertCreateDenied('floorPriceRule shadow nested key', {
    ...valid,
    floorPriceRule: { ...(valid.floorPriceRule as Record<string, unknown>), extra: 1 },
  });
  assertCreateDenied('floorPriceRule missing required key', {
    ...valid,
    floorPriceRule: { enabled: true, basis: 'asking', percent: intVal(85) },
  });

  // tradeInSettings validation
  assertCreateDenied('tradeInSettings invalid tradeMode', {
    ...valid,
    tradeInSettings: { ...(valid.tradeInSettings as Record<string, unknown>), tradeMode: 'wire' },
  });
  assertCreateDenied('tradeInSettings cashPct > 100', {
    ...valid,
    tradeInSettings: { ...(valid.tradeInSettings as Record<string, unknown>), cashPct: intVal(101) },
  });
  assertCreateDenied('tradeInSettings cashPct float', {
    ...valid,
    tradeInSettings: { ...(valid.tradeInSettings as Record<string, unknown>), cashPct: floatVal(70.5) },
  });
  assertCreateDenied('tradeInSettings shadow nested key', {
    ...valid,
    tradeInSettings: { ...(valid.tradeInSettings as Record<string, unknown>), bonus: intVal(5) },
  });

  // pricingRules validation
  assertCreateDenied('pricingRules askingMultiplierPct < 50', {
    ...valid,
    pricingRules: {
      ...(valid.pricingRules as Record<string, unknown>),
      askingMultiplierPct: intVal(49),
    },
  });
  assertCreateDenied('pricingRules reprintMinDollar < 0.25', {
    ...valid,
    pricingRules: {
      ...(valid.pricingRules as Record<string, unknown>),
      reprintMinDollar: floatVal(0.1),
    },
  });
  assertCreateDenied('pricingRules invalid roundingMode', {
    ...valid,
    pricingRules: {
      ...(valid.pricingRules as Record<string, unknown>),
      roundingMode: 'bankers',
    },
  });
  assertCreateDenied('pricingRules shadow nested key', {
    ...valid,
    pricingRules: {
      ...(valid.pricingRules as Record<string, unknown>),
      secretFee: intVal(2),
    },
  });

  // Client-forged timestamps on create
  assertCreateDenied('forged createdAt != request.time', {
    ...valid,
    createdAt: new RulesTimestamp(t1.ms - 5000),
  });
  assertCreateDenied('forged updatedAt != request.time', {
    ...valid,
    updatedAt: new RulesTimestamp(t1.ms - 5000),
  });

  // Immutable fields on update
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'update', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t2,
      existingData: valid,
      incomingData: { ...valid, createdAt: t2, updatedAt: t2 },
    }),
    false,
    'Mutating createdAt on update must be DENIED'
  );
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'update', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t2,
      existingData: valid,
      incomingData: { ...valid, ownerId: CO_OWNER_ID, updatedAt: t2 },
    }),
    false,
    'Mutating ownerId on update must be DENIED'
  );
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'update', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t2,
      existingData: valid,
      incomingData: { ...valid, tableViewEnabled: false, updatedAt: t1 },
    }),
    false,
    'Update with updatedAt != request.time must be DENIED'
  );
  assert.equal(
    evaluateSettingsRule(COMPILED_RULES, 'update', {
      userId: OWNER_ID,
      auth: OWNER_AUTH,
      docs,
      now: t1,
      existingData: null,
      incomingData: { tableViewEnabled: true, updatedAt: t1 },
    }),
    false,
    'Update against a non-existent settings doc must be DENIED (getDoc-first create required)'
  );
});

test('Co-Owner and Assistant: allowed get; denied create, update, delete, list', () => {
  const docs = createWorkspaceStore();
  const t1 = new RulesTimestamp(1_700_000_000_000);
  const t2 = new RulesTimestamp(1_700_000_060_000);
  const existing = makeValidFullSettings(t1);
  const next = { ...existing, tableViewEnabled: false, updatedAt: t2 };

  for (const [label, auth] of [
    ['co_owner', CO_OWNER_AUTH],
    ['assistant', ASSISTANT_AUTH],
  ] as const) {
    assert.equal(
      evaluateSettingsRule(COMPILED_RULES, 'get', { userId: OWNER_ID, auth, docs, now: t1 }),
      true,
      `${label} must be ALLOWED to get meta/settings`
    );
    assert.equal(
      evaluateSettingsRule(COMPILED_RULES, 'list', { userId: OWNER_ID, auth, docs, now: t1 }),
      false,
      `${label} must be DENIED list on meta/settings`
    );
    assert.equal(
      evaluateSettingsRule(COMPILED_RULES, 'create', {
        userId: OWNER_ID,
        auth,
        docs,
        now: t1,
        incomingData: existing,
      }),
      false,
      `${label} must be DENIED create on meta/settings`
    );
    assert.equal(
      evaluateSettingsRule(COMPILED_RULES, 'update', {
        userId: OWNER_ID,
        auth,
        docs,
        now: t2,
        existingData: existing,
        incomingData: next,
      }),
      false,
      `${label} must be DENIED update on meta/settings`
    );
    assert.equal(
      evaluateSettingsRule(COMPILED_RULES, 'delete', {
        userId: OWNER_ID,
        auth,
        docs,
        now: t2,
        existingData: existing,
      }),
      false,
      `${label} must be DENIED delete on meta/settings`
    );
  }
});

test('Outsider, unauthenticated, revoked member, and removed member: denied all operations', () => {
  const docs = createWorkspaceStore();
  const t1 = new RulesTimestamp(1_700_000_000_000);
  const t2 = new RulesTimestamp(1_700_000_060_000);
  const existing = makeValidFullSettings(t1);
  const next = { ...existing, tableViewEnabled: false, updatedAt: t2 };

  // Simulate a member whose doc was deleted after removal
  const docsAfterRemoval = createWorkspaceStore();
  docsAfterRemoval.delete(`/databases/(default)/documents/users/${OWNER_ID}/members/${ASSISTANT_ID}`);

  const deniedPrincipals: Array<{
    label: string;
    auth: AuthContext | null;
    store: Map<string, Record<string, unknown>>;
  }> = [
    { label: 'unauthenticated', auth: null, store: docs },
    { label: 'outsider', auth: OUTSIDER_AUTH, store: docs },
    { label: 'revoked member (status=revoked)', auth: REVOKED_AUTH, store: docs },
    { label: 'removed member (member doc deleted)', auth: ASSISTANT_AUTH, store: docsAfterRemoval },
  ];

  const ops: RuleOp[] = ['get', 'list', 'create', 'update', 'delete'];
  for (const principal of deniedPrincipals) {
    for (const op of ops) {
      assert.equal(
        evaluateSettingsRule(COMPILED_RULES, op, {
          userId: OWNER_ID,
          auth: principal.auth,
          docs: principal.store,
          now: op === 'update' ? t2 : t1,
          existingData: existing,
          incomingData: op === 'update' ? next : existing,
        }),
        false,
        `${principal.label} must be DENIED ${op} on meta/settings`
      );
    }
  }
});
