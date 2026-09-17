export type AiHomologationBudget = {
  schemaVersion: 1;
  models: string[];
  modelCount: number;
  scenariosPerModel: number;
  providerScenariosPerModel: number;
  localScenariosPerModel: number;
  attemptsPerScenario: number;
  sessionsPerModel: number;
  totalSessions: number;
  providerRequestsPerModel: number;
  providerRequests: number;
  maximumAttemptsPerRequest: number;
  maximumProviderAttempts: number;
};

export function calculateAiHomologationBudget(
  dataset: { attempts: number; scenarios: Array<{ kind: string }> },
  modelKeys: string[],
  options?: { maximumAttemptsPerRequest?: number },
): AiHomologationBudget;

export function assertAiHomologationApproval(
  plan: AiHomologationBudget,
  env: Record<string, string | undefined>,
  options?: { hardSpendCapUsd?: number },
): {
  approvedSpendUsd: number;
  hardSpendCapUsd: number;
  providerRequestLimit: number;
};
