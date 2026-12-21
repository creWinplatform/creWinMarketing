import 'server-only';
import { agentModule } from './agent-bridge';

type GeminiAnswer = { modelVersion?: string; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } } | null | undefined;

// Crewin panel routes that call Gemini themselves write their token use into the agent's usage log, the one the
// cost report reads; without this the report showed only the agent's own calls. Thinking bills as output.
// A failed write never breaks the answer the user is waiting for.
export async function recordLegacyAiUsage(answer: GeminiAnswer, requestedModel: string) {
  const usage = answer?.usageMetadata;
  if (!usage) return;
  try {
    const client = agentModule<{ trackUsage?: (model: string, input: number, output: number) => Promise<void> }>('ai-client.js');
    await client.trackUsage?.(String(answer?.modelVersion || requestedModel).slice(0, 80), usage.promptTokenCount || 0, (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0));
  } catch { /* the report is best effort */ }
}
