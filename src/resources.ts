// Alchemy resources intentionally share a type/value name; services share a module.
// Effect's `return yield* fail(...)` is a terminal typed failure, not a return value.
/* oxlint-disable no-redeclare, max-classes-per-file, typescript/consistent-return, unicorn/no-useless-undefined */
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Resource } from "alchemy/Resource";
import * as Provider from "alchemy/Provider";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { Credentials, serviceCredentialsFromEnvironment } from "./credentials.ts";
import { ServiceTransport, serviceTransportLayer } from "./transport.ts";
import type { Transport } from "./transport.ts";
import * as Api from "./generated/client.ts";
import { changedPaths, mismatch } from "./mismatch.ts";
import {
  DeviceLifecycleRefused,
  InvalidResponse,
  InsufficientScope,
  InvalidServiceProps,
  InvalidSettingsProps,
  KeyReplacementRequired,
  MissingEtag,
  PolicyValidationFailed,
  SecretDeliveryFailed,
  ServiceHostNotAdvertising,
  UnsafeDnsWrite,
  UnsafeSettingsOmission,
} from "./errors.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Tailscale") {}
export interface PolicyFileProps {
  readonly policy: Api.setPolicyFileInput;
}
export interface PolicyFileAttributes {
  readonly tailnet: string;
  readonly policy: Api.getPolicyFileOutput;
  readonly etag: string | undefined;
}
export type PolicyFile = Resource<
  "Tailscale.PolicyFile",
  PolicyFileProps,
  PolicyFileAttributes,
  never,
  Providers
>;
export const PolicyFile = Resource<PolicyFile>("Tailscale.PolicyFile", {
  defaultRemovalPolicy: "retain",
});

export interface DnsProps {
  readonly configuration: Api.DnsConfiguration;
}
export interface DnsAttributes {
  readonly tailnet: string;
  readonly configuration: Api.DnsConfiguration;
}
export type Dns = Resource<"Tailscale.Dns", DnsProps, DnsAttributes, never, Providers>;
export const Dns = Resource<Dns>("Tailscale.Dns", { defaultRemovalPolicy: "retain" });

export interface SettingsProps {
  readonly settings: Api.updateTailnetSettingsInput;
}
export interface SettingsAttributes {
  readonly tailnet: string;
  readonly settings: Api.updateTailnetSettingsInput;
}
export type Settings = Resource<
  "Tailscale.Settings",
  SettingsProps,
  SettingsAttributes,
  never,
  Providers
>;
export const Settings = Resource<Settings>("Tailscale.Settings", {
  defaultRemovalPolicy: "retain",
});

export interface ServiceProps {
  readonly name: string;
  readonly ports: readonly string[];
  readonly comment?: string;
  readonly tags?: readonly string[];
}
export interface ServiceAttributes {
  readonly tailnet: string;
  readonly name: string;
  readonly addrs: readonly string[];
  readonly _managed: ReturnType<typeof serviceProjection>;
}
export type Service = Resource<
  "Tailscale.Service",
  ServiceProps,
  ServiceAttributes,
  never,
  Providers
>;
export const Service = Resource<Service>("Tailscale.Service", { defaultRemovalPolicy: "retain" });

export interface ServiceHostProps {
  readonly service: string;
  readonly deviceId: string;
}
export interface ServiceHostAttributes {
  readonly service: string;
  readonly deviceId: string;
  readonly approved: boolean;
  readonly autoApproved: boolean;
}
export type ServiceHost = Resource<
  "Tailscale.ServiceHost",
  ServiceHostProps,
  ServiceHostAttributes,
  never,
  Providers
>;
export const ServiceHost = Resource<ServiceHost>("Tailscale.ServiceHost", {
  defaultRemovalPolicy: "destroy",
});

export interface DeviceTagsProps {
  readonly deviceId: string;
  readonly tags: readonly string[];
  readonly authorized?: boolean;
}
export interface DeviceTagsAttributes {
  readonly deviceId: string;
  readonly tags: readonly string[];
  readonly authorized: boolean;
}
export type DeviceTags = Resource<
  "Tailscale.DeviceTags",
  DeviceTagsProps,
  DeviceTagsAttributes,
  never,
  Providers
