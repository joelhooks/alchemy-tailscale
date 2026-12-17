// Effect's TaggedError is a curried class factory, not a constructor call.
/* oxlint-disable unicorn/throw-new-error, max-classes-per-file */
import { Schema } from "effect";

export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", {
  status: Schema.Number,
}) {}
export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {}) {}
export class InvalidResponse extends Schema.TaggedError<InvalidResponse>()("InvalidResponse", {}) {}
export class PreconditionFailed extends Schema.TaggedError<PreconditionFailed>()(
  "PreconditionFailed",
  {},
) {}
export class AdoptionMismatch extends Schema.TaggedError<AdoptionMismatch>()("AdoptionMismatch", {
  id: Schema.optionalKey(Schema.String),
  paths: Schema.Array(Schema.String),
  resource: Schema.String,
}) {
  override get message() {
    const identity = this.id === undefined ? this.resource : `${this.resource} (${this.id})`;
    return `${identity}: adoption or drift mismatch at ${this.paths.join(", ")}; refusing to overwrite live state. Review these fields before adopting or updating.`;
  }
}
export class MissingEtag extends Schema.TaggedError<MissingEtag>()("MissingEtag", {}) {}
export class PolicyValidationFailed extends Schema.TaggedError<PolicyValidationFailed>()(
  "PolicyValidationFailed",
  {},
) {}
export class UnsafeDnsWrite extends Schema.TaggedError<UnsafeDnsWrite>()("UnsafeDnsWrite", {}) {}
export class InvalidSettingsProps extends Schema.TaggedError<InvalidSettingsProps>()(
  "InvalidSettingsProps",
  {},
) {
  override readonly message =
    "Settings props must contain only writable tailnet settings with valid values.";
}
export class UnsafeSettingsOmission extends Schema.TaggedError<UnsafeSettingsOmission>()(
  "UnsafeSettingsOmission",
  { paths: Schema.Array(Schema.String) },
) {
  override get message() {
    return `Cannot unset settings by omission: ${this.paths.join(", ")}. Set explicit values instead.`;
  }
}
export class DeviceLifecycleRefused extends Schema.TaggedError<DeviceLifecycleRefused>()(
  "DeviceLifecycleRefused",
  {
    operation: Schema.Literals(["create", "delete", "changeIdentity"]),
  },
) {}
export class SecretDeliveryFailed extends Schema.TaggedError<SecretDeliveryFailed>()(
  "SecretDeliveryFailed",
  {
    keyId: Schema.String,
  },
) {}
export class KeyReplacementRequired extends Schema.TaggedError<KeyReplacementRequired>()(
  "KeyReplacementRequired",
  {},
) {}
export class InvalidServiceProps extends Schema.TaggedError<InvalidServiceProps>()(
  "InvalidServiceProps",
  {},
) {
  override readonly message = "Service names must use the svc: prefix.";
}
export class InvalidServiceCredentials extends Schema.TaggedError<InvalidServiceCredentials>()(
  "InvalidServiceCredentials",
  {},
) {
  override readonly message =
    "Set both TAILSCALE_SERVICES_OAUTH_CLIENT_ID and TAILSCALE_SERVICES_OAUTH_CLIENT_SECRET, or use TAILSCALE_SERVICES_API_KEY.";
}
export class InsufficientScope extends Schema.TaggedError<InsufficientScope>()(
  "InsufficientScope",
  { scope: Schema.String },
) {
  override get message() {
    return `The OAuth client needs the ${this.scope} scope for this operation.`;
  }
}
export class ServiceHostNotAdvertising extends Schema.TaggedError<ServiceHostNotAdvertising>()(
  "ServiceHostNotAdvertising",
  { deviceId: Schema.String, service: Schema.String },
) {
  override get message() {
    return `Device ${this.deviceId} is not advertising Service ${this.service}; configure it to advertise the Service before managing approval.`;
  }
}
