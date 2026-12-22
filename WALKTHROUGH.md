# AI walkthrough notes

## Why order confirmation is enforced in code

A language model can misread a conversational “yes,” hallucinate a completed order, or be influenced by untrusted menu text. The server therefore creates a random five-minute confirmation tied to one user's exact cart and profile versions. It stores only a keyed hash, compares the snapshot again during placement, and consumes the confirmation atomically with order creation. Genie additionally records when the preview was created and requires a later explicit affirmative message before its `place_order` tool can run. Orders above ₹2,000 or over the user's budget need distinct approval ids.

## How Genie decides to ask or act

The model receives the user request and available tools. It can search restaurants, inspect filtered menus, and edit that user's cart. Tool handlers reuse the same domain rules as REST and MCP. A preview is shown before placement; if required information is missing, Genie should ask one concise question. A refusal from a domain rule is not something the model can override.

## Evaluation workflow

Run `npm run eval:agent` against a seeded database and a configured model provider. The script runs all 40 bundled intents by default (or 25–40 via `EVAL_LIMIT`), records cart state and tool-call traces, and checks dietary/allergen constraints, requested price limits, clarification behavior, and confirmation flow. It reports task success, constraint violations, average tool calls, average latency, usage, and cost when operator-supplied rates are available.

## Failure log and honesty

No live model-backed intent evaluation has been run in this workspace: it has no configured database/provider credentials. Therefore there is not yet a real model-evaluation failure to report, and no success percentage or cost is claimed. After running the evaluator, replace this section with one failing intent's id, the observed violation from the generated JSON report, the code/test change made in response, and the rerun result. Do not use a unit-test result as if it were a live agent evaluation.
