import { Hono, type Context } from "hono";
import { z } from "zod";
import { readJsonBody } from "./body";
import { AiDraftError, generateGroundedText } from "../ai/drafts";
import {
  homologationAiExecution,
  selectedAiExecution,
  type AiHomologationAttempt,
} from "../ai/selected-binding";
import { automationPolicyDecision } from "../ai/policy";
import { hasValidQaMutationCredential } from "../middleware/auth";
import { activeQaAiFault } from "../qa/ai-faults";
import {
  agentKnowledgeDocumentIds,
  extractKnowledgeSources,
  knowledgeIndexConfig,
  searchKnowledge,
} from "../knowledge/service";

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  instructions: z.string().trim().min(1).max(12_000),
  active: z.boolean().default(true),
  temperature: z.number().min(0).max(2).default(0.7),
  max_tokens: z.number().int().min(100).max(8192).default(1024),
  debounce_ms: z.number().int().min(0).max(30_000).default(5000),
  rag_similarity_threshold: z.number().min(0).max(1).default(0.5),
  rag_max_results: z.number().int().min(1).max(20).default(5),
  handoff_enabled: z.boolean().default(true),
  handoff_instructions: z.string().trim().max(4000).default(""),
}).strict();
const agentTestFields = {
  message: z.string().trim().min(2).max(2000).optional(),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string().trim().min(1).max(2000),
  }).strict()).min(1).max(20).optional(),
};
const exactlyOneConversationInput = (value: {
  message?: string;
  messages?: Array<{ role: "user" | "assistant"; text: string }>;
}) => Boolean(value.message) !== Boolean(value.messages);
const agentTestSchema = z.object(agentTestFields).strict().refine(
  exactlyOneConversationInput,
  { message: "informe message ou messages" },
);
const agentHomologationTestSchema = z.object({
  ...agentTestFields,
  modelKey: z.string().trim().min(1).max(200),
}).strict().refine(
  exactlyOneConversationInput,
  { message: "informe message ou messages" },
);

type AgentTestInput = z.infer<typeof agentTestSchema>;
type AgentExecution = Awaited<ReturnType<typeof selectedAiExecution>> | Awaited<
  ReturnType<typeof homologationAiExecution>
>;

function homologationMetadata(
  execution: AgentExecution,
  resolution?: "provider" | "policy_fallback",
) {
  if (!("attempts" in execution) || !("model" in execution)) return {};
  const attempts = execution.attempts as AiHomologationAttempt[];
  const sum = (field: "inputTokens" | "outputTokens") => {
    const known = attempts.flatMap((attempt) =>
      attempt[field] === null ? [] : [attempt[field]],
    );
    return known.length ? known.reduce((total, value) => total + value, 0) : null;
  };
  return {
    homologation: {
      modelKey: execution.model.key,
      provider: execution.model.provider,
      modelId: execution.model.modelId,
      providerAttempts: attempts.length,
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      resolution: resolution ?? null,
      attempts,
    },
  };
}

