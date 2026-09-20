import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeAiReleaseFingerprints,
  verifyAiReleaseIntegrity,
} from "../scripts/lib/ai-release-integrity.mjs";

const directories: string[] = [];

function fixture() {
  const root = mkdtempSync(resolve(tmpdir(), "smartzap-ai-release-"));
  directories.push(root);
  for (const directory of ["src/ai/adapters", "qa"])
    mkdirSync(resolve(root, directory), { recursive: true });
  writeFileSync(resolve(root, "src/ai/contract.ts"), "contract-v1");
  writeFileSync(resolve(root, "src/ai/drafts.ts"), "prompt-v1");
  writeFileSync(resolve(root, "src/ai/adapters/cloudflare-ai-binding.ts"), "workers-ai-v1");
  writeFileSync(resolve(root, "src/ai/adapters/cloudflare-gateway.ts"), "gateway-v1");
  writeFileSync(resolve(root, "src/ai/adapters/normalize.ts"), "normalize-v1");
  writeFileSync(resolve(root, "src/ai/selected-binding.ts"), "selection-v1");
  writeFileSync(resolve(root, "qa/ai-dataset.json"), "{\"cases\":[]}");
  writeFileSync(resolve(root, "qa/ai-knowledge.md"), "# Base\n");
  return root;
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("integridade da release de IA", () => {
  it("amarra contrato, prompt, dataset e base de conhecimento", () => {
    const root = fixture();
    const fingerprints = computeAiReleaseFingerprints(root);
    expect(verifyAiReleaseIntegrity(root, { fingerprints })).toEqual(fingerprints);

    writeFileSync(resolve(root, "qa/ai-knowledge.md"), "# Base alterada\n");
    expect(() => verifyAiReleaseIntegrity(root, { fingerprints })).toThrow(
      "release de IA alterada depois do congelamento",
    );
  });

  it("invalida a homologação quando o adaptador do Gateway muda", () => {
    const root = fixture();
    const fingerprints = computeAiReleaseFingerprints(root);

    writeFileSync(
      resolve(root, "src/ai/adapters/cloudflare-gateway.ts"),
      "gateway-v2",
    );

    expect(() => verifyAiReleaseIntegrity(root, { fingerprints })).toThrow(
      "release de IA alterada depois do congelamento",
    );
  });
});
