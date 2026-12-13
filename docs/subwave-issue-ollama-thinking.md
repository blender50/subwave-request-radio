**Title:** OpenAI-compatible provider pointed at Ollama: Chain-of-thought Off doesn't stop thinking, and tool_choice "required" breaks tool calls once it does

## Summary

With the LLM provider set to **OpenAI-compatible** and the base URL pointing at Ollama's `/v1` endpoint, **Chain-of-thought: Off has no effect**. Auto-detect identifies the server as Ollama, but SUB/WAVE sends the llama.cpp-style no-think fields, and Ollama ignores them. One of them also seems to cancel an operator-set `reasoning_effort: "none"`. Every pick and link then pays for a full thinking pass.

If the thinking is switched off by hand, a second problem appears: with `tool_choice: "required"`, gemma4 on Ollama returns the tool call as raw markup in `content` instead of `tool_calls`.

Switching the same station to the native **Ollama** provider fixes both. Calls went from 5–24 s each to 0.15–2 s.

## Setup

- SUB/WAVE v1.36.0 (Unraid template), controller on one host, Ollama on another (over Tailscale; network round trip ~32 ms, ruled out below)
- Provider: OpenAI-compatible, base URL `http://<ollama-host>:11434/v1`, API behaviour **Auto-detect**, which reports *"Detected: local model (ollama: answers Ollama /api/version)"*
- Model `gemma4:latest`, 100% on GPU, `num_ctx` 16384
- Chain-of-thought: **Off**. Track selection: Agentic Tools, discovery rounds auto (1). Forced tool calls: Required.

## What I saw

- Ollama's log: each `/v1/chat/completions` call took **5–24 s**. The Dash DJ latency p95 sat at **35–45 s**, against a 45 s agent deadline.
- **The network isn't the cause.** A trivial `/api/generate` from the controller host returns in about 0.1 s when Ollama is idle. Ollama's `total_duration` accounts for all but about 0.07 s of the client's time.

## Reproduction

**1. A captured pick request, replayed (Raw request capture → `llm-debug.log`, newest `djAgentPick` body, POSTed unchanged to `/v1/chat/completions`):**

| | |
|---|---|
| prompt_tokens | 4,695 (4,690 cached) |
| completion_tokens | **1,287** |
| `message.reasoning` | **4,235 chars** |
| result | one `done` tool call, 174 chars of arguments |
| time | **13.6 s** |

The request body carried these reasoning fields: `reasoning_effort: "none"` (my Request parameter), `reasoning: {enabled: false}`, `thinking: {type: "disabled"}`, `reasoning_format: "deepseek"`, `chat_template_kwargs: {enable_thinking: false}`, and `tool_choice: "required"`.

**2. A simple question, no tools ("Pick a number between 1 and 10. Reply with only the number."):**

| Body extras | completion_tokens | reasoning chars |
|---|---|---|
| none | 28 | 84 |
| SUB/WAVE's four no-think fields | **128** | **408** |
| `reasoning_effort: "none"` | **2** | **0** |
| `think: false` | 100 | 333 |

On Ollama's OpenAI-compatible endpoint, only `reasoning_effort: "none"` stops thinking. `think: false` only works on the native `/api/chat`.

**3. The same pick request (from step 1) with variations:**

| Variation | Time | completion_tokens | Result |
|---|---|---|---|
| As sent | 13.6 s | 1,287 | valid `done` call, after thinking |
| SUB/WAVE's four no-think fields removed (keeps `reasoning_effort: "none"`, `tool_choice: "required"`) | 0.74 s | 7 | **broken:** `content` is `call:randomSongs{}<tool_call\|><\|tool_response>`, no `tool_calls`, `finish_reason: "stop"` |
| …and `tool_choice: "auto"` | **0.30 s** | 15 | **valid** `tool_calls` (`songsByGenre`) |
| `think: false` added to the original | 16.5 s | 1,574 | thinks |

I didn't isolate which of the four fields cancels `reasoning_effort`. Removing all four was enough.

**4. Native Ollama provider** (same model, host and settings; base URL without `/v1`): calls in Ollama's log dropped to **0.15–2 s**, with picks completing normally.

## Suggestions

Any one of these would have saved me the hunt:

1. **When auto-detect finds Ollama behind OpenAI-compatible, suggest switching to the native Ollama provider**, for example a line under "Detected: local model (ollama…)". It already knows.
2. **Or, for a detected Ollama `/v1`, send what Ollama honours:** `reasoning_effort: "none"` when reasoning is off, without the llama.cpp/OpenRouter fields, and `tool_choice: "auto"` (or no `tool_choice`, as the native Ollama provider does).
3. **Docs:** note that on Ollama's `/v1`, Chain-of-thought: Off only works through `reasoning_effort`, and recommend the native provider for Ollama.

Thanks for SUB/WAVE. The Raw request capture made this easy to pin down.
