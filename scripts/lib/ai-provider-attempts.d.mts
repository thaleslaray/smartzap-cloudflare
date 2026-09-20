export type AiProviderAttemptEvidence = {
  status?: string;
  validationError?: string | null;
};

export type AiProviderAttemptAssessment = {
  classification: "invalid_evidence" | "failed" | "local_policy_fallback" | "quality_correction" | "single_success";
  qualityCorrections?: number;
  providerFailures?: number;
  issues: string[];
};

export function assessAiProviderAttempts(
  attempts: AiProviderAttemptEvidence[],
  maximumAttempts?: number,
  options?: { resolution?: string | null },
): AiProviderAttemptAssessment;
