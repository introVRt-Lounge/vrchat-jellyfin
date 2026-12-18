/**
 * Extract Discord snowflake from Cloudflare Access.
 * Prefer JWT custom OIDC claim `id`. If Access trimmed custom claims for cookie size,
 * load the full identity document from /cdn-cgi/access/get-identity.
 * Signature is not re-verified here — Access already gated the request.
 */

import { createHash } from "crypto";
import fetch from "node-fetch";

export interface AccessIdentity {
    discordUserId: string;
    email?: string;
    preferredUsername?: string;
}

export interface AccessRequestLike {
    header(name: string): string | undefined;
}

type IdentityFetcher = (token: string) => Promise<Record<string, unknown> | null>;

const SNOWFLAKE = /^\d{17,20}$/;
const DEFAULT_IDENTITY_URLS = [
    "https://vrchat.introvrtlounge.com/cdn-cgi/access/get-identity",
    // Zero Trust team domain (renamed from introvrtlounge → hg-access).
    "https://hg-access.cloudflareaccess.com/cdn-cgi/access/get-identity",
];

let identityFetcher: IdentityFetcher | null = null;
const identityCache = new Map<string, { expiresAt: number; identity: AccessIdentity | null }>();

function b64urlJson(segment: string): Record<string, unknown> | null {
    try {
        const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
        const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
        const json = Buffer.from(padded + pad, "base64").toString("utf8");
        const parsed = JSON.parse(json);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

function asSnowflake(value: unknown): string | null {
    if (typeof value === "number" && Number.isFinite(value)) {
        const s = String(Math.trunc(value));
        return SNOWFLAKE.test(s) ? s : null;
    }
    if (typeof value === "string") {
        const s = value.trim();
        return SNOWFLAKE.test(s) ? s : null;
    }
    return null;
}

function claimBag(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function pickDiscordId(payload: Record<string, unknown>): string | null {
    const bags = [claimBag(payload.oidc_fields), claimBag(payload.custom), payload];
    for (const bag of bags) {
        if (!bag) continue;
        const found =
            asSnowflake(bag.id) ||
            asSnowflake(bag.discord_id) ||
            asSnowflake(bag.discordId);
        if (found) return found;
    }

    // Some IdP setups put Discord id in sub when using Discord OIDC.
    return asSnowflake(payload.sub);
}

function identityFromPayload(payload: Record<string, unknown>): AccessIdentity | null {
    const discordUserId = pickDiscordId(payload);
    if (!discordUserId) return null;

    const custom = claimBag(payload.custom);
    const oidc = claimBag(payload.oidc_fields);
    const email = typeof payload.email === "string" ? payload.email : undefined;
    const preferredUsername =
        typeof payload.preferred_username === "string"
            ? payload.preferred_username
            : typeof custom?.preferred_username === "string"
              ? String(custom.preferred_username)
              : typeof oidc?.preferred_username === "string"
                ? String(oidc.preferred_username)
                : typeof oidc?.username === "string"
                  ? String(oidc.username)
                  : undefined;

    return { discordUserId, email, preferredUsername };
}

export function decodeAccessJwtPayload(token: string): Record<string, unknown> | null {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    return b64urlJson(parts[1]);
}

function tokenExpired(payload: Record<string, unknown>): boolean {
    const exp = payload.exp;
    return typeof exp === "number" && exp * 1000 < Date.now();
}

export function identityFromAccessJwt(token: string | undefined | null): AccessIdentity | null {
    if (!token || !token.trim()) return null;
    const payload = decodeAccessJwtPayload(token.trim());
    if (!payload) return null;
    if (tokenExpired(payload)) return null;
    return identityFromPayload(payload);
}

export function identityFromAccessIdentity(doc: unknown): AccessIdentity | null {
    const payload = claimBag(doc);
    if (!payload) return null;
    const discordUserId =
        pickDiscordId({
            oidc_fields: payload.oidc_fields,
            custom: payload.custom,
        }) || null;
    if (!discordUserId) return null;
    const fromBags = identityFromPayload({
        email: payload.email,
        oidc_fields: payload.oidc_fields,
        custom: payload.custom,
        id: discordUserId,
    });
    return fromBags;
}

function cookieValue(cookieHeader: string | undefined, name: string): string | undefined {
    if (!cookieHeader) return undefined;
    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        const key = part.slice(0, idx).trim();
        if (key !== name) continue;
        const raw = part.slice(idx + 1).trim();
        if (!raw) return undefined;
        try {
            return decodeURIComponent(raw);
        } catch {
            return raw;
        }
    }
    return undefined;
}

export function accessTokenFromRequest(req: AccessRequestLike): string | undefined {
    const header =
        req.header("cf-access-jwt-assertion") ||
        req.header("Cf-Access-Jwt-Assertion") ||
        undefined;
    if (header && header.trim()) return header.trim();
    const cookie = cookieValue(req.header("cookie") || req.header("Cookie"), "CF_Authorization");
    return cookie && cookie.trim() ? cookie.trim() : undefined;
}

export function identityFromRequestHeaders(headers: {
    get(name: string): string | undefined;
}): AccessIdentity | null {
    const jwt =
        headers.get("cf-access-jwt-assertion") ||
        headers.get("Cf-Access-Jwt-Assertion") ||
        undefined;
    return identityFromAccessJwt(jwt);
}

function identityUrls(): string[] {
    const override = (process.env.CF_ACCESS_IDENTITY_URL || "").trim();
    return override ? [override, ...DEFAULT_IDENTITY_URLS] : DEFAULT_IDENTITY_URLS;
}

async function defaultFetchIdentity(token: string): Promise<Record<string, unknown> | null> {
    for (const url of identityUrls()) {
        try {
            const response = await fetch(url, {
                timeout: 5000,
                headers: {
                    cookie: `CF_Authorization=${token}`,
                    accept: "application/json",
                },
            });
            if (!response.ok) continue;
            const parsed = await response.json();
            if (parsed && typeof parsed === "object") {
                return parsed as Record<string, unknown>;
            }
        } catch {
            continue;
        }
    }
    return null;
}

function cacheKey(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export function configureAccessIdentity(opts: { fetchIdentity?: IdentityFetcher | null }): void {
    identityFetcher = opts.fetchIdentity || null;
    identityCache.clear();
}

export function resetAccessIdentityForTests(): void {
    identityFetcher = null;
    identityCache.clear();
}

async function identityFromAccessEndpoint(token: string): Promise<AccessIdentity | null> {
    const now = Date.now();
    for (const [cachedKey, row] of identityCache) {
        if (row.expiresAt <= now) identityCache.delete(cachedKey);
    }
    const key = cacheKey(token);
    const cached = identityCache.get(key);
    if (cached && cached.expiresAt > now) return cached.identity;

    const fetcher = identityFetcher || defaultFetchIdentity;
    let identity: AccessIdentity | null = null;
    try {
        const doc = await fetcher(token);
        identity = identityFromAccessIdentity(doc);
    } catch {
        identity = null;
    }
    if (identity) {
        identityCache.set(key, { expiresAt: now + 60_000, identity });
    }
    return identity;
}

export async function identityFromRequest(req: AccessRequestLike): Promise<AccessIdentity | null> {
    const token = accessTokenFromRequest(req);
    if (!token) return null;

    const fromJwt = identityFromAccessJwt(token);
    if (fromJwt) return fromJwt;

    const payload = decodeAccessJwtPayload(token);
    if (!payload || tokenExpired(payload)) return null;

    return identityFromAccessEndpoint(token);
}