>;
export const DeviceTags = Resource<DeviceTags>("Tailscale.DeviceTags", {
  defaultRemovalPolicy: "retain",
});

export type AuthKeyProps = Pick<
  Api.createKeyInput,
  "description" | "capabilities" | "expirySeconds"
>;
export interface AuthKeyAttributes {
  readonly tailnet: string;
  readonly id: string;
  readonly created?: string;
  readonly expires?: string;
}
export type AuthKey = Resource<
  "Tailscale.AuthKey",
  AuthKeyProps,
  AuthKeyAttributes,
  never,
  Providers
>;
export const AuthKey = Resource<AuthKey>("Tailscale.AuthKey");

// A sink is deliberately outside resource props/state. Alchemy's encodeState
// unwraps Redacted values, so putting one in attributes would persist plaintext.
export class AuthKeySecrets extends Context.Service<
  AuthKeySecrets,
  {
    readonly capture: (
      id: string,
      secret: Redacted.Redacted,
    ) => Effect.Effect<void, SecretDeliveryFailed>;
  }
>()("Tailscale.AuthKeySecrets") {}

const sameTags = (left: readonly string[], right: readonly string[]) =>
  deepEqual(left.toSorted(), right.toSorted());
const devicePaths = (props: DeviceTagsProps | undefined, live: DeviceTagsAttributes) => [
  ...(props?.deviceId === live.deviceId ? [] : ["deviceId"]),
  ...(props && sameTags(props.tags, live.tags) ? [] : ["tags"]),
  ...(props?.authorized === undefined || props.authorized === live.authorized
    ? []
    : ["authorized"]),
];
const deviceMatches = (props: DeviceTagsProps | undefined, live: DeviceTagsAttributes) =>
  props !== undefined &&
  props.deviceId === live.deviceId &&
  sameTags(props.tags, live.tags) &&
  (props.authorized === undefined || props.authorized === live.authorized);

export const policyFileService = Effect.gen(function* policyFileService() {
  const { tailnet } = yield* Credentials;
  const observe = Effect.fn("PolicyFile.observe")(function* observe() {
    const current = yield* Api.getPolicyFile({ tailnet });
    return { etag: current.etag, policy: current.body, tailnet };
  });
  return {
    delete: () => Effect.void,
    diff: Effect.fn("PolicyFile.diff")(function* policyDiff({ id, news, olds, output }) {
      if (!isResolved(news)) {
        return;
      }
      if (output && deepEqual(olds, news) && !deepEqual(news.policy, output.policy)) {
        return yield* mismatch(
          "Tailscale.PolicyFile",
          changedPaths(news.policy, output.policy, "policy"),
          id,
        );
      }
      // Normal created/updated rows carry recorded attributes, not a fresh read.
      // Observe here as well, so an owned plan cannot hide external drift.
      const live = yield* observe();
      if (!deepEqual(olds?.policy, live.policy)) {
        return yield* mismatch(
          "Tailscale.PolicyFile",
          changedPaths(olds?.policy, live.policy, "policy"),
          id,
        );
      }
      if (!deepEqual(news.policy, live.policy)) {
        return { action: "update" } as const;
      }
    }),
    nuke: { singleton: true },
    read: Effect.fn("PolicyFile.read")(function* program({
      output,
    }: {
      output: PolicyFileAttributes | undefined;
    }) {
      const live = yield* observe();
      return output?.tailnet === tailnet ? live : Unowned(live);
    }),
    reconcile: Effect.fn("PolicyFile.reconcile")(function* program({
      id,
      news,
      olds,
      output,
    }: {
      id?: string;
      news: PolicyFileProps;
      olds: PolicyFileProps | undefined;
      output: PolicyFileAttributes | undefined;
    }) {
      const live = yield* observe();
      if (deepEqual(news.policy, live.policy)) {
        return live;
      }
      // beta.84 cold adoption supplies output but no olds. Never treat the
      // observed output as proof that an initial mutation was authorized.
      if (!olds || !output || output.tailnet !== tailnet) {
        return yield* mismatch(
          "Tailscale.PolicyFile",
          changedPaths(news.policy, live.policy, "policy"),
          id,
        );
      }
      if (!deepEqual(olds.policy, live.policy)) {
        return yield* mismatch(
          "Tailscale.PolicyFile",
          changedPaths(olds.policy, live.policy, "policy"),
          id,
        );
      }
      if (live.etag === undefined || live.etag === "") {
        return yield* Effect.fail(new MissingEtag());
      }
      const validation = yield* Api.validateAndTestPolicyFile({ tailnet }, news.policy).pipe(
        Effect.catchTag("ApiError", (error) =>
          Effect.fail(error.status === 400 ? new PolicyValidationFailed() : error),
        ),
      );
      // Empty {} (or empty HTTP body) is the only affirmative pass. Warnings,
      // failed tests, and unknown diagnostics are all fail-closed.
      if (Object.keys(validation.body).length !== 0) {
        return yield* Effect.fail(new PolicyValidationFailed());
      }
      const updated = yield* Api.setPolicyFile({ tailnet }, news.policy, { "If-Match": live.etag });
      return { etag: updated.etag, policy: updated.body, tailnet };
    }),
  } satisfies Provider.ProviderServiceInput<PolicyFile, Transport, Transport, never, Transport>;
});

