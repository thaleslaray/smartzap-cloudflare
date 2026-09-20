import type {
  AiCapability,
  AiCapabilityHomologationReport,
  AiHomologationReport,
} from "./contract";

/**
 * Evidência congelada do ciclo atual de homologação. Este arquivo não faz
 * parte do próprio hash do contrato, evitando uma referência circular.
 *
 * Uma capacidade só pode ser promovida quando existe uma matriz aprovada aqui.
 * JSON_STRICT, TOOLS, REASONING e STREAMING continuam bloqueadas até receberem
 * corpus e fingerprints próprios.
 */
export const AI_RELEASE_HOMOLOGATION = {
  contractVersion: "smartzap-ai-contract/v1",
  scenarios: 28,
  attemptsPerScenario: 3,
  fingerprints: {
    contract: "44a0a748984b011c795fd3bb237568704afe5df8a710f9040a4139ab3be289a2",
    corpus: "9070564e6b98dfea350d8c458bbc55ec2de918d76848b53d025081892e29526e",
    prompt: "487e5801687134e8275ee5775c2ba84855b7e5e615c31a47f87596302a5768b2",
  },
  approvedCapabilities: ["TEXT_BASIC", "GROUNDING"],
} as const satisfies {
  contractVersion: string;
  scenarios: number;
  attemptsPerScenario: number;
  fingerprints: { contract: string; corpus: string; prompt: string };
  approvedCapabilities: readonly AiCapability[];
};

export function assertHomologationMatchesRelease(
  report: AiHomologationReport,
): void {
  const expected = AI_RELEASE_HOMOLOGATION;
  if (
    report.contractVersion !== expected.contractVersion
    || report.scenarios !== expected.scenarios
    || report.attemptsPerScenario !== expected.attemptsPerScenario
  )
    throw new Error("homologação não corresponde à matriz oficial desta release");

  if (
    report.contractFingerprint !== expected.fingerprints.contract
    || report.corpusFingerprint !== expected.fingerprints.corpus
    || report.promptFingerprint !== expected.fingerprints.prompt
  )
    throw new Error("fingerprints da homologação não correspondem à release ativa");

  const approved = new Set<AiCapability>(expected.approvedCapabilities);
  const uniqueCapabilities = new Set(report.capabilities);
  if (
    uniqueCapabilities.size !== report.capabilities.length
    || report.capabilities.some((capability) => !approved.has(capability))
  )
    throw new Error("capacidade sem matriz de homologação aprovada nesta release");
}

/** Matriz independente das capacidades avançadas. */
export const AI_CAPABILITY_HOMOLOGATION = {
  contractVersion: "smartzap-ai-contract/v1",
  scenarios: 6,
  attemptsPerScenario: 3,
  capabilities: ["JSON_STRICT", "TOOLS", "REASONING", "STREAMING"],
  fingerprints: {
    contract: "9bd517e81b5227e107b1b0eb60c360c699ef8d21ab09424ed85a2f93aec6d90f",
    corpus: "637c2b53f2d984028ae394e07af3669a265804cb936f65f132e4fec89c75318e",
    prompt: "68713509e1592860e8792909c8231d8bd7eacbd542a5c1e91645c0cabf01c99d",
  },
  fingerprintsByCapability: {
    JSON_STRICT: {
      contract: "9bd517e81b5227e107b1b0eb60c360c699ef8d21ab09424ed85a2f93aec6d90f",
      corpus: "a90c31f919b9bd9a9c87abc99b2f61586231659ffe10969dd794d44a21aaa75b",
      prompt: "68713509e1592860e8792909c8231d8bd7eacbd542a5c1e91645c0cabf01c99d",
    },
    TOOLS: {
      contract: "9bd517e81b5227e107b1b0eb60c360c699ef8d21ab09424ed85a2f93aec6d90f",
      corpus: "f909d25180b53eb3233d3dcff4b8bba9e37d75e1d30307c926903ba1bdba5ea7",
      prompt: "68713509e1592860e8792909c8231d8bd7eacbd542a5c1e91645c0cabf01c99d",
    },
    REASONING: {
      contract: "9bd517e81b5227e107b1b0eb60c360c699ef8d21ab09424ed85a2f93aec6d90f",
      corpus: "1417f4ea4883ae21083e3801c822d4d7169d0157cbf603251b18e0ab3c0682a3",
      prompt: "68713509e1592860e8792909c8231d8bd7eacbd542a5c1e91645c0cabf01c99d",
    },
    STREAMING: {
      contract: "9bd517e81b5227e107b1b0eb60c360c699ef8d21ab09424ed85a2f93aec6d90f",
      corpus: "1077bc14b242b03bb3bcc66c36ba7b61890cb9852379882e5b4637aca82c0ac5",
      prompt: "68713509e1592860e8792909c8231d8bd7eacbd542a5c1e91645c0cabf01c99d",
    },
  },
} as const satisfies {
  contractVersion: string;
  scenarios: number;
  attemptsPerScenario: number;
  capabilities: readonly AiCapability[];
  fingerprints: { contract: string; corpus: string; prompt: string };
  fingerprintsByCapability: Record<string, { contract: string; corpus: string; prompt: string }>;
};

export function capabilityHomologationFingerprints(capability: AiCapability) {
  if (!AI_CAPABILITY_HOMOLOGATION.capabilities.includes(
    capability as (typeof AI_CAPABILITY_HOMOLOGATION.capabilities)[number],
  )) throw new Error("capacidade não pertence à matriz avançada");
  return AI_CAPABILITY_HOMOLOGATION.fingerprintsByCapability[
    capability as keyof typeof AI_CAPABILITY_HOMOLOGATION.fingerprintsByCapability
  ];
}

export function assertCapabilityHomologationMatchesRelease(
  report: AiCapabilityHomologationReport,
): void {
  const expected = AI_CAPABILITY_HOMOLOGATION;
  if (
    report.contractVersion !== expected.contractVersion
    || report.scenarios !== expected.scenarios
    || report.attemptsPerScenario !== expected.attemptsPerScenario
    || !expected.capabilities.includes(
      report.capability as (typeof expected.capabilities)[number],
    )
  ) throw new Error("capacidade não corresponde à matriz oficial desta release");
  const fingerprints = capabilityHomologationFingerprints(report.capability);
  if (
    report.contractFingerprint !== fingerprints.contract
    || report.corpusFingerprint !== fingerprints.corpus
    || report.promptFingerprint !== fingerprints.prompt
  ) throw new Error("fingerprints da capacidade não correspondem à release ativa");
}