async function executeAgentTest(
  c: Context<{ Bindings: Env }>,
  body: AgentTestInput,
  executionFactory: () => Promise<AgentExecution>,
) {
  const agentId = c.req.param("id");
  if (!agentId) return c.json({ error: "agente inexistente" }, 404);
  const agent = await c.env.DB.prepare(
    `SELECT instructions,temperature,max_tokens,rag_similarity_threshold,rag_max_results,
            handoff_enabled,handoff_instructions
     FROM ai_agents WHERE id=?1`,
  ).bind(agentId).first<{
    instructions: string; temperature: number; max_tokens: number;
    rag_similarity_threshold: number; rag_max_results: number;
    handoff_enabled: number; handoff_instructions: string;
  }>();
  // O simulador não envia mensagens nem participa da automação do inbox.
  // Portanto deve permitir validar um agente desativado sem exigir que ele
  // seja exposto a conversas reais apenas para fins de teste.
  if (!agent) return c.json({ error: "agente inexistente" }, 404);
  const history = body.messages
    ? body.messages.map((message, index) => ({
        id: `test-${index}`,
        direction: message.role === "user"
          ? "inbound" as const
          : "outbound" as const,
        text: message.text,
      }))
    : [{
        id: "test-0",
        direction: "inbound" as const,
        text: body.message!,
      }];
  const latestMessage = history.at(-1);
  if (latestMessage?.direction !== "inbound")
    return c.json(
      { error: "a última mensagem da conversa precisa ser do cliente" },
      400,
    );
  const latestQuestion = latestMessage.text;
  const policy = automationPolicyDecision(
    latestQuestion,
    agent.handoff_enabled !== 0,
  );
  if (policy)
    return c.json({ text: policy.text, grounded: true });
  let sources: string[];
  try {
    const qaFault = await activeQaAiFault(c.env);
    if (qaFault?.kind === "ai_search_unavailable") {
      return c.json({
        text: "A base de conhecimento está temporariamente indisponível. O caso precisa ser encaminhado para uma pessoa.",
        grounded: false,
        errorCode: "ai_search_unavailable",
      });
    }
    const indexConfig = knowledgeIndexConfig(c.env);
    const documentIds = await agentKnowledgeDocumentIds(
      c.env.DB,
      agentId,
      indexConfig,
    );
    if (!documentIds.length)
      return c.json({
        text: "Este agente ainda não possui documentos vinculados. O caso precisa ser encaminhado para uma pessoa.",
        grounded: false,
      });
    sources = extractKnowledgeSources(
      await searchKnowledge(c.env.AI_SEARCH, latestQuestion, {
        maxResults: agent.rag_max_results,
        scoreThreshold: agent.rag_similarity_threshold,
        documentIds,
        indexConfig,
      }),
    ).slice(0, agent.rag_max_results);
  } catch {
    return c.json({
      text: "A base de conhecimento está temporariamente indisponível. O caso precisa ser encaminhado para uma pessoa.",
      grounded: false,
    });
  }
  if (!sources.length)
    return c.json({
      text: "Não encontrei essa informação na base. O caso precisa ser encaminhado para uma pessoa.",
      grounded: false,
    });
  let execution: AgentExecution | undefined;
  try {
    execution = await executionFactory();
    const generated = await generateGroundedText(
      execution.ai,
      execution.config,
      history,
      sources,
      {
        temperature: agent.temperature,
        maxTokens: agent.max_tokens,
        trustedInstructions: [
          agent.instructions,
          agent.handoff_enabled !== 0 && agent.handoff_instructions
            ? `Transferência: ${agent.handoff_instructions}`
            : "",
        ].filter(Boolean).join("\n"),
      },
    );
    return c.json({
      text: generated.text,
      grounded: true,
      ...homologationMetadata(execution, generated.origin),
    });
  } catch (error) {
    return c.json({
      text: "Não consegui gerar uma resposta fundamentada. O caso precisa ser encaminhado para uma pessoa.",
      grounded: false,
      errorCode: error instanceof AiDraftError
        ? error.operationalFailure ?? error.code
        : "provider_error",
      ...(execution ? homologationMetadata(execution) : {}),
    });
  }
}