export const dnsService = Effect.gen(function* dnsService() {
  const { tailnet } = yield* Credentials;
  const observe = Effect.fn("Dns.observe")(function* observe() {
    const current = yield* Api.getDnsConfiguration({ tailnet });
    return { configuration: current.body, tailnet };
  });
  return {
    delete: () => Effect.void,
    diff: Effect.fn("Dns.diff")(function* dnsDiff({ id, news, olds, output }) {
      if (!isResolved(news)) {
        return;
      }
      if (output && deepEqual(olds, news) && !deepEqual(news.configuration, output.configuration)) {
        return yield* mismatch(
          "Tailscale.Dns",
          changedPaths(news.configuration, output.configuration, "configuration"),
          id,
        );
      }
      const live = yield* observe();
      if (!deepEqual(olds?.configuration, live.configuration)) {
        return yield* mismatch(
          "Tailscale.Dns",
          changedPaths(olds?.configuration, live.configuration, "configuration"),
          id,
        );
      }
      if (!deepEqual(news.configuration, live.configuration)) {
        return { action: "update" } as const;
      }
    }),
    nuke: { singleton: true },
    read: Effect.fn("Dns.read")(function* program({
      output,
    }: {
      output: DnsAttributes | undefined;
    }) {
      const live = yield* observe();
      return output?.tailnet === tailnet ? live : Unowned(live);
    }),
    reconcile: Effect.fn("Dns.reconcile")(function* program({
      id,
      news,
      olds,
      output,
    }: {
      id?: string;
      news: DnsProps;
      olds: DnsProps | undefined;
      output: DnsAttributes | undefined;
    }) {
      const live = yield* observe();
      if (deepEqual(news.configuration, live.configuration)) {
        return live;
      }
      if (!olds || !output || output.tailnet !== tailnet) {
        return yield* mismatch(
          "Tailscale.Dns",
          changedPaths(news.configuration, live.configuration, "configuration"),
          id,
        );
      }
      // The spec documents neither ETag nor If-Match for DNS. Sending a header
      // that may be ignored does not make a fleet-wide overwrite safe.
      return yield* Effect.fail(new UnsafeDnsWrite());
    }),
  } satisfies Provider.ProviderServiceInput<Dns, Transport, Transport, never, Transport>;
});

const decodeSettings = Schema.decodeUnknownEffect(Api.updateTailnetSettingsInput);
const desiredSettings = (settings: unknown) =>
  decodeSettings(settings, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() => new InvalidSettingsProps()),
  );
const settingsMismatch = (expected: unknown, actual: unknown, id?: string) =>
  mismatch("Tailscale.Settings", changedPaths(expected, actual, "settings"), id);
const omittedSettings = (
  news: Api.updateTailnetSettingsInput,
  live: Api.updateTailnetSettingsInput,
) =>
  Object.keys(live)
    .filter((key) => !Object.hasOwn(news, key))
    .toSorted()
    .map((key) => `settings.${key}`);

