import type { ModelProvider, ModelRequest, ModelResponse } from '@future-agi/omega-core';

// A scripted model: it answers each agent with the shape that agent reads. It never calls a network.
function answerFor(agentId: string): string {
  if (agentId === 'scout') {
    // Every group the scout could mean is low risk; a group that is not there is simply ignored.
    const picks = Array.from({ length: 10 }, (_, index) => ({ n: index + 1, risk: 'low', hint: 'Mechanical cleanup.' }));
    return JSON.stringify({ picks });
  }
  if (agentId === 'inspector') {
    return JSON.stringify({ verdict: 'approve', reason: 'The change is the smallest fix for the issue, and the checks and the gate agree.' });
  }
  return JSON.stringify({
    headline: 'The night is over and the tickets are finished.',
    opening: 'Rehearsal run: stand-in model, stand-in Tirion, stand-in GitHub and SonarQube.',
  });
}

export function scriptedProvider(): ModelProvider {
  return {
    id: 'rehearsal-model',
    supports: ['text'],
    async generate(request: ModelRequest): Promise<ModelResponse> {
      return { content: answerFor(request.agent.id) };
    },
  };
}
