export function decideAiHomologationRecording(input) {
  if (!input.shouldRecord) return { status: "dry-run", report: null, error: null };

  if (!input.completeMatrix || input.cleanupStatus !== "passed") {
    return {
      status: "blocked",
      report: null,
      error: "registro bloqueado: exige matriz integral de 84 execuções e cleanup aprovado",
    };
  }

  const failedRuns = input.totalRuns - input.passedRuns;
  const passed = input.reportStatus === "passed" && failedRuns === 0;
  return {
    status: "ready",
    error: null,
    report: {
      contractVersion: input.contractVersion,
      modelKey: input.modelKey,
      capabilities: input.capabilities,
      status: passed ? "passed" : "failed",
      scenarios: input.scenarios,
      attemptsPerScenario: input.attemptsPerScenario,
      passedRuns: input.passedRuns,
      failedRuns,
      contractFingerprint: input.fingerprints.contract,
      corpusFingerprint: input.fingerprints.corpus,
      promptFingerprint: input.fingerprints.promptSource,
      completedAt: input.completedAt,
    },
  };
}