export const settingsService = Effect.gen(function* settingsService() {
  const { tailnet } = yield* Credentials;
  const attributes = (body: Api.TailnetSettings) =>
    decodeSettings(body).pipe(
      Effect.mapError(() => new InvalidResponse()),
      Effect.map((settings): SettingsAttributes => ({ settings, tailnet })),
    );
  const observe = Effect.fn("Settings.observe")(function* observe() {
    const current = yield* Api.getTailnetSettings({ tailnet });
    return yield* attributes(current.body);
  });
  return {
    delete: () => Effect.void,
    diff: Effect.fn("Settings.diff")(function* settingsDiff({ id, news, olds, output }) {
      if (!isResolved(news)) {
        return;
      }
      const desired = yield* desiredSettings(news.settings);
      if (output && output.tailnet !== tailnet) {
        return yield* mismatch("Tailscale.Settings", ["tailnet"], id);
      }
      // Cold adoption supplies olds=news and a live snapshot. Check it before
      // Alchemy can label the plan adopted. Owned output may be stale.
      if (output && deepEqual(olds, news) && !deepEqual(desired, output.settings)) {
        return yield* settingsMismatch(desired, output.settings, id);
      }
      const live = yield* observe();
      if (!deepEqual(olds?.settings, live.settings)) {
        return yield* settingsMismatch(olds?.settings, live.settings, id);
      }
      const paths = omittedSettings(desired, live.settings);
      if (paths.length > 0) {
        return yield* Effect.fail(new UnsafeSettingsOmission({ paths }));
      }
      if (!deepEqual(desired, live.settings)) {
        return { action: "update" } as const;
      }
    }),
    nuke: { singleton: true },
    read: Effect.fn("Settings.read")(function* program({
      output,
    }: {
      output: SettingsAttributes | undefined;
    }) {
      const live = yield* observe();
      return output?.tailnet === tailnet ? live : Unowned(live);
    }),
    reconcile: Effect.fn("Settings.reconcile")(function* program({
      id,
      news,
      olds,
      output,
    }: {
      id?: string;
      news: SettingsProps;
      olds: SettingsProps | undefined;
      output: SettingsAttributes | undefined;
    }) {
      const desired = yield* desiredSettings(news.settings);
      if (output && output.tailnet !== tailnet) {
        return yield* mismatch("Tailscale.Settings", ["tailnet"], id);
      }
      const live = yield* observe();
      // beta.84 passes no olds during cold adoption even when output exists.
      const expected = olds && output ? olds.settings : desired;
      if (!deepEqual(expected, live.settings)) {
        return yield* settingsMismatch(expected, live.settings, id);
      }
      if (deepEqual(desired, live.settings)) {
        return live;
      }
      const paths = omittedSettings(desired, live.settings);
      if (paths.length > 0) {
        return yield* Effect.fail(new UnsafeSettingsOmission({ paths }));
      }
      const baseline: Readonly<Record<string, unknown>> = live.settings;
      const patch = yield* desiredSettings(
        Object.fromEntries(
          Object.entries<unknown>(desired).filter(
            ([key, value]) => !deepEqual(value, baseline[key]),
          ),
        ),
      );
      const updated = yield* Api.updateTailnetSettings({ tailnet }, patch);
      const result = yield* attributes(updated.body);
      if (!deepEqual(desired, result.settings)) {
        return yield* settingsMismatch(desired, result.settings, id);
      }
      return result;
    }),
  } satisfies Provider.ProviderServiceInput<Settings, Transport, Transport, never, Transport>;
});

const ServiceInfo = Schema.Struct({
  addrs: Schema.optionalKey(Schema.Array(Schema.String)),
  comment: Schema.optionalKey(Schema.String),
  displayName: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  ports: Schema.optionalKey(Schema.Array(Schema.String)),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
});
const ServiceApproval = Schema.Struct({
  approved: Schema.optionalKey(Schema.Boolean),
  autoApproved: Schema.optionalKey(Schema.Boolean),
});
const servicePaths = (expected: unknown, actual: unknown) =>
  changedPaths(expected, actual, "service");
const serviceProjection = (value: ServiceProps) => ({
  name: value.name,
  ports: [...value.ports],
  ...(value.comment === undefined ? {} : { comment: value.comment }),
  ...(value.tags === undefined ? {} : { tags: [...value.tags] }),
});
const serviceResponseProjection = (value: Schema.Schema.Type<typeof ServiceInfo>) => ({
  name: value.name,
  ports: value.ports,
  ...(value.comment === undefined ? {} : { comment: value.comment }),
  ...(value.tags === undefined ? {} : { tags: value.tags }),
});

