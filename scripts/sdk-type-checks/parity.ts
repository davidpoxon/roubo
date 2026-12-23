// APCC-TC-010 (#1264, #1890): the notification union is defined twice, once as
// the authoritative Zod schema in shared/ and once as the structural copy that
// the plugin SDK ships, and the two must carry the same members.
//
// This file holds types only and nothing imports it. It is a check that the
// compiler runs: `npm run lint:sdk-types` compiles it with the tsconfig.json
// beside it, and fails when the two definitions differ. It reads the source of
// the SDK and not its built types, so it needs no build. Until #1890 a test ran
// the compiler on the same program.
//
// `Mutual` is `true` only when each side is assignable to the other, so a
// member that one side has and the other does not, or a field that differs
// between them, makes a `Holds` below a type error.
//
// One deliberate difference is factored out and not asserted away: the SDK
// types the `value` of a `set` write op as `unknown`, where the schema narrows
// it to JSON. So the members are compared with the `workspaceWrite` of each
// carrier reduced to a marker, and the write spec itself is checked in the one
// direction that holds, schema into SDK, which is the direction that a plugin
// author relies on.
import type { z } from "zod";
import type {
  NotificationWiringSchema,
  WorkspaceWriteSpecSchema,
} from "../../shared/agent-launch-descriptor-schema.js";
import type {
  NotificationWiring as SdkNotificationWiring,
  WorkspaceWriteSpec as SdkWorkspaceWriteSpec,
} from "../../plugin-sdk/src/types.js";

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Carrier<C> = { [K in keyof C]: K extends "workspaceWrite" ? "workspace-write" : C[K] };
type Member<T> = T extends unknown
  ? { [K in keyof T]: K extends "carrier" ? Carrier<T[K]> : T[K] }
  : never;

type Schema = z.infer<typeof NotificationWiringSchema>;
type Sdk = SdkNotificationWiring;

/** A type error unless its argument is `true`. */
type Holds<T extends true> = T;

export type SameKinds = Holds<Mutual<Schema["kind"], Sdk["kind"]>>;
export type SameMembers = Holds<Mutual<Member<Schema>, Member<Sdk>>>;
export type WriteFits = Holds<
  [z.infer<typeof WorkspaceWriteSpecSchema>] extends [SdkWorkspaceWriteSpec] ? true : false
>;
