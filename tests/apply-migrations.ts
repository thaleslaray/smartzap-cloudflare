// Setup global (setupFiles): aplica as migrations D1 no banco de teste antes de cada arquivo.
// TEST_MIGRATIONS é injetado pelo vitest.config.ts via readD1Migrations().
import { applyD1Migrations, env } from 'cloudflare:test'
import { AI_RELEASE_HOMOLOGATION } from '../src/ai/release-contract'
import { saveProviderCredential } from '../src/ai/provider-credentials'

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)

// Fixture exclusivamente local: migrations de produção não fabricam uma
// homologação. A suíte promove o modelo OpenAI da release e guarda uma chave
// sintética cifrada no D1 efêmero. O adapter local só existe em ENVIRONMENT=test;
// staging e produção continuam obrigatoriamente no AI Gateway real.
await env.DB.prepare(
  `UPDATE ai_model_catalog SET status='available',last_homologated_at=?2,
     contract_fingerprint=?3,corpus_fingerprint=?4,prompt_fingerprint=?5
   WHERE model_key=?1`,
).bind(
  'openai:openai/gpt-5.6-sol',
  '2026-08-15T12:00:00.000Z',
  AI_RELEASE_HOMOLOGATION.fingerprints.contract,
  AI_RELEASE_HOMOLOGATION.fingerprints.corpus,
  AI_RELEASE_HOMOLOGATION.fingerprints.prompt,
).run()

await env.DB.prepare(
  `UPDATE ai_model_selection
   SET primary_model_key='openai:openai/gpt-5.6-sol',fallback_model_key=NULL,
       updated_at=datetime('now')
   WHERE scope='global'`,
).run()

await saveProviderCredential(env, 'openai', ['sk', 'test-smartzap-openai-fixture-only'].join('-'))