export const serviceService = Effect.gen(function* serviceService() {
  const { tailnet } = yield* Credentials;
  const transport = yield* ServiceTransport;
  const path = (name: string) =>
    `/tailnet/${encodeURIComponent(tailnet)}/services/${encodeURIComponent(name)}`;
  const observe = Effect.fn("Service.observe")(function* observe(
    name: string,
    managed: ReturnType<typeof serviceProjection>,
  ) {
    const response = yield* transport.request("GET", path(name), undefined, ServiceInfo, {});
    if (response.body.name === undefined || response.body.addrs === undefined) {
      return yield* Effect.fail(new InvalidResponse());
    }
    return { _managed: managed, addrs: response.body.addrs, name: response.body.name, tailnet };
  });
  return {
    delete: () => Effect.void,
    diff: Effect.fn("Service.diff")(function* diff({ id, news, olds, output }) {
      if (!isResolved(news)) {
        return;
      }
      if (!news.name.startsWith("svc:")) {
        return yield* Effect.fail(new InvalidServiceProps());
      }
      const desired = serviceProjection(news);
      if (olds !== undefined && olds.name !== news.name) {
        return yield* mismatch("Tailscale.Service", ["service.name"], id);
      }
      if (output !== undefined && output.tailnet !== tailnet) {
        return yield* mismatch("Tailscale.Service", ["tailnet"], id);
      }
      if (output !== undefined && deepEqual(olds, news) && !deepEqual(desired, output._managed)) {
        return yield* mismatch("Tailscale.Service", servicePaths(desired, output._managed), id);
      }
      const response = yield* transport
        .request("GET", path(news.name), undefined, ServiceInfo, {})
        .pipe(
          Effect.catchTag("ApiError", (error) =>
            error.status === 404 ? Effect.succeed(undefined) : Effect.fail(error),
          ),
        );
      if (response === undefined) {
        return { action: "update" } as const;
      }
      const live = serviceResponseProjection(response.body);
      const expected = olds === undefined ? desired : serviceProjection(olds);
      if (!deepEqual(expected, live)) {
        return yield* mismatch("Tailscale.Service", servicePaths(expected, live), id);
      }
      if (!deepEqual(desired, live)) {
        return { action: "update" } as const;
      }
    }),
    nuke: { singleton: true },
    read: Effect.fn("Service.read")(function* read({ olds, output }) {
      const managed = serviceProjection(olds);
      const live = yield* observe(olds.name, managed).pipe(
        Effect.catchTag("ApiError", (error) =>
          error.status === 404 ? Effect.succeed(undefined) : Effect.fail(error),
        ),
      );
      if (!live) {
        return undefined;
      }
      return output?.tailnet === tailnet ? live : Unowned(live);
    }),
    reconcile: Effect.fn("Service.reconcile")(function* reconcile({ id, news, olds, output }) {
      if (!news.name.startsWith("svc:")) {
        return yield* Effect.fail(new InvalidServiceProps());
      }
      const desired = serviceProjection(news);
      if (olds !== undefined && olds.name !== news.name) {
        return yield* mismatch("Tailscale.Service", ["service.name"], id);
      }
      if (output !== undefined && output.tailnet !== tailnet) {
        return yield* mismatch("Tailscale.Service", ["tailnet"], id);
      }
      const existing = yield* transport
        .request("GET", path(news.name), undefined, ServiceInfo, {})
        .pipe(
          Effect.catchTag("ApiError", (error) =>
            error.status === 404 ? Effect.succeed(undefined) : Effect.fail(error),
          ),
        );
      if (existing === undefined) {
        yield* transport.request("PUT", path(news.name), desired, ServiceInfo, {});
        const created = yield* observe(news.name, desired);
        return created;
      }
      const live = serviceResponseProjection(existing.body);
      const expected =
        olds !== undefined && output !== undefined ? serviceProjection(olds) : desired;
      if (!deepEqual(expected, live)) {
        return yield* mismatch("Tailscale.Service", servicePaths(expected, live), id);
      }
      if (deepEqual(desired, live)) {
        if (existing.body.name === undefined || existing.body.addrs === undefined) {
          return yield* Effect.fail(new InvalidResponse());
        }
        return { _managed: desired, addrs: existing.body.addrs, name: existing.body.name, tailnet };
      }
      yield* transport.request("PUT", path(news.name), desired, ServiceInfo, {});
      const actual = yield* transport.request("GET", path(news.name), undefined, ServiceInfo, {});
      const projected = serviceResponseProjection(actual.body);
      if (!deepEqual(desired, projected)) {
        return yield* mismatch("Tailscale.Service", servicePaths(desired, projected), id);
      }
      if (actual.body.name === undefined || actual.body.addrs === undefined) {
        return yield* Effect.fail(new InvalidResponse());
      }
      return { _managed: desired, addrs: actual.body.addrs, name: actual.body.name, tailnet };
    }),
  } satisfies Provider.ProviderServiceInput<
    Service,
    ServiceTransport,
    ServiceTransport,
    never,
    ServiceTransport
  >;
});

