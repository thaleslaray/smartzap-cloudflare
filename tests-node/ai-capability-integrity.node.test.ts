import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  computeAiCapabilityRelease,
  verifyAiCapabilityRelease,
} from "../scripts/lib/ai-capability-integrity.mjs";
import { AI_CAPABILITY_HOMOLOGATION } from "../src/ai/release-contract";

const root = resolve(import.meta.dirname, "..");

describe("integridade da homologação avançada de IA", () => {
  it("vincula corpus, contrato e runtime à release", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(root, "qa/ai-capability-release-v1.json"), "utf8"),
    );
    expect(verifyAiCapabilityRelease(root, manifest)).toEqual(
      computeAiCapabilityRelease(root),
    );
    expect(AI_CAPABILITY_HOMOLOGATION).toMatchObject({
      contractVersion: manifest.contractVersion,
      scenarios: manifest.scenarios,
      attemptsPerScenario: manifest.attemptsPerScenario,
      capabilities: manifest.capabilities,
      fingerprints: manifest.fingerprints,
      fingerprintsByCapability: manifest.fingerprintsByCapability,
    });
  });

  it("isola o fingerprint do corpus por capacidade", () => {
    const release = computeAiCapabilityRelease(root);
    expect(new Set(Object.values(release.fingerprintsByCapability).map(
      (fingerprints) => fingerprints.corpus,
    )).size).toBe(4);
    expect(release.fingerprintsByCapability.REASONING.corpus).not.toBe(
      release.fingerprintsByCapability.JSON_STRICT.corpus,
    );
  });

  it("rejeita qualquer fingerprint adulterado", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(root, "qa/ai-capability-release-v1.json"), "utf8"),
    );
    manifest.fingerprints.prompt = "f".repeat(64);
    expect(() => verifyAiCapabilityRelease(root, manifest)).toThrow(
      "matriz avançada alterada",
    );
  });
});
