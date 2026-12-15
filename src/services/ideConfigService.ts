import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';

export interface InstalledOAuthConfig {
  clientId: string;
  clientSecret: string;
  scopes: string[];
  version: string;
}

export interface UserStatusCodec {
  encode(json: Record<string, unknown>): string;
  decode(base64Value: string): Record<string, unknown>;
}

const cachedOAuthConfigs = new Map<string, InstalledOAuthConfig | null>();
const cachedCodecs = new Map<string, UserStatusCodec | null>();

/**
 * Extracts OAuth client credentials, scopes, and IDE version from the installed
 * Antigravity IDE bundle (`out/main.js` and `product.json`) without evaluating IDE code.
 */
export function extractInstalledOAuthConfig(appRoot: string): InstalledOAuthConfig | null {
  if (!appRoot) {
    return null;
  }
  const resolved = path.resolve(appRoot);
  if (cachedOAuthConfigs.has(resolved)) {
    return cachedOAuthConfigs.get(resolved) ?? null;
  }

  try {
    const mainJsPath = path.join(resolved, 'out', 'main.js');
    const productJsonPath = path.join(resolved, 'product.json');
    if (!fs.existsSync(mainJsPath)) {
      cachedOAuthConfigs.set(resolved, null);
      return null;
    }

    const source = fs.readFileSync(mainJsPath, 'utf8');
    const block = source.match(/common\/oauthClient\.js[\s\S]{0,2400}/)?.[0];
    const clientId = block?.match(/"([\w-]+\.apps\.googleusercontent\.com)"/)?.[1];
    const clientSecret = block?.match(/"(GOCSPX-[\w-]+)"/)?.[1];
    const scopes = Array.from(
      (block || '').matchAll(/"(https:\/\/www\.googleapis\.com\/auth\/[\w.-]+)"/g),
    ).map((m) => m[1]);

    if (!clientId || !clientSecret || scopes.length === 0) {
      cachedOAuthConfigs.set(resolved, null);
      return null;
    }

    let version = '0.0.0';
    if (fs.existsSync(productJsonPath)) {
      const product = JSON.parse(fs.readFileSync(productJsonPath, 'utf8')) as {
        ideVersion?: string;
        version?: string;
      };
      version = product.ideVersion || product.version || version;
    }

    const config: InstalledOAuthConfig = {
      clientId,
      clientSecret,
      scopes: Array.from(new Set(scopes)),
      version,
    };
    cachedOAuthConfigs.set(resolved, config);
    return config;
  } catch {
    cachedOAuthConfigs.set(resolved, null);
    return null;
  }
}

/**
 * Dynamically reconstructs the `UserStatus` protobuf codec from embedded
 * `FileDescriptorProto` descriptors inside the installed IDE's `out/main.js`,
 * using the IDE's own `@bufbuild/protobuf` package.
 */
export function loadUserStatusCodecFromAppRoot(appRoot: string): UserStatusCodec | null {
  if (!appRoot) {
    return null;
  }
  const resolved = path.resolve(appRoot);
  if (cachedCodecs.has(resolved)) {
    return cachedCodecs.get(resolved) ?? null;
  }

  try {
    const pkgJson = path.join(resolved, 'package.json');
    const mainJsPath = path.join(resolved, 'out', 'main.js');
    if (!fs.existsSync(pkgJson) || !fs.existsSync(mainJsPath)) {
      cachedCodecs.set(resolved, null);
      return null;
    }

    const requireIde = createRequire(pkgJson);
    const pb = requireIde('@bufbuild/protobuf') as {
      fromBinary: (schema: unknown, bytes: Uint8Array) => unknown;
      toBinary: (schema: unknown, msg: unknown) => Uint8Array;
      fromJson: (schema: unknown, json: unknown, opts?: { ignoreUnknownFields?: boolean }) => unknown;
      toJson: (schema: unknown, msg: unknown) => Record<string, unknown>;
    };
    const { fileDesc } = requireIde('@bufbuild/protobuf/codegenv2') as {
      fileDesc: (data: string, deps: unknown[]) => {
        messages: Array<{ name: string }>;
      };
    };
    const wkt = requireIde('@bufbuild/protobuf/wkt') as Record<string, unknown> & {
      FileDescriptorProtoSchema: unknown;
    };

    const source = fs.readFileSync(mainJsPath, 'utf8');
    const definitions = new Map<
      string,
      {
        data: string;
        proto: { name: string; messageType: Array<{ name: string }> };
        deps: string[];
      }
    >();
    const files = new Map<string, unknown>();

    const wellKnown = Object.values(wkt).filter(
      (v): v is { kind: string; proto: { name: string } } =>
        Boolean(v && typeof v === 'object' && (v as { kind?: string }).kind === 'file'),
    );

    for (const match of source.matchAll(
      /([\w$]+)=[\w$]+\(\{name:"(google\/protobuf\/[^" ]+\.proto)"/g,
    )) {
      const file = wellKnown.find((f) => f.proto.name === match[2]);
      if (file) {
        files.set(match[1], file);
      }
    }

    for (const match of source.matchAll(
      /([\w$]+)=[\w$]+\("([A-Za-z0-9+/=]{100,})"(?:,\[([\w$,]*)\])?\)/g,
    )) {
      try {
        const proto = pb.fromBinary(
          wkt.FileDescriptorProtoSchema,
          Buffer.from(match[2], 'base64'),
        ) as { name?: string; messageType?: Array<{ name: string }> };
        if (proto.name && proto.name.endsWith('.proto')) {
          definitions.set(match[1], {
            data: match[2],
            proto: {
              name: proto.name,
              messageType: proto.messageType ?? [],
            },
            deps: match[3]?.split(',').filter(Boolean) || [],
          });
        }
      } catch {
        // Not a descriptor entry
      }
    }

    const resolve = (id: string): unknown => {
      if (files.has(id)) {
        return files.get(id);
      }
      const def = definitions.get(id);
      if (!def) {
        throw new Error(`Installed IDE schema dependency ${id} is unavailable.`);
      }
      const file = fileDesc(def.data, def.deps.map(resolve));
      files.set(id, file);
      return file;
    };

    const entry = Array.from(definitions.entries()).find(([, d]) =>
      d.proto.messageType.some((m) => m.name === 'UserStatus'),
    );
    if (!entry) {
      cachedCodecs.set(resolved, null);
      return null;
    }

    const file = resolve(entry[0]) as { messages: Array<{ name: string }> };
    const schema = file.messages.find((m) => m.name === 'UserStatus');
    if (!schema) {
      cachedCodecs.set(resolved, null);
      return null;
    }

    const codec: UserStatusCodec = {
      encode(json: Record<string, unknown>): string {
        const cleanJson = JSON.parse(JSON.stringify(json)) as unknown;
        const msg = pb.fromJson(schema, cleanJson, { ignoreUnknownFields: true });
        return Buffer.from(pb.toBinary(schema, msg)).toString('base64');
      },
      decode(base64Value: string): Record<string, unknown> {
        const msg = pb.fromBinary(schema, Buffer.from(base64Value, 'base64'));
        return pb.toJson(schema, msg);
      },
    };

    cachedCodecs.set(resolved, codec);
    return codec;
  } catch {
    cachedCodecs.set(resolved, null);
    return null;
  }
}

