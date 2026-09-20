-- O backend Codex Hub deixou de alternar silenciosamente para OpenAI BYOK.
-- Evidências anteriores permanecem no histórico, mas não podem manter a
-- release selecionável depois da mudança observável de transporte.
UPDATE ai_model_catalog
SET status = 'candidate',
    last_homologated_at = NULL,
    contract_fingerprint = NULL,
    corpus_fingerprint = NULL,
    prompt_fingerprint = NULL,
    rejection_reason = 'reteste obrigatório após isolamento do transporte Codex Hub',
    updated_at = datetime('now')
WHERE model_key IN (
  'openai:openai/gpt-5.6-sol',
  'openai:openai/gpt-5.6-terra',
  'openai:openai/gpt-5.6-luna'
);

-- As execuções de homologação não são apagadas. Uma nova matriz da release
-- atual precisa preencher novamente os fingerprints antes da seleção.
