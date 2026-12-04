/**
 * JSON-Schema sanitizer for cross-provider MCP compatibility
 * (DeepSeek, OpenAI, Anthropic, Gemini).
 *
 * Fixes known real-world MCP schema breakage:
 *  1) Lone-surrogate regex patterns like "^[^\uD800-\uDFFF]*$" emitted by
 *     rea-agents (causes DeepSeek API 400 Invalid Schema).
 *  2) JSON-Schema unions (anyOf/oneOf with null, array-valued `type`) emitted
 *     by FastMCP/Pydantic servers.
 *  3) Unsupported/noisy keywords ($schema, _meta, not, if/then/else, default:null).
 *  4) Missing top-level `type: "object"` / `properties: {}`.
 */

const TYPE_PREF = ['array', 'object', 'string', 'integer', 'number', 'boolean'];
const UNION_KEYS = new Set(['anyOf', 'oneOf']);
const DROP_KEYS = new Set(['not', 'patternProperties', 'dependentSchemas', 'if', 'then', 'else']);
const SURROGATE_PATTERN = /\\u[dD][89a-fA-F][0-9a-fA-F]{2}|[\uD800-\uDFFF]/;

function pickBranch(branches) {
  const list = Array.isArray(branches) ? branches : [];
  const live = list.filter((b) => b && typeof b === 'object' && b.type !== 'null');
  if (live.length === 0) return { type: 'object' };
  if (live.length === 1) return live[0];
  for (const t of TYPE_PREF) {
    const hit = live.find((b) => b.type === t);
    if (hit) return hit;
  }
  return live[0];
}

function coerceType(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const live = value.filter((t) => t !== 'null');
    if (live.length === 0) return 'object';
    if (live.length === 1) return live[0];
    for (const t of TYPE_PREF) if (live.includes(t)) return t;
    return live[0];
  }
  return value;
}

export function sanitizeSchema(node, options = {}) {
  const flatten = options.flattenUnions !== false;
  const stripSurrogate = options.stripSurrogatePatterns !== false;

  function rewrite(cur) {
    if (Array.isArray(cur)) return cur.map(rewrite);
    if (!cur || typeof cur !== 'object') return cur;

    const out = {};
    for (const [key, value] of Object.entries(cur)) {
      if (key === '$schema') continue;
      if (key === 'pattern' && typeof value === 'string') {
        if (stripSurrogate && SURROGATE_PATTERN.test(value)) continue;
        out.pattern = value;
        continue;
      }
      if (UNION_KEYS.has(key)) {
        if (flatten) {
          const chosen = rewrite(pickBranch(value));
          if (chosen && typeof chosen === 'object') {
            for (const [ck, cv] of Object.entries(chosen)) {
              if (!(ck in out)) out[ck] = cv;
            }
          }
        } else {
          out[key] = Array.isArray(value) ? value.map(rewrite) : value;
        }
        continue;
      }
      if (flatten && key === 'allOf') {
        for (const part of Array.isArray(value) ? value : []) {
          const flat = rewrite(part);
          if (flat && typeof flat === 'object') {
            for (const [ck, cv] of Object.entries(flat)) out[ck] = cv;
          }
        }
        continue;
      }
      if (flatten && DROP_KEYS.has(key)) continue;
      if (flatten && key === 'default' && value === null) continue;
      if (flatten && key === 'type') {
        out.type = coerceType(value);
        continue;
      }
      if (key === 'properties' && value && typeof value === 'object') {
        out.properties = {};
        for (const [pname, pschema] of Object.entries(value)) {
          out.properties[pname] = rewrite(pschema);
        }
        continue;
      }
      if (key === 'items' || key === 'additionalProperties' || key === 'propertyNames') {
        out[key] = value && typeof value === 'object' ? rewrite(value) : value;
        continue;
      }
      out[key] = value && typeof value === 'object' ? rewrite(value) : value;
    }

    if (!out.type && out.properties) out.type = 'object';
    if (out.type === 'array' && !out.items) out.items = {};
    return out;
  }

  const sanitized = rewrite(node && typeof node === 'object' ? node : { type: 'object', properties: {} });
  if (!sanitized.type) sanitized.type = 'object';
  if (sanitized.type === 'object' && !sanitized.properties) sanitized.properties = {};
  return sanitized;
}

export function sanitizeToolDefinition(tool, options = {}) {
  const maxDesc = options.maxDescriptionChars || 0;
  let description = typeof tool.description === 'string' ? tool.description.trim() : '';
  if (maxDesc > 0 && description.length > maxDesc) {
    description = description.slice(0, maxDesc - 1) + '…';
  }
  const clean = {
    name: tool.name,
    description,
    inputSchema: sanitizeSchema(tool.inputSchema, options),
  };
  if (tool.title && typeof tool.title === 'string') clean.title = tool.title;
  return clean;
}
