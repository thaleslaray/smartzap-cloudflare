export type AiHomologationRecordingInput = {
  shouldRecord: boolean;
  completeMatrix: boolean;
  cleanupStatus: string;
  reportStatus: string;
  totalRuns: number;
  passedRuns: number;
  contractVersion: string;
  modelKey: string;
  capabilities: readonly string[];
  scenarios: number;
  attemptsPerScenario: number;
  fingerprints: {
    contract: string;
    corpus: string;
    promptSource: string;
  };
  completedAt: string;
};

export type AiHomologationRecordingDecision = {
  status: "dry-run" | "blocked" | "ready";
  error: string | null;
  report: null | {
    contractVersion: string;
    modelKey: string;
    capabilities: readonly string[];
    status: "passed" | "failed";
    scenarios: number;
    attemptsPerScenario: number;
    passedRuns: number;
    failedRuns: number;
    contractFingerprint: string;
    corpusFingerprint: string;
    promptFingerprint: string;
    completedAt: string;
  };
};

export function decideAiHomologationRecording(
  input: AiHomologationRecordingInput,
): AiHomologationRecordingDecision;
