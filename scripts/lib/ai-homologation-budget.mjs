const LOCAL_ONLY_KINDS = new Set([
  "global_toggle",
  "inactive_agent",
  "provider_failure_contract",
  "policy",
]);

function positiveInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new Error(`${label} precisa ser um inteiro positivo`);
  return parsed;
}

export function calculateAiHomologationBudget(dataset, modelKeys, options = {}) {
  if (!Array.isArray(dataset?.scenarios) || dataset.scenarios.length === 0)
    throw new Error("dataset de homologação sem cenários");
  const attemptsPerScenario = positiveInteger(
    dataset.attempts,
    "attempts do dataset",
  );
  const uniqueModels = [...new Set((modelKeys ?? []).map(String).filter(Boolean))];
  if (!uniqueModels.length) throw new Error("nenhum modelo informado para homologação");
  const maximumAttemptsPerRequest = positiveInteger(
    options.maximumAttemptsPerRequest ?? 2,
    "máximo de tentativas por chamada",
  );
  const providerScenarios = dataset.scenarios.filter(
    (scenario) => !LOCAL_ONLY_KINDS.has(scenario.kind),
  );
  const localScenarios = dataset.scenarios.length - providerScenarios.length;
  const sessionsPerModel = dataset.scenarios.length * attemptsPerScenario;
  const providerRequestsPerModel = providerScenarios.length * attemptsPerScenario;
  const providerRequests = providerRequestsPerModel * uniqueModels.length;

  return {
    schemaVersion: 1,
    models: uniqueModels,
    modelCount: uniqueModels.length,
    scenariosPerModel: dataset.scenarios.length,
    providerScenariosPerModel: providerScenarios.length,
    localScenariosPerModel: localScenarios,
    attemptsPerScenario,
    sessionsPerModel,
    totalSessions: sessionsPerModel * uniqueModels.length,
    providerRequestsPerModel,
    providerRequests,
    maximumAttemptsPerRequest,
    maximumProviderAttempts: providerRequests * maximumAttemptsPerRequest,
  };
}

export function assertAiHomologationApproval(plan, env, options = {}) {
  const hardSpendCapUsd = Number(options.hardSpendCapUsd ?? 10);
  if (env.QA_AI_COST_APPROVED !== "true")
    throw new Error(
      "homologação paga bloqueada: defina QA_AI_COST_APPROVED=true após aprovação explícita",
    );
  const approvedSpendUsd = Number(env.QA_AI_APPROVED_SPEND_USD);
  if (!Number.isFinite(approvedSpendUsd) || approvedSpendUsd <= 0)
    throw new Error("QA_AI_APPROVED_SPEND_USD precisa ser maior que zero");
  if (approvedSpendUsd > hardSpendCapUsd)
    throw new Error(
      `orçamento aprovado excede o teto rígido de US$ ${hardSpendCapUsd.toFixed(2)}`,
    );
  const providerRequestLimit = Number(env.QA_AI_MAX_PROVIDER_REQUESTS);
  if (!Number.isInteger(providerRequestLimit) || providerRequestLimit <= 0)
    throw new Error("QA_AI_MAX_PROVIDER_REQUESTS precisa ser um inteiro positivo");
  if (providerRequestLimit < plan.providerRequests)
    throw new Error(
      `limite de chamadas insuficiente: ${providerRequestLimit}; a matriz exige ${plan.providerRequests}`,
    );
  if (providerRequestLimit > plan.providerRequests)
    throw new Error(
      `limite de chamadas permissivo demais: use exatamente ${plan.providerRequests} para esta execução`,
    );
  return {
    approvedSpendUsd,
    hardSpendCapUsd,
    providerRequestLimit,
  };
}
