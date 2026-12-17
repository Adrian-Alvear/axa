# Load test: per-key rate limits

Staging, 10 minutes, 2,000 keys, k6 at 8,000 requests per second.

| Metric | Before | After |
|---|---|---|
| p50 latency | 11.2 ms | 11.6 ms |
| p95 latency | 38.0 ms | 38.8 ms |
| Errors (5xx) | 0.00% | 0.00% |
| Limited (429) | none | 0.34% |

**Result:** the limiter adds under 1 ms at p95 and keeps every key at its plan's limit.

- Redis: one `EVALSHA` per request, 0.21 ms on average.
- Keys over the limit get `429` with `Retry-After`.
