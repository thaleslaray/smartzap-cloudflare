type JsonRecord = Record<string, unknown>;

export type JsonSchemaIssue = {
  path: string;
  message: string;
};

const SUPPORTED = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "description",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
]);

function object(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function typeMatches(type: unknown, value: unknown): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return object(value) !== null;
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

function validateNode(
  schemaValue: unknown,
  value: unknown,
  path: string,
  issues: JsonSchemaIssue[],
): void {
  const schema = object(schemaValue);
  if (!schema) {
    issues.push({ path, message: "schema inválido" });
    return;
  }

  for (const key of Object.keys(schema))
    if (!SUPPORTED.has(key))
      issues.push({ path, message: `keyword não suportada: ${key}` });

  if (typeof schema.type !== "string" || !typeMatches(schema.type, value)) {
    issues.push({ path, message: `tipo esperado: ${String(schema.type)}` });
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((item) => sameJson(item, value)))
    issues.push({ path, message: "valor fora do enum" });
  if (Object.hasOwn(schema, "const") && !sameJson(schema.const, value))
    issues.push({ path, message: "valor diferente de const" });

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      issues.push({ path, message: "string menor que minLength" });
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      issues.push({ path, message: "string maior que maxLength" });
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum)
      issues.push({ path, message: "número menor que minimum" });
    if (typeof schema.maximum === "number" && value > schema.maximum)
      issues.push({ path, message: "número maior que maximum" });
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      issues.push({ path, message: "array menor que minItems" });
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      issues.push({ path, message: "array maior que maxItems" });
    if (schema.items)
      value.forEach((item, index) => validateNode(schema.items, item, `${path}[${index}]`, issues));
  }

  const valueObject = object(value);
  if (valueObject) {
    const properties = object(schema.properties) ?? {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [];
    for (const key of required)
      if (!Object.hasOwn(valueObject, key))
        issues.push({ path: `${path}.${key}`, message: "campo obrigatório ausente" });
    for (const [key, child] of Object.entries(valueObject)) {
      if (Object.hasOwn(properties, key))
        validateNode(properties[key], child, `${path}.${key}`, issues);
      else if (schema.additionalProperties === false)
        issues.push({ path: `${path}.${key}`, message: "propriedade adicional proibida" });
    }
  }
}

export function validateJsonSchema(
  schema: Record<string, unknown>,
  value: unknown,
): { ok: true } | { ok: false; issues: JsonSchemaIssue[] } {
  const issues: JsonSchemaIssue[] = [];
  validateNode(schema, value, "$", issues);
  return issues.length ? { ok: false, issues } : { ok: true };
}

export function assertStrictObjectSchema(schema: Record<string, unknown>): void {
  if (schema.type !== "object") throw new Error("schema precisa ter type=object");
  if (schema.additionalProperties !== false)
    throw new Error("schema estrito exige additionalProperties=false");
  const properties = object(schema.properties);
  if (!properties) throw new Error("schema estrito exige properties");
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (required.length !== Object.keys(properties).length)
    throw new Error("schema estrito exige todas as propriedades em required");
  const inspect = (nodeValue: unknown, path: string) => {
    const node = object(nodeValue);
    if (!node) throw new Error(`${path}: schema inválido`);
    for (const key of Object.keys(node))
      if (!SUPPORTED.has(key)) throw new Error(`${path}: keyword não suportada: ${key}`);
    if (node.type === "object") {
      const nested = object(node.properties) ?? {};
      if (node.additionalProperties !== false)
        throw new Error(`${path}: objeto exige additionalProperties=false`);
      const nestedRequired = Array.isArray(node.required) ? node.required : [];
      if (nestedRequired.length !== Object.keys(nested).length)
        throw new Error(`${path}: todas as propriedades precisam ser required`);
      for (const [key, child] of Object.entries(nested)) inspect(child, `${path}.${key}`);
    } else if (node.type === "array") inspect(node.items, `${path}[]`);
  };
  inspect(schema, "$schema");
}
