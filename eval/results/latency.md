## Assistance latency

Model: qwen2.5:7b via local Ollama. 7 sample paragraphs × 2 repeats per mode, after one warm-up request. Round trip measured from the client.

| Mode | Requests | Median | p90 | Max | Median reply length (chars) |
|---|---|---|---|---|---|
| simplify | 14 | 2.51 s | 3.29 s | 3.82 s | 225 |
| explain | 14 | 2.44 s | 2.71 s | 3.06 s | 262 |
| define | 14 | 4.18 s | 5.15 s | 5.31 s | 355 |
