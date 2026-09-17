export interface AiCapabilityRelease {
  fingerprints: {
    contract: string;
    corpus: string;
    prompt: string;
  };
  fingerprintsByCapability: Record<string, {
    contract: string;
    corpus: string;
    prompt: string;
  }>;
  sourceHashes: Record<string, string>;
}

export const AI_CAPABILITY_RELEASE_FILES: Readonly<{
  corpus: string;
  contract: string;
  runtime: readonly string[];
}>;

export function computeAiCapabilityRelease(root: string): AiCapabilityRelease;

export function verifyAiCapabilityRelease(
  root: string,
  manifest: unknown,
): AiCapabilityRelease;
