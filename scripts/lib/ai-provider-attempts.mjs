export function assessAiProviderAttempts(attempts, maximumAttempts = 2, options = {}) {
  if (!Array.isArray(attempts))
    return { classification: "invalid_evidence", issues: ["evidência de tentativas do provider ausente"] };
  if (!Number.isInteger(maximumAttempts) || maximumAttempts < 1)
    throw new Error("maximumAttempts precisa ser um inteiro positivo");

  const issues = [];
  if (attempts.length === 0) {
    if (options.resolution === "policy_fallback")
      return {
        classification: "local_policy_fallback",
        qualityCorrections: 0,
        providerFailures: 0,
        issues: [],
      };
    issues.push("nenhuma tentativa do provider foi registrada");
  }
  if (attempts.length > maximumAttempts)
    issues.push(
      `limite de tentativas do provider excedido: ${attempts.length}/${maximumAttempts}`,
    );

  const earlier = attempts.slice(0, -1);
  const providerFailures = earlier.filter((attempt) => attempt?.status !== "success");
  if (providerFailures.length)
    issues.push(
      `instabilidade do provider mascarada por retry (${providerFailures.length} falha(s) anterior(es))`,
    );

  const unexplainedSuccesses = earlier.filter(
    (attempt) => attempt?.status === "success" && !attempt?.validationError,
  );
  if (unexplainedSuccesses.length)
    issues.push(
      `chamada bem-sucedida repetida sem rejeição de qualidade (${unexplainedSuccesses.length})`,
    );

  const qualityCorrections = earlier.filter(
    (attempt) => attempt?.status === "success" && Boolean(attempt?.validationError),
  );
  const last = attempts.at(-1);
  if (attempts.length && last?.status !== "success")
    issues.push("a última tentativa do provider não foi bem-sucedida");

  return {
    classification: issues.length
      ? "failed"
      : qualityCorrections.length
        ? "quality_correction"
        : "single_success",
    qualityCorrections: qualityCorrections.length,
    providerFailures: providerFailures.length,
    issues,
  };
}