export const agentsRoutes = new Hono<{ Bindings: Env }>()
  .get("/", async (c) => {
    const setting = await c.env.DB.prepare(
      "SELECT value FROM settings WHERE key='ai_global_enabled'",
    ).first<{ value: string }>();
    const rows = (
      await c.env.DB.prepare(
        `SELECT a.*,COUNT(ad.document_id) document_count
         FROM ai_agents a LEFT JOIN ai_agent_documents ad ON ad.agent_id=a.id
         GROUP BY a.id ORDER BY a.is_default DESC,a.created_at,a.id`,
      ).all()
    ).results;
    const items = rows.map((row) => ({
      ...row,
      active: Boolean(row.active),
      is_default: Boolean(row.is_default),
      handoff_enabled: Boolean(row.handoff_enabled),
    }));
    return c.json({ enabled: setting?.value === "true", items });
  })
  .put("/enabled", async (c) => {
    const raw = await readJsonBody(c, 1024);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = z.object({ enabled: z.boolean() }).strict().safeParse(raw.value);
    if (!body.success) return c.json({ error: "estado inválido" }, 400);
    await c.env.DB.prepare(
      `INSERT INTO settings(key,value)VALUES('ai_global_enabled',?1)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`,
    ).bind(String(body.data.enabled)).run();
    return c.json({ enabled: body.data.enabled });
  })
  .post("/", async (c) => {
    const raw = await readJsonBody(c, 20_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = schema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "agente inválido" }, 400);
    const id = crypto.randomUUID();
    const a = body.data;
    await c.env.DB.prepare(
      `INSERT INTO ai_agents
       (id,name,description,instructions,active,temperature,max_tokens,debounce_ms,
        rag_similarity_threshold,rag_max_results,handoff_enabled,handoff_instructions)
       VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)`,
    ).bind(
      id, a.name, a.description, a.instructions, a.active ? 1 : 0,
      a.temperature, a.max_tokens, a.debounce_ms, a.rag_similarity_threshold,
      a.rag_max_results, a.handoff_enabled ? 1 : 0, a.handoff_instructions,
    ).run();
    return c.json({ id }, 201);
  })
  .patch("/:id", async (c) => {
    const raw = await readJsonBody(c, 20_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = schema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "agente inválido" }, 400);
    const a = body.data;
    const result = await c.env.DB.prepare(
      `UPDATE ai_agents SET name=?2,description=?3,instructions=?4,active=?5,
       temperature=?6,max_tokens=?7,debounce_ms=?8,rag_similarity_threshold=?9,
       rag_max_results=?10,handoff_enabled=?11,handoff_instructions=?12,
       updated_at=datetime('now') WHERE id=?1`,
    ).bind(
      c.req.param("id"), a.name, a.description, a.instructions, a.active ? 1 : 0,
      a.temperature, a.max_tokens, a.debounce_ms, a.rag_similarity_threshold,
      a.rag_max_results, a.handoff_enabled ? 1 : 0, a.handoff_instructions,
    ).run();
    return result.meta.changes
      ? c.json({ ok: true })
      : c.json({ error: "agente não encontrado" }, 404);
  })
  .delete("/:id", async (c) => {
    const agent = await c.env.DB.prepare(
      "SELECT is_default FROM ai_agents WHERE id=?1",
    ).bind(c.req.param("id")).first<{ is_default: number }>();
    if (!agent) return c.json({ error: "agente não encontrado" }, 404);
    if (agent.is_default)
      return c.json({ error: "o agente padrão não pode ser excluído" }, 409);
    await c.env.DB.prepare("DELETE FROM ai_agents WHERE id=?1")
      .bind(c.req.param("id")).run();
    return c.json({ ok: true });
  })
  .get("/:id/documents", async (c) => {
    const rows = (
      await c.env.DB.prepare(
        `SELECT d.id,d.name,d.mime_type,d.status,d.created_at,d.r2_key,
         CASE WHEN ad.agent_id IS NULL THEN 0 ELSE 1 END attached
         FROM knowledge_documents d
         LEFT JOIN ai_agent_documents ad ON ad.document_id=d.id AND ad.agent_id=?1
         WHERE d.status<>'deleted' ORDER BY d.created_at DESC`,
      ).bind(c.req.param("id")).all()
    ).results;
    const items = await Promise.all(rows.map(async (row) => {
      const source = row.r2_key
        ? await c.env.MEDIA.head(String(row.r2_key)).catch(() => null)
        : null;
      const { r2_key: _r2Key, ...publicRow } = row;
      return {
        ...publicRow,
        attached: Boolean(row.attached),
        size_bytes: source?.size ?? null,
      };
    }));
    return c.json({ items });
  })
  .put("/:id/documents", async (c) => {
    const raw = await readJsonBody(c, 32_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = z.object({ documentIds: z.array(z.string().uuid()).max(500) })
      .strict().safeParse(raw.value);
    if (!body.success) return c.json({ error: "documentos inválidos" }, 400);
    const statements = [
      c.env.DB.prepare("DELETE FROM ai_agent_documents WHERE agent_id=?1")
        .bind(c.req.param("id")),
      ...body.data.documentIds.map((documentId) =>
        c.env.DB.prepare(
          "INSERT OR IGNORE INTO ai_agent_documents(agent_id,document_id)VALUES(?1,?2)",
        ).bind(c.req.param("id"), documentId),
      ),
    ];
    await c.env.DB.batch(statements);
    return c.json({ ok: true });
  })
  .post("/:id/test", async (c) => {
    const raw = await readJsonBody(c, 48_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = agentTestSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "mensagem inválida" }, 400);
    return executeAgentTest(c, body.data, () => selectedAiExecution(c.env));
  })
  .post("/:id/homologation-test", async (c) => {
    // Responde como rota inexistente fora do ambiente e da credencial de QA;
    // uma sessão administrativa comum nunca pode disparar candidatos pagos.
    if (!(await hasValidQaMutationCredential(c))) return c.notFound();
    const raw = await readJsonBody(c, 52_000);
    if (!raw.ok) return c.json({ error: raw.error }, raw.status);
    const body = agentHomologationTestSchema.safeParse(raw.value);
    if (!body.success) return c.json({ error: "homologação inválida" }, 400);
    let execution: Awaited<ReturnType<typeof homologationAiExecution>>;
    try {
      execution = await homologationAiExecution(c.env, body.data.modelKey);
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "modelo indisponível",
      }, 409);
    }
    const { modelKey: _modelKey, ...testBody } = body.data;
    return executeAgentTest(c, testBody, async () => execution);
  });