export interface CatalogModelEntry {
  displayName?: string;
  model?: string;
  disabled?: boolean;
  supportsImages?: boolean;
  supportedMimeTypes?: Record<string, boolean>;
  beta?: boolean;
  betaWarningMessage?: string;
  tagTitle?: string;
  tagDescription?: string;
  recommended?: boolean;
  description?: string;
  quotaInfo?: { remainingFraction?: number; resetTime?: string };
}

export interface CatalogResponse {
  models?: Record<string, CatalogModelEntry>;
  agentModelSorts?: Array<{
    displayName?: string;
    groups?: Array<{ displayName?: string; modelIds?: string[] }>;
  }>;
  defaultAgentModelId?: string;
}

export function buildUserStatusJson(params: {
  catalog?: CatalogResponse;
  userSettings?: { telemetryEnabled?: boolean; userDataCollectionForceDisabled?: boolean };
  identity: { email: string; name?: string; picture?: string };
  paidTier?: unknown;
}): Record<string, unknown> {
  const { catalog, userSettings, identity, paidTier } = params;
  const models = catalog?.models ?? {};
  const ids = Array.from(
    new Set(
      (catalog?.agentModelSorts ?? [])
        .flatMap((s) => (s.groups ?? []).flatMap((g) => g.modelIds ?? []))
        .filter((id) => Boolean(models[id])),
    ),
  );

  const clientModelConfigs = ids.map((id) => {
    const m = models[id];
    return {
      label: m.displayName,
      modelOrAlias: { model: m.model },
      disabled: m.disabled,
      supportsImages: m.supportsImages,
      supportedMimeTypes: m.supportedMimeTypes,
      isBeta: m.beta,
      betaWarningMessage: m.betaWarningMessage,
      tagTitle: m.tagTitle,
      tagDescription: m.tagDescription,
      isRecommended: m.recommended,
      description: m.description,
      quotaInfo: m.quotaInfo,
    };
  });

  const defaultModel =
    catalog?.defaultAgentModelId && models[catalog.defaultAgentModelId]
      ? {
          defaultOverrideModelConfig: {
            modelOrAlias: { model: models[catalog.defaultAgentModelId].model },
          },
        }
      : {};

  return {
    name: identity.name || identity.email,
    email: identity.email,
    profilePictureUrl: identity.picture || '',
    disableTelemetry: userSettings ? !userSettings.telemetryEnabled : false,
    userDataCollectionForceDisabled: Boolean(userSettings?.userDataCollectionForceDisabled),
    ...(paidTier ? { userTier: paidTier } : {}),
    ...(clientModelConfigs.length > 0
      ? {
          cascadeModelConfigData: {
            clientModelConfigs,
            clientModelSorts: (catalog?.agentModelSorts ?? []).map((s) => ({
              name: s.displayName,
              groups: (s.groups ?? []).map((g) => ({
                groupName: g.displayName,
                modelLabels: (g.modelIds ?? [])
                  .filter((id) => Boolean(models[id]))
                  .map((id) => models[id].displayName),
              })),
            })),
            ...defaultModel,
          },
        }
      : {}),
  };
}
