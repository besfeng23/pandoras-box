"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RuntimeRateLimitClient = exports.RuntimeRateLimitError = void 0;
const zod_1 = require("zod");
const DEFAULT_CONTROL_URL = 'https://ezevdupejriywcwqaskl.supabase.co/functions/v1/mcpmaster-supabase-control';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_RESPONSE_BYTES = 64000;
const DEFAULT_RESERVATION_BATCH_SIZE = 5;
const RateLimitInputSchema = zod_1.z.object({
    keyHash: zod_1.z.string().regex(/^[0-9a-f]{64}$/),
    limit: zod_1.z.number().int().min(1).max(10000),
    windowSeconds: zod_1.z.number().int().min(1).max(3600),
});
const RateLimitResultSchema = zod_1.z.object({
    allowed: zod_1.z.boolean(),
    limit: zod_1.z.number().int().positive(),
    remaining: zod_1.z.number().int().nonnegative(),
    count: zod_1.z.number().int().positive(),
    resetAt: zod_1.z.string().min(1),
    windowSeconds: zod_1.z.number().int().positive(),
    reserved: zod_1.z.number().int().min(0).max(DEFAULT_RESERVATION_BATCH_SIZE).optional(),
});
const RateLimitResponseSchema = zod_1.z.object({
    ok: zod_1.z.literal(true),
    rateLimit: RateLimitResultSchema,
});
class RuntimeRateLimitError extends Error {
    constructor(message, status) {
        super(message);
        this.name = 'RuntimeRateLimitError';
        this.status = status;
    }
}
exports.RuntimeRateLimitError = RuntimeRateLimitError;
function validatedEndpoint(raw) {
    const endpoint = new URL(raw);
    if (endpoint.protocol !== 'https:'
        || endpoint.hostname !== 'ezevdupejriywcwqaskl.supabase.co'
        || endpoint.pathname !== '/functions/v1/mcpmaster-supabase-control'
        || endpoint.username
        || endpoint.password
        || endpoint.search
        || endpoint.hash) {
        throw new RuntimeRateLimitError('Runtime rate limit endpoint is not trusted');
    }
    return endpoint.toString();
}
class RuntimeRateLimitClient {
    constructor(options = {}) {
        this.endpoint = validatedEndpoint(options.endpoint || DEFAULT_CONTROL_URL);
        this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
        this.maxResponseBytes = options.maxResponseBytes || DEFAULT_MAX_RESPONSE_BYTES;
        this.fetchFn = options.fetchFn || globalThis.fetch;
        this.batchSize = Number.isInteger(options.batchSize)
            && options.batchSize >= 1
            && options.batchSize <= DEFAULT_RESERVATION_BATCH_SIZE
            ? options.batchSize
            : DEFAULT_RESERVATION_BATCH_SIZE;
        this.now = typeof options.now === 'function' ? options.now : Date.now;
        this.reservations = new Map();
        this.pendingReservations = new Map();
    }
    async consume(vercelOidcToken, input) {
        const token = vercelOidcToken?.trim();
        if (!token || token.length < 20) {
            throw new RuntimeRateLimitError('Vercel OIDC runtime token is required');
        }
        let validatedInput;
        try {
            validatedInput = RateLimitInputSchema.parse(input);
        }
        catch (error) {
            if (error instanceof zod_1.z.ZodError) {
                throw new RuntimeRateLimitError('Runtime rate limit request is invalid');
            }
            throw error;
        }
        const reservationKey = `${validatedInput.keyHash}:${validatedInput.limit}:${validatedInput.windowSeconds}`;
        const now = this.now();
        let cached = this.reservations.get(reservationKey);
        if (cached && cached.resetAtMs <= now) {
            this.reservations.delete(reservationKey);
            cached = undefined;
        }
        if (cached && cached.localRemaining > 0) {
            return this.consumeReserved(cached);
        }
        if (this.reservations.size > 10000) {
            for (const [key, value] of this.reservations.entries()) {
                if (value.resetAtMs <= now) this.reservations.delete(key);
            }
        }
        let pending = this.pendingReservations.get(reservationKey);
        if (!pending) {
            const batchSize = Math.min(this.batchSize, validatedInput.limit);
            pending = this.requestReservation(token, validatedInput, batchSize)
                .then((result) => {
                    const reserved = result.reserved ?? (result.allowed ? 1 : 0);
                    if (result.allowed && reserved > 0) {
                        const resetAtMs = Date.parse(result.resetAt);
                        if (!Number.isFinite(resetAtMs) || resetAtMs <= this.now()) {
                            throw new RuntimeRateLimitError('Runtime rate limit returned an invalid reservation expiry');
                        }
                        this.reservations.set(reservationKey, {
                            limit: result.limit,
                            remaining: result.remaining,
                            count: result.count,
                            resetAt: result.resetAt,
                            resetAtMs,
                            windowSeconds: result.windowSeconds,
                            reserved,
                            localRemaining: reserved,
                        });
                    }
                    return result;
                })
                .finally(() => {
                    if (this.pendingReservations.get(reservationKey) === pending) {
                        this.pendingReservations.delete(reservationKey);
                    }
                });
            this.pendingReservations.set(reservationKey, pending);
        }
        const result = await pending;
        if (!result.allowed) return result;
        return this.consume(vercelOidcToken, validatedInput);
    }
    consumeReserved(reservation) {
        reservation.localRemaining -= 1;
        return {
            allowed: true,
            limit: reservation.limit,
            // The remote count includes every reserved token, including this instance's
            // unused local tokens. Keep headers conservative rather than overstate quota.
            remaining: reservation.remaining,
            count: reservation.count,
            resetAt: reservation.resetAt,
            windowSeconds: reservation.windowSeconds,
            reserved: reservation.reserved,
        };
    }
    async requestReservation(token, input, batchSize) {
        const encoded = JSON.stringify({
            action: 'runtime_rate_limit_consume',
            ...input,
            batchSize,
        });
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const response = await this.fetchFn(this.endpoint, {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${token}`,
                    'content-type': 'application/json',
                    accept: 'application/json',
                },
                body: encoded,
                signal: controller.signal,
                redirect: 'error',
            });
            const declaredLength = Number(response.headers?.get('content-length') || '0');
            if (Number.isFinite(declaredLength) && declaredLength > this.maxResponseBytes) {
                throw new RuntimeRateLimitError('Runtime rate limit response is too large');
            }
            const body = await response.text();
            if (Buffer.byteLength(body, 'utf8') > this.maxResponseBytes) {
                throw new RuntimeRateLimitError('Runtime rate limit response is too large');
            }
            if (!response.ok) {
                throw new RuntimeRateLimitError(`Runtime rate limit request failed with status ${response.status}`, response.status);
            }
            let parsed;
            try {
                parsed = JSON.parse(body);
            }
            catch {
                throw new RuntimeRateLimitError('Runtime rate limit returned invalid JSON');
            }
            return RateLimitResponseSchema.parse(parsed).rateLimit;
        }
        catch (error) {
            if (error instanceof RuntimeRateLimitError)
                throw error;
            if (error instanceof zod_1.z.ZodError) {
                throw new RuntimeRateLimitError('Runtime rate limit returned an invalid response');
            }
            if (error instanceof Error && error.name === 'AbortError') {
                throw new RuntimeRateLimitError('Runtime rate limit request timed out');
            }
            throw new RuntimeRateLimitError('Runtime rate limit request failed');
        }
        finally {
            clearTimeout(timeout);
        }
    }
}
exports.RuntimeRateLimitClient = RuntimeRateLimitClient;
//# sourceMappingURL=runtime-rate-limit-client.js.map
