While this project was being built, the Anthropic account hit its spending limit at 03:43. Every Tirion run after that ended in seconds with exit code 1 and no work done. On a real night that would have marked every ticket as a failed fix and burned through the whole backlog in minutes. The crew must wait instead.

The real result file of such a run (shortened):
{"schema_version":1,"session_id":"sess_ab12","outcome":{"status":"failed"},"exit_code":1,"exit_classification":"failure","error":"provider request failed: Anthropic rejected request (invalid_request_error): You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.. The account's billing or credit balance stopped the request; check billing and credits, or pick another model. (request_id req_x)"}

1. src/tirion.ts: read the top-level "error" text. When it starts with "provider request failed", the result has status "refused" with that text as its summary (cut to 300 characters).
2. src/crew/ticket-workflow.ts: a "refused" fix makes the fix step throw, so the attempt keeps its checkpoint and no attempt is used up.
3. The shift treats a refused model call, from Tirion or from an Omega agent, like a lost network, but it waits at once: one line in the log with the reason, then it tries the same ticket again every 5 minutes, one line for the first refusal, one every 30 minutes while it lasts, and one when work goes on. No ticket is sent back or parked because of it, and nothing is pushed meanwhile. The end of the shift still ends it.
4. The morning report's facts include the minutes spent waiting and why.

Tests: a refusal in the middle of the night, then recovery, with the ticket landed on attempt 1 and the fix step run twice; a refusal that lasts until the end of the shift, with every ticket still "todo" or "working".
