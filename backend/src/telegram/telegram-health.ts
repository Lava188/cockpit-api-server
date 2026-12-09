export const telegramPollingHealth: {
  state: 'OFF' | 'STARTING' | 'HEALTHY' | 'EVIDENCE_BLOCKED' | 'PROVIDER_UNAVAILABLE' | 'STOPPED';
  controlledLive: boolean;
  lastPollAt: string | null;
  lastEvidenceAt: string | null;
} = { state: 'OFF', controlledLive: false, lastPollAt: null, lastEvidenceAt: null };
