import { existsSync, readFileSync } from "node:fs";
import { ServiceError } from "../errors.ts";

export interface AuthProviderConfig {
  id: string;
  label: string;
  /** Server-to-server base URL of the identity platform (sandbox-platform). */
  platformUrl: string;
  /** Public URL shown in login/register links. Optional. */
  publicUrl?: string;
  /** Trust this provider's `role=admin` as AgentHUB admin. Default false for explicit configs. */
  trustedAdmins?: boolean;
  enabled?: boolean;
}

export interface AuthProvider {
  id: string;
  label: string;
  platformUrl: string;
  publicUrl: string | null;
  trustedAdmins: boolean;
  enabled: boolean;
}

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function normalizeHttpUrl(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`${field} is required`);
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`${field} must be a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${field} must use http or https`);
  }
  if (parsed.username || parsed.password) throw new Error(`${field} must not contain credentials`);
  if (parsed.search || parsed.hash) throw new Error(`${field} must not contain query or hash`);
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function parseProvider(raw: unknown, explicit: boolean): AuthProvider {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("provider entry must be an object");
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
  if (!PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(`provider id must match ${PROVIDER_ID_PATTERN.source}: ${JSON.stringify(record.id)}`);
  }
  const label = typeof record.label === "string" && record.label.trim() ? record.label.trim().slice(0, 80) : id;
  const platformUrl = normalizeHttpUrl(record.platformUrl ?? record.url, `provider ${id} platformUrl`);
  const publicUrl =
    typeof record.publicUrl === "string" && record.publicUrl.trim()
      ? normalizeHttpUrl(record.publicUrl, `provider ${id} publicUrl`)
      : null;
  const trustedAdmins =
    typeof record.trustedAdmins === "boolean" ? record.trustedAdmins : explicit ? false : true;
  const enabled = record.enabled === undefined ? true : record.enabled === true;
  return { id, label, platformUrl, publicUrl, trustedAdmins, enabled };
}

/**
 * Resolve the identity-provider registry.
 *
 * Order: explicit options.authProviders → AGENTHUB_AUTH_PROVIDERS_FILE →
 * AGENTHUB_AUTH_PROVIDERS (JSON array) → legacy single platform
 * (AGENTHUB_PLATFORM_URL / AGENTHUB_PLATFORM_PUBLIC_URL) as provider `default`.
 *
 * The legacy single-platform provider keeps `trustedAdmins: true` so existing
 * deployments (where the one platform is the company identity source) keep the
 * old global-admin behavior. Explicit multi-provider configs default to
 * `trustedAdmins: false`; an operator must opt a provider in.
 */
export function resolveAuthProviders(input: {
  authProviders?: AuthProviderConfig[];
  platformUrl?: string;
  platformPublicUrl?: string;
} = {}): AuthProvider[] {
  let rawList: unknown = input.authProviders;
  if (rawList === undefined) {
    const filePath = process.env.AGENTHUB_AUTH_PROVIDERS_FILE?.trim();
    if (filePath) {
      if (!existsSync(filePath)) throw new Error(`AGENTHUB_AUTH_PROVIDERS_FILE not found: ${filePath}`);
      try {
        rawList = JSON.parse(readFileSync(filePath, "utf8"));
      } catch (error) {
        throw new Error(`AGENTHUB_AUTH_PROVIDERS_FILE is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (process.env.AGENTHUB_AUTH_PROVIDERS?.trim()) {
      try {
        rawList = JSON.parse(process.env.AGENTHUB_AUTH_PROVIDERS);
      } catch (error) {
        throw new Error(`AGENTHUB_AUTH_PROVIDERS is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  let providers: AuthProvider[];
  if (rawList !== undefined) {
    const list = Array.isArray(rawList)
      ? rawList
      : rawList && typeof rawList === "object" && Array.isArray((rawList as { providers?: unknown }).providers)
        ? (rawList as { providers: unknown[] }).providers
        : null;
    if (!list) throw new Error("auth providers config must be an array or { providers: [...] }");
    providers = list.map((entry) => parseProvider(entry, true));
  } else {
    const platformUrl = input.platformUrl ?? process.env.AGENTHUB_PLATFORM_URL ?? "http://127.0.0.1:3000";
    const publicUrl = input.platformPublicUrl ?? process.env.AGENTHUB_PLATFORM_PUBLIC_URL ?? "";
    providers = [
      parseProvider(
        {
          id: "default",
          label: "Agent 平台",
          platformUrl,
          ...(publicUrl ? { publicUrl } : {}),
          trustedAdmins: true,
          enabled: true,
        },
        false,
      ),
    ];
  }
  const seen = new Set<string>();
  for (const provider of providers) {
    if (seen.has(provider.id)) throw new Error(`duplicate auth provider id: ${provider.id}`);
    seen.add(provider.id);
  }
  const enabled = providers.filter((provider) => provider.enabled);
  if (enabled.length === 0) throw new Error("at least one auth provider must be enabled");
  return enabled;
}

export function findAuthProvider(providers: AuthProvider[], id: string | null | undefined): AuthProvider | null {
  if (!id) return null;
  return providers.find((provider) => provider.id === id.trim().toLowerCase()) ?? null;
}

export function requireAuthProvider(providers: AuthProvider[], id: string | null | undefined): AuthProvider {
  const raw = typeof id === "string" ? id.trim().toLowerCase() : "";
  if (raw) {
    const found = findAuthProvider(providers, raw);
    if (!found) {
      throw new ServiceError(400, `未知的身份平台：${raw}`, {
        code: "unknown_provider",
        details: { providers: providers.map((provider) => provider.id) },
      });
    }
    return found;
  }
  if (providers.length === 1) return providers[0];
  throw new ServiceError(400, "存在多个身份平台，请指定 provider", {
    code: "provider_required",
    details: { providers: providers.map((provider) => provider.id) },
  });
}
