export type AiReleaseFingerprints = {
  contract: string;
  promptSource: string;
  corpus: string;
};

export const RELEASE_FILES: Readonly<{
  contract: string;
  prompt: string;
  corpus: readonly string[];
  runtime: readonly string[];
}>;

export function computeAiReleaseFingerprints(root: string): AiReleaseFingerprints;

export function verifyAiReleaseIntegrity(
  root: string,
  releaseContract: { fingerprints?: Partial<AiReleaseFingerprints> } | null | undefined,
): AiReleaseFingerprints;
