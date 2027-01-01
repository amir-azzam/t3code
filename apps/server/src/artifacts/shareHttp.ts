import { ARTIFACT_SHARE_READ_ROUTE } from "@t3tools/contracts/artifactShare";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ArtifactShareService from "./ArtifactShareService.ts";

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
// The body is one token.
const MAX_BODY_BYTES = 4 * 1024;

const decodeBody = Schema.decodeUnknownEffect(Schema.Struct({ token: Schema.String }));

const refused = (status: number) =>
  HttpServerResponse.jsonUnsafe(
    { message: "Artifact share is not available." },
    { status, headers: HEADERS },
  );

export const layer = HttpRouter.add(
  "POST",
  ARTIFACT_SHARE_READ_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (Number(request.headers["content-length"] ?? "0") > MAX_BODY_BYTES) return refused(404);
    const body = yield* request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
      Effect.flatMap(decodeBody),
      Effect.option,
    );
    if (body._tag === "None") return refused(404);
    const shares = yield* ArtifactShareService.ArtifactShareService;
    return yield* shares.readPublic(body.value.token).pipe(
      Effect.map((result) => HttpServerResponse.jsonUnsafe(result, { headers: HEADERS })),
      Effect.orElseSucceed(() => refused(404)),
    );
  }),
);
