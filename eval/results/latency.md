## Assistance latency

Model: openai/gpt-oss-20b via groq. 7 sample paragraphs × 1 repeats per mode, after one warm-up request. Round trip measured from the client.

| Mode | Requests | Median | p90 | Max | Median reply length (chars) |
|---|---|---|---|---|---|
| simplify | 7 | 0.54 s | 0.64 s | 0.71 s | 274 |
| explain | 7 | 0.54 s | 0.85 s | 0.88 s | 360 |
| define | 5 | 0.53 s | 0.67 s | 0.70 s | 420 |