export const serviceHostService = Effect.gen(function* serviceHostService() {
  const { tailnet } = yield* Credentials;
  const transport = yield* ServiceTransport;
  const path = (service: string, deviceId: string) =>
    `/tailnet/${encodeURIComponent(tailnet)}/services/${encodeURIComponent(service)}/device/${encodeURIComponent(deviceId)}/approved`;
  const read = (service: string, deviceId: string) =>
    transport.request("GET", path(service, deviceId), undefined, ServiceApproval, {}).pipe(
      // Effect's typed boundary mapper is the appropriate error adapter here.
      // oxlint-disable-next-line promise/prefer-await-to-callbacks
      Effect.mapError((error) => {
        if (error._tag === "ApiError" && error.status === 403) {
          return new InsufficientScope({ scope: "devices:core" });
        }
        if (error._tag === "ApiError" && error.status === 400) {
          return new ServiceHostNotAdvertising({ deviceId, service });
        }
        return error;
      }),
      Effect.flatMap(({ body }) =>
        body.approved === undefined
          ? Effect.fail(new InvalidResponse())
          : Effect.succeed({
              approved: body.approved,
              autoApproved: body.autoApproved ?? false,
              deviceId,
              service,
            }),
      ),
    );
  const set = (service: string, deviceId: string, approved: boolean) =>
    transport.request("POST", path(service, deviceId), { approved }, ServiceApproval, {}).pipe(
      // Effect's typed boundary mapper is the appropriate error adapter here.
      // oxlint-disable-next-line promise/prefer-await-to-callbacks
      Effect.mapError((error) => {
        if (error._tag === "ApiError" && error.status === 403) {
          return new InsufficientScope({ scope: "devices:core" });
        }
        if (error._tag === "ApiError" && error.status === 400) {
          return new ServiceHostNotAdvertising({ deviceId, service });
        }
        return error;
      }),
    );
  return {
    delete: Effect.fn("ServiceHost.delete")(function* deleteServiceHost({ output }) {
      yield* set(output.service, output.deviceId, false);
    }),
    diff: Effect.fn("ServiceHost.diff")(function* diff({ news, olds }) {
      if (!isResolved(news)) {
        return;
      }
      const live = yield* read(news.service, news.deviceId);
      if (
        olds !== undefined &&
        (olds.service !== news.service || olds.deviceId !== news.deviceId)
      ) {
        return yield* mismatch("Tailscale.ServiceHost", ["service", "deviceId"]);
      }
      if (live.approved) {
        return;
      }
      return { action: "update" } as const;
    }),
    nuke: { singleton: true },
    read: Effect.fn("ServiceHost.read")(function* readServiceHost({ olds, output }) {
      const identity = output ?? olds;
      if (identity === undefined) {
        return undefined;
      }
      const live = yield* read(identity.service, identity.deviceId);
      return output === undefined ? Unowned(live) : live;
    }),
    reconcile: Effect.fn("ServiceHost.reconcile")(function* reconcile({ news, olds }) {
      if (
        olds !== undefined &&
        (olds.service !== news.service || olds.deviceId !== news.deviceId)
      ) {
        return yield* mismatch("Tailscale.ServiceHost", ["service", "deviceId"]);
      }
      const live = yield* read(news.service, news.deviceId);
      if (live.approved) {
        return live;
      }
      yield* set(news.service, news.deviceId, true);
      return yield* read(news.service, news.deviceId);
    }),
  } satisfies Provider.ProviderServiceInput<
    ServiceHost,
    ServiceTransport,
    ServiceTransport,
    never,
    ServiceTransport,
    ServiceTransport
  >;
});

