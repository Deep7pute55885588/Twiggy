# AI walkthrough notes

## Why order confirmation is enforced in code

A language model can misread a conversational “yes,” hallucinate a completed order, or be influenced by untrusted menu text. The server therefore creates a random five-minute confirmation tied to one user's exact cart and profile versions. It stores only a keyed hash, compares the snapshot again during placement, and consumes the confirmation atomically with order creation. Genie additionally records when the preview was created and requires a later explicit affirmative message before its `place_order` tool can run. Orders above ₹2,000 or over the user's budget need distinct approval ids.

## How Genie decides to ask or act

The model receives the user request and available tools. It can search restaurants, inspect filtered menus, and edit that user's cart. Tool handlers reuse the same domain rules as REST and MCP. A preview is shown before placement; if required information is missing, Genie should ask one concise question. A refusal from a domain rule is not something the model can override.

## Evaluation workflow

Run `npm run eval:agent` against a seeded database and a configured model provider. The script runs all 40 bundled intents by default (or 25–40 via `EVAL_LIMIT`), records cart state and tool-call traces, and checks dietary/allergen constraints, requested price limits, clarification behavior, and confirmation flow. It reports task success, constraint violations, average tool calls, average latency, usage, and cost when operator-supplied rates are available.

## Failure log and honesty

The live Railway deployment completed a full 40-intent model-backed evaluation on 25 December 2026. It achieved **24/40 task successes (60%)**, with 19 violation instances and 16 failed intents. The model used `gemini-3.5-flash-lite`, averaged 3.825 tool calls per intent, and averaged 16,054 ms latency. Provider-reported token usage was 354,462 input and 3,476 output tokens; cost was unavailable because pricing variables were not configured.

Example failure: intent 4, `"something nice"`, violated the ambiguous-request rule by adding items before asking the required clarifying question. The live system prompt was strengthened to prohibit tool calls for ambiguous requests and to require exactly one question.

A later rerun progressed beyond many prompt-fix cases, but encountered live provider stream failures in intents 14, 29, and 30. Direct reproduction confirmed intent 14 now previews a dairy-safe ₹184 cart correctly, and intent 29 also returned a live chat stream. Intent 30 repeatedly returned `CHAT_FAILED` and could not be evaluated successfully in that rerun. These rerun interruptions are not converted into benchmark successes.
