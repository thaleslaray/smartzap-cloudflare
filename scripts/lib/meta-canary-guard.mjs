export function resolveMetaCanaryGuard(env = process.env) {
  const maxRunsPerDay = Number(env.QA_META_MAX_RUNS_PER_DAY || 2);
  if (
    !Number.isInteger(maxRunsPerDay) ||
    maxRunsPerDay < 1 ||
    maxRunsPerDay > 10
  )
    throw new Error("QA_META_MAX_RUNS_PER_DAY precisa estar entre 1 e 10.");

  return {
    maxRunsPerDay,
  };
}