export const deviceTagsService = Effect.sync(() => {
  const observe = Effect.fn("DeviceTags.observe")(function* observe(deviceId: string) {
    const current = yield* Api.getDevice({ deviceId }).pipe(
      Effect.catchTag("ApiError", (error) =>
        Effect.fail(
          error.status === 404 ? new DeviceLifecycleRefused({ operation: "create" }) : error,
        ),
      ),
    );
    if (current.body.authorized === undefined) {
      return yield* Effect.fail(new InvalidResponse());
    }
    return { authorized: current.body.authorized, deviceId, tags: current.body.tags ?? [] };
  });
  return {
    delete: () => Effect.void,
    diff: Effect.fn("DeviceTags.diff")(function* program({ id, news, olds, output }) {
      if (!isResolved(news)) {
        return;
      }
      if (output && news.deviceId !== output.deviceId) {
        return yield* Effect.fail(new DeviceLifecycleRefused({ operation: "changeIdentity" }));
      }
      if (output && deepEqual(olds, news) && !deviceMatches(news, output)) {
        return yield* mismatch("Tailscale.DeviceTags", devicePaths(news, output), id);
      }
      const live = yield* observe(news.deviceId);
      if (!deviceMatches(olds, live)) {
        return yield* mismatch("Tailscale.DeviceTags", devicePaths(olds, live), id);
      }
      if (!deviceMatches(news, live)) {
        return { action: "update" } as const;
      }
    }),
    nuke: { skip: true },
    read: Effect.fn("DeviceTags.read")(function* program({
      olds,
      output,
    }: {
      olds: DeviceTagsProps | undefined;
      output: DeviceTagsAttributes | undefined;
    }) {
      const deviceId = output?.deviceId ?? olds?.deviceId;
      if (deviceId === undefined || deviceId === "") {
        return undefined;
      }
      const live = yield* observe(deviceId);
      return output ? live : Unowned(live);
    }),
    reconcile: Effect.fn("DeviceTags.reconcile")(function* program({
      id,
      news,
      olds,
      output,
    }: {
      id?: string;
      news: DeviceTagsProps;
      olds: DeviceTagsProps | undefined;
      output: DeviceTagsAttributes | undefined;
    }) {
      if (
        (output && output.deviceId !== news.deviceId) ||
        (olds && olds.deviceId !== news.deviceId)
      ) {
        return yield* Effect.fail(new DeviceLifecycleRefused({ operation: "changeIdentity" }));
      }
      const live = yield* observe(news.deviceId);
      const matches =
        sameTags(live.tags, news.tags) &&
        (news.authorized === undefined || live.authorized === news.authorized);
      if (matches) {
        return live;
      }
      if (!olds || !output) {
        return yield* mismatch("Tailscale.DeviceTags", devicePaths(news, live), id);
      }
      if (
        !sameTags(live.tags, olds.tags) ||
        (olds.authorized !== undefined && live.authorized !== olds.authorized)
      ) {
        return yield* mismatch("Tailscale.DeviceTags", devicePaths(olds, live), id);
      }
      if (!sameTags(news.tags, live.tags)) {
        yield* Api.setDeviceTags({ deviceId: news.deviceId }, { tags: [...news.tags] });
      }
      if (news.authorized !== undefined && news.authorized !== live.authorized) {
        yield* Api.authorizeDevice({ deviceId: news.deviceId }, { authorized: news.authorized });
      }
      return yield* observe(news.deviceId);
    }),
  } satisfies Provider.ProviderServiceInput<DeviceTags, Transport, Transport, never, Transport>;
});

