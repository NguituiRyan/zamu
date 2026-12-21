# Omega facts, checked by running version 1.9.0

Every line here was tried in a small script before it was written down. Trust it over memory.

**Workflow**
- `defineWorkflow({ id, name, outputNodeId: "output", steps, edges })` returns an object; the runner takes its `.workflow`.
- `new AgentWorkflowRunner({ runtime: app.runtime, agents: [inspector.spec], journal: false, onEvent })`, then `runner.run(wf.workflow, { input })` or `runner.resume(wf.workflow, { input }, { checkpoint })`.
- `onEvent` is awaited. The event kind `"workflow.checkpointed"` carries `event.checkpoint`. `"workflow.step.started"`, `"workflow.step.finished"` and `"workflow.step.failed"` carry `event.nodeId`.
- A tool step's output is `{ ok, content, name, id, metadata }`; `content` is what `execute` returned. So a branch condition on a tool step reads `output.content.<field>`:
  `workflowEdge("check", "submit", { kind: "branch", condition: { path: "output.content.ok", equals: true } })` and `workflowEdge("check", "land", { kind: "fallback" })`.
- Templates: `"{{input.ticketId}}"`, `"{{nodes.check.content}}"`. A template that is the whole string passes the value itself, so an object stays an object. A step that did not run reads as `null`.
- An agent step's content is the model's JSON as a **string**: parse it.
- A tool's `execute` receives its arguments plus an extra `callId`.
- `inputSchema` shorthand: `{ ticketId: "string", attempt: "number", check: "object?", verdict: "string?" }`. Optional fields accept `null`.
- When a tool throws, `run.status` is `"failed"` and the run does not throw. The last checkpoint can still be resumed: the failed step runs again and finished steps do not.
- When the process is killed, the last saved checkpoint is the one taken after the last finished step. Resuming runs the interrupted step again.

**Agents**
- `agent({ name, model: "anthropic:claude-haiku-5-5", instructions, tools: [], output: jsonObjectOutput({ verdict: { type: "string", enum: [...] }, reason: "string" }) })`.
- Outside a workflow: `createOmega({ providers: [provider], agents: [scout] })`, then `const { value, usage } = await app.runJson("scout", text)`. The first argument is the agent's name.
- `createProviderFromModel("anthropic:claude-haiku-5-5")` reads `ANTHROPIC_API_KEY` from the environment.
- The provider's `id` must equal the agent's `model`. A scripted provider for tests is `{ id: "scripted", supports: ["text"], generate: async (request) => ({ content: "...", usage: { inputTokens, outputTokens } }) }` with `model: "scripted"` on the agents. `request.messages` holds the system and user text.
- To count spending, wrap the provider's `generate` and add up `response.usage` (`inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheWriteInputTokens`). Use a wrapper object that copies `id` and `supports` and leaves `stream` out.
