/* oxlint-disable max-classes-per-file */
import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import { ApiError, InvalidResponse, InvalidServiceCredentials, TransportError } from "./errors.ts";

export interface CredentialSet {
  readonly tailnet: string;
  readonly token: () => Effect.Effect<
    Redacted.Redacted,
    ApiError | InvalidResponse | TransportError
  >;
}
export class Credentials extends Context.Service<Credentials, CredentialSet>()(
  "Tailscale.Credentials",
) {}
export class ServiceCredentials extends Context.Service<ServiceCredentials, CredentialSet>()(
  "Tailscale.ServiceCredentials",
) {}

// /oauth/token is documented in Tailscale's authentication prose, not as an
// operation in the vendored OpenAPI paths. Tokens are obtained per request;
// this avoids stale-token retries (especially around non-idempotent writes).
export const credentialsFromEnvironment = Layer.effect(
  Credentials,
  Effect.gen(function* credentialsFromEnvironment() {
    const tailnet = yield* Config.NonEmptyString("TAILSCALE_TAILNET");
    const apiKey = yield* Config.option(Config.Redacted("TAILSCALE_API_KEY"));
    const http = yield* HttpClient.HttpClient;
    if (Option.isSome(apiKey)) {
      return Credentials.of({ tailnet, token: () => Effect.succeed(apiKey.value) });
    }
    const clientId = yield* Config.NonEmptyString("TAILSCALE_OAUTH_CLIENT_ID");
    const clientSecret = yield* Config.Redacted("TAILSCALE_OAUTH_CLIENT_SECRET");
    const token = Effect.fn("Tailscale.oauthToken")(function* token() {
      const response = yield* http
        .execute(
          Request.post("https://api.tailscale.com/api/v2/oauth/token").pipe(
            Request.bodyUrlParams({
              client_id: clientId,
              client_secret: Redacted.value(clientSecret),
              grant_type: "client_credentials",
            }),
          ),
        )
        .pipe(Effect.mapError(() => new TransportError()));
      if (response.status < 200 || response.status >= 300) {
        return yield* Effect.fail(new ApiError({ status: response.status }));
      }
      const json = yield* response.json.pipe(Effect.mapError(() => new InvalidResponse()));
      const result = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ access_token: Schema.NonEmptyString }),
      )(json).pipe(Effect.mapError(() => new InvalidResponse()));
      return Redacted.make(result.access_token);
    });
    return Credentials.of({ tailnet, token });
  }),
);

// By default Services reuse the package credentials. Set the TAILSCALE_SERVICES_*
// variables to use a separate OAuth client whose grant is limited to Services.
export const serviceCredentialsFromEnvironment = Layer.effect(
  ServiceCredentials,
  Effect.gen(function* serviceCredentialsFromEnvironment() {
    const fallback = yield* Credentials;
    const apiKey = yield* Config.option(Config.Redacted("TAILSCALE_SERVICES_API_KEY"));
    const clientId = yield* Config.option(
      Config.NonEmptyString("TAILSCALE_SERVICES_OAUTH_CLIENT_ID"),
    );
    const clientSecret = yield* Config.option(
      Config.Redacted("TAILSCALE_SERVICES_OAUTH_CLIENT_SECRET"),
    );
    if (Option.isSome(apiKey)) {
      return ServiceCredentials.of({
        tailnet: fallback.tailnet,
        token: () => Effect.succeed(apiKey.value),
      });
    }
    if (Option.isNone(clientId) && Option.isNone(clientSecret)) {
      return ServiceCredentials.of(fallback);
    }
    if (Option.isNone(clientId) || Option.isNone(clientSecret)) {
      return yield* Effect.fail(new InvalidServiceCredentials());
    }
    const http = yield* HttpClient.HttpClient;
    const token = Effect.fn("Tailscale.servicesOAuthToken")(function* servicesOAuthToken() {
      const response = yield* http
        .execute(
          Request.post("https://api.tailscale.com/api/v2/oauth/token").pipe(
            Request.bodyUrlParams({
              client_id: clientId.value,
              client_secret: Redacted.value(clientSecret.value),
              grant_type: "client_credentials",
            }),
          ),
        )
        .pipe(Effect.mapError(() => new TransportError()));
      if (response.status < 200 || response.status >= 300) {
        return yield* Effect.fail(new ApiError({ status: response.status }));
      }
      const json = yield* response.json.pipe(Effect.mapError(() => new InvalidResponse()));
      const result = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ access_token: Schema.NonEmptyString }),
      )(json).pipe(Effect.mapError(() => new InvalidResponse()));
      return Redacted.make(result.access_token);
    });
    return ServiceCredentials.of({ tailnet: fallback.tailnet, token });
  }),
);