export const authKeyService = Effect.gen(function* authKeyService() {
  const { tailnet } = yield* Credentials;
  const attributes = (key: Api.Key): Effect.Effect<AuthKeyAttributes, InvalidResponse> => {
    if (key.id === undefined || key.id === "") {
      return Effect.fail(new InvalidResponse());
    }
    return Effect.succeed({
      id: key.id,
      tailnet,
      ...(key.created === undefined ? {} : { created: key.created }),
      ...(key.expires === undefined ? {} : { expires: key.expires }),
    });
  };
  return {
    delete: Effect.fn("AuthKey.delete")(function* program({
      output,
    }: {
      output: AuthKeyAttributes;
    }) {
      if (output.tailnet !== tailnet) {
        return yield* mismatch("Tailscale.AuthKey", ["tailnet"]);
      }
      yield* Api.deleteKey({ keyId: output.id, tailnet }).pipe(
        Effect.catchTag("ApiError", (error) =>
          error.status === 404 ? Effect.void : Effect.fail(error),
        ),
      );
    }),
    diff: ({ news, olds, output }) =>
      Effect.sync(() => {
        if (isResolved(news) && output && !deepEqual(news, olds)) {
          return { action: "replace" } as const;
        }
      }),
    read: Effect.fn("AuthKey.read")(function* program({
      output,
    }: {
      output: AuthKeyAttributes | undefined;
    }) {
      if (!output) {
        return undefined;
      }
      if (output.tailnet !== tailnet) {
        return yield* mismatch("Tailscale.AuthKey", ["tailnet"]);
      }
      const key = yield* Api.getKey({ keyId: output.id, tailnet }).pipe(
        Effect.catchTag("ApiError", (error) =>
          error.status === 404 ? Effect.succeed(undefined) : Effect.fail(error),
        ),
      );
      if (!key || key.body.invalid === true) {
        return undefined;
      }
      return yield* attributes(key.body);
    }),
    reconcile: Effect.fn("AuthKey.reconcile")(function* program({
      news,
      olds,
      output,
    }: {
      news: AuthKeyProps;
      olds: AuthKeyProps | undefined;
      output: AuthKeyAttributes | undefined;
    }) {
      if (output) {
        if (output.tailnet !== tailnet) {
          return yield* mismatch("Tailscale.AuthKey", ["tailnet"]);
        }
        if (!deepEqual(news, olds)) {
          return yield* Effect.fail(new KeyReplacementRequired());
        }
        return output;
      }
      const sink = yield* Effect.serviceOption(AuthKeySecrets);
      if (Option.isNone(sink)) {
        return yield* Effect.fail(new SecretDeliveryFailed({ keyId: "not-created" }));
      }
      const created = yield* Api.createKey({ tailnet }, { ...news, keyType: "auth" });
      const attrs = yield* attributes(created.body);
      if (created.body.key === undefined || created.body.key === "") {
        return yield* Effect.fail(new InvalidResponse());
      }
      yield* sink.value.capture(attrs.id, Redacted.make(created.body.key));
      return attrs;
    }),
  } satisfies Provider.ProviderServiceInput<AuthKey, Transport, never, never, Transport, Transport>;
});

export const PolicyFileProvider = () => Provider.effect(PolicyFile, policyFileService);
export const DnsProvider = () => Provider.effect(Dns, dnsService);
export const SettingsProvider = () => Provider.effect(Settings, settingsService);
export const ServiceProvider = () => Provider.effect(Service, serviceService);
export const ServiceHostProvider = () => Provider.effect(ServiceHost, serviceHostService);
export const DeviceTagsProvider = () => Provider.effect(DeviceTags, deviceTagsService);
export const AuthKeyProvider = () => Provider.effect(AuthKey, authKeyService);
export const providerLayer = () =>
  Layer.effect(
    Providers,
    Provider.collection([PolicyFile, Dns, Settings, Service, ServiceHost, DeviceTags, AuthKey]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        PolicyFileProvider(),
        DnsProvider(),
        SettingsProvider(),
        ServiceProvider(),
        ServiceHostProvider(),
        DeviceTagsProvider(),
        AuthKeyProvider(),
      ),
    ),
    Layer.provide(
      Layer.mergeAll(serviceTransportLayer.pipe(Layer.provide(serviceCredentialsFromEnvironment))),
    ),
  );
