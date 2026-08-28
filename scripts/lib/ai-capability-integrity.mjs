import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const AI_CAPABILITY_RELEASE_FILES = Object.freeze({
  corpus: "qa/ai-capability-contract-v1.json",
  contract: "src/ai/contract.ts",
  runtime: [
    "src/ai/adapters/cloudflare-ai-binding.ts",
    "src/ai/adapters/cloudflare-gateway.ts",
    "src/ai/adapters/normalize.ts",
    "src/ai/selected-binding.ts",
  ],
});

function sha256(input) {
  return createHash("sha256").update(input).digest("hex");
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, stable(value[key])]),
  );
}

function capabilityCorpusFingerprint(corpus, capability) {
  return sha256(JSON.stringify(stable({
    schemaVersion: corpus.schemaVersion,
    contractVersion: corpus.contractVersion,
    attemptsPerScenario: corpus.attemptsPerScenario,
    capability,
    scenarios: corpus.capabilities[capability],
  })));
}

function sourceSetFingerprint(root, paths) {
  const hash = createHash("sha256");
  for (const relativePath of paths) {
    hash.update(relativePath);
    hash.update("\0");
    hash.update(readFileSync(resolve(root, relativePath)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function computeAiCapabilityRelease(root) {
  const corpus = JSON.parse(
    readFileSync(resolve(root, AI_CAPABILITY_RELEASE_FILES.corpus), "utf8"),
  );
  const sourcePaths = [
    AI_CAPABILITY_RELEASE_FILES.corpus,
    AI_CAPABILITY_RELEASE_FILES.contract,
    ...AI_CAPABILITY_RELEASE_FILES.runtime,
  ];
  const sourceHashes = Object.fromEntries(sourcePaths.map((relativePath) => [
    relativePath,
    sha256(readFileSync(resolve(root, relativePath))),
  ]));
  return {
    fingerprints: {
      contract: sourceHashes[AI_CAPABILITY_RELEASE_FILES.contract],
      corpus: sourceHashes[AI_CAPABILITY_RELEASE_FILES.corpus],
      prompt: sourceSetFingerprint(root, AI_CAPABILITY_RELEASE_FILES.runtime),
    },
    fingerprintsByCapability: Object.fromEntries(
      Object.keys(corpus.capabilities).map((capability) => [
        capability,
        {
          contract: sourceHashes[AI_CAPABILITY_RELEASE_FILES.contract],
          corpus: capabilityCorpusFingerprint(corpus, capability),
          prompt: sourceSetFingerprint(root, AI_CAPABILITY_RELEASE_FILES.runtime),
        },
      ]),
    ),
    sourceHashes,
  };
}

export function verifyAiCapabilityRelease(root, manifest) {
  const actual = computeAiCapabilityRelease(root);
  const mismatches = [];
  for (const [name, value] of Object.entries(actual.fingerprints)) {
    if (manifest?.fingerprints?.[name] !== value)
      mismatches.push(
        `${name}: esperado ${manifest?.fingerprints?.[name] ?? "ausente"}, atual ${value}`,
      );
  }
  for (const [capability, fingerprints] of Object.entries(
    actual.fingerprintsByCapability,
  )) {
    for (const [name, value] of Object.entries(fingerprints)) {
      if (manifest?.fingerprintsByCapability?.[capability]?.[name] !== value)
        mismatches.push(
          `${capability}.${name}: esperado ${manifest?.fingerprintsByCapability?.[capability]?.[name] ?? "ausente"}, atual ${value}`,
        );
    }
  }
  for (const [path, value] of Object.entries(actual.sourceHashes)) {
    if (manifest?.sourceHashes?.[path] !== value)
      mismatches.push(
        `${path}: esperado ${manifest?.sourceHashes?.[path] ?? "ausente"}, atual ${value}`,
      );
  }
  if (mismatches.length)
    throw new Error(
      `matriz avançada alterada depois do congelamento: ${mismatches.join("; ")}`,
    );
  return actual;
}
