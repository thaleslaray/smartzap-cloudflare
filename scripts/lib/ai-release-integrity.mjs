import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const RELEASE_FILES = Object.freeze({
  contract: "src/ai/contract.ts",
  prompt: "src/ai/drafts.ts",
  corpus: ["qa/ai-dataset.json", "qa/ai-knowledge.md"],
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

export function computeAiReleaseFingerprints(root) {
  const corpus = createHash("sha256");
  for (const relativePath of RELEASE_FILES.corpus) {
    corpus.update(relativePath);
    corpus.update("\0");
    corpus.update(readFileSync(resolve(root, relativePath)));
    corpus.update("\0");
  }
  return {
    // O contrato armazenado no D1 precisa invalidar provas antigas sempre que
    // mudar tanto a interface quanto o runtime que traduz o contrato para o
    // provedor. Isso evita manter um 84/84 de uma rota anterior do Gateway.
    contract: sourceSetFingerprint(root, [
      RELEASE_FILES.contract,
      ...RELEASE_FILES.runtime,
    ]),
    promptSource: sha256(readFileSync(resolve(root, RELEASE_FILES.prompt))),
    corpus: corpus.digest("hex"),
  };
}

export function verifyAiReleaseIntegrity(root, releaseContract) {
  const actual = computeAiReleaseFingerprints(root);
  const expected = releaseContract?.fingerprints ?? {};
  const mismatches = Object.entries(actual).flatMap(([name, value]) =>
    expected[name] === value
      ? []
      : [`${name}: esperado ${expected[name] ?? "ausente"}, atual ${value}`]
  );
  if (mismatches.length) {
    throw new Error(
      `release de IA alterada depois do congelamento; gere novos fingerprints e re-homologue: ${mismatches.join("; ")}`,
    );
  }
  return actual;
}

export { RELEASE_FILES };
