import { Hono } from "hono";
import { z } from "zod";
import { hasValidQaMutationCredential } from "../middleware/auth";
import {
  activeQaAiFault,
  allowsQaAiFault,
  clearQaAiFault,
  setQaAiFault,
} from "../qa/ai-faults";
import { readJsonBody } from "./body";

const FaultSchema = z.object({
  kind: z.enum([
    "openai_invalid_key",
    "openai_quota_exhausted",
    "openai_rate_limited",
    "openai_timeout",
    "openai_provider_unavailable",
    "ai_search_unavailable",
  ]),
  ttlSeconds: z.number().int().min(30).max(900).default(300),
}).strict();

async function guard(c: Parameters<typeof hasValidQaMutationCredential>[0]) {
  return allowsQaAiFault(c.env.ENVIRONMENT)
    && await hasValidQaMutationCredential(c);
}

export const qaRoutes = new Hono<{ Bindings: Env }>()
  .get("/ai-fault", async (c) => {
    if (!await guard(c)) return c.json({ error: "não encontrado" }, 404);
    return c.json({ fault: await activeQaAiFault(c.env) });
  })
  .put("/ai-fault", async (c) => {
    if (!await guard(c)) return c.json({ error: "não encontrado" }, 404);
    const raw = await readJsonBody(c, 2_048);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = FaultSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "dados inválidos" }, 400);
    return c.json({ fault: await setQaAiFault(c.env, body.data.kind, body.data.ttlSeconds) });
  })
  .delete("/ai-fault", async (c) => {
    if (!await guard(c)) return c.json({ error: "não encontrado" }, 404);
    await clearQaAiFault(c.env);
    return c.body(null, 204);
  });
