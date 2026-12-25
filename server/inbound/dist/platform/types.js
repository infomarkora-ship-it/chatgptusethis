export class PlatformError extends Error {
    status;
    retryable;
    retryAfterMs;
    /** status 0 = network failure. retryAfterMs comes from a 429 Retry-After header when present. */
    constructor(message, status, retryable, retryAfterMs) {
        super(message);
        this.status = status;
        this.retryable = retryable;
        this.retryAfterMs = retryAfterMs;
    }
}
