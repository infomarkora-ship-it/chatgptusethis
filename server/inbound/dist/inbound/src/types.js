/** Sensible defaults; a client row can override any of them via its safelock jsonb column. */
export const SAFELOCK_DEFAULTS = {
    maxPerHour: 40,
    maxPerDay: 300,
    maxPerLeadPerDay: 12,
    duplicateWindowHours: 24,
    breaker: true,
};
