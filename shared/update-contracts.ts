import { z } from "zod";

// The files that the updater reads and keeps. The job that builds the feed, the
// desktop app and the update page all use these shapes, and a build that shipped
// reads the files of each later build (PU-NFR-022). So a change only adds an
// optional field, and each object is loose: it keeps a field that it does not know.
//
// `schema/` holds a render of the three files of the feed, and the guard
// `lint:contract-baselines` pins each one.

const schemaId = (contract: string) => `https://roubo.dev/schema/${contract}/v1.0.0.json`;

/** `draft`: a build from before its release. `stable`: a release. */
export const BuildKindSchema = z.enum(["draft", "stable"]);
export type BuildKind = z.infer<typeof BuildKindSchema>;

/** `stable` offers releases only. `edge` also offers draft builds. */
export const ReleaseChannelSchema = z.enum(["stable", "edge"]);
export type ReleaseChannel = z.infer<typeof ReleaseChannelSchema>;

const VersionSchema = z.string().min(1);
const SizeSchema = z.number().int().positive();
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
/** In ISO 8601 and in UTC, such as `2026-01-02T03:04:05Z`. */
const DateTimeSchema = z.iso.datetime();
/** The format of the state that the build writes (`HEAD_FORMAT` of its steps). */
const StateFormatSchema = z.number().int().nonnegative();

/** The fields that the updater of the operating system reads, and the check of the download. */
const downloadFields = {
  url: z.url(),
  name: z.string().min(1),
  notes: z.string(),
  pub_date: DateTimeSchema,
  /** In bytes. */
  size: SizeSchema,
  sha256: Sha256Schema,
};

/** `v1/stable.json` and `v1/edge.json` of the feed: the builds of one channel. */
export const ChannelFeedSchema = z
  .object({
    feedFormat: z.literal(1),
    channel: ReleaseChannelSchema,
    /** The version of the newest build, or null when the channel has no build. */
    head: VersionSchema.nullable(),
    builds: z.array(
      z
        .object({
          version: VersionSchema,
          kind: BuildKindSchema,
          buildDate: DateTimeSchema,
          url: z.url(),
          size: SizeSchema,
          sha256: Sha256Schema,
          stateFormat: StateFormatSchema,
        })
        .loose(),
    ),
  })
  .loose()
  .meta({
    $id: schemaId("update-channel-feed"),
    title: "Channel feed",
    description: "The builds that one release channel offers.",
  });
export type ChannelFeed = z.infer<typeof ChannelFeedSchema>;

/** `v1/builds/<version>.json` of the feed: one build that the updater can download. */
export const BuildFileSchema = z
  .object(downloadFields)
  .loose()
  .meta({
    $id: schemaId("update-build-file"),
    title: "Build file",
    description: "One build that the updater can download.",
  });
export type BuildFile = z.infer<typeof BuildFileSchema>;

/** `v1/notes/<version>.json` of the feed: a copy of the text of the release. */
export const NotesFileSchema = z
  .object({
    version: VersionSchema,
    /** False until a person approved the text. */
    reviewed: z.boolean(),
    body: z.string(),
  })
  .loose()
  .meta({
    $id: schemaId("update-notes-file"),
    title: "Notes file",
    description: "The notes of one build, as a copy of the text of its release.",
  });
export type NotesFile = z.infer<typeof NotesFileSchema>;

/** `roubo-build.json`: what the release job writes about a build. */
export const BuildRecordSchema = z
  .object({
    recordFormat: z.literal(1),
    version: VersionSchema,
    kind: BuildKindSchema,
    buildDate: DateTimeSchema,
    stateFormat: StateFormatSchema,
    ...downloadFields,
  })
  .loose();
export type BuildRecord = z.infer<typeof BuildRecordSchema>;

/** A build that this app ran, or tried to return to. One with no build record has only its version. */
const KnownBuildSchema = z
  .object({
    version: VersionSchema,
    kind: BuildKindSchema.optional(),
    buildDate: DateTimeSchema.optional(),
  })
  .loose();

/** A build of the feed that the updater downloads, or has ready. */
const FeedBuildSchema = z
  .object({
    version: VersionSchema,
    kind: BuildKindSchema,
    buildDate: DateTimeSchema,
    size: SizeSchema,
  })
  .loose();

/** `updates.json`, in the data folder of the desktop app: what the updater keeps between two starts. */
export const UpdateRecordSchema = z
  .object({
    recordFormat: z.literal(1),
    channel: ReleaseChannelSchema,
    /** The time of the last check that got the feed. Null before the first one. */
    lastCheck: DateTimeSchema.nullable(),
    wanted: FeedBuildSchema.optional(),
    ready: FeedBuildSchema.optional(),
    /** The build of the last start, so that the next start knows which one ran before it. */
    runningBuild: KnownBuildSchema.optional(),
    /** The build that ran before the present one. */
    previousBuild: KnownBuildSchema.optional(),
    /** The build that the user left for an older one. */
    returnedFrom: KnownBuildSchema.optional(),
    /** The version whose notes the user saw. */
    notesShownFor: VersionSchema.optional(),
    /** The build whose server did not start, and why. */
    startFailure: z
      .object({ version: VersionSchema, message: z.string(), at: DateTimeSchema })
      .loose()
      .optional(),
    /**
     * The target of a return that did not take place. It is also there from just before the
     * install of a return until the other build starts.
     */
    failedReturn: KnownBuildSchema.optional(),
    /** The build that the user chose, until it runs. `inRecovery`: in the recovery window. */
    chosen: KnownBuildSchema.extend({ inRecovery: z.literal(true).optional() }).optional(),
    /** A build that the user chose, and that Roubo does not install any more. */
    droppedChoice: KnownBuildSchema.optional(),
  })
  .loose();
export type UpdateRecord = z.infer<typeof UpdateRecordSchema>;

/** One build, as a page sees it. A build with no build record has only its version. */
export interface UpdatesKnownBuild {
  version: string;
  kind?: BuildKind;
  buildDate?: string;
}

/** One build of the feed, as a page sees it. */
export interface UpdatesFeedBuild {
  version: string;
  kind: BuildKind;
  buildDate: string;
  /** In bytes. */
  size: number;
  /**
   * True for a build that writes an older format of the state than the running one. A change
   * to it is a return, also when it was built later. Absent for each other build.
   */
  isStateOlder?: true;
}

/** A build that the page lists, with what a change to it means. */
export interface UpdatesTarget extends UpdatesFeedBuild {
  /** What the user loses with a return to this build. */
  drops: string[];
  /**
   * True for a build that the updater does not offer by itself after a return: each later
   * one, up to the one that the user left. The user can still choose it.
   */
  held: boolean;
  /** True when a one-way step prevents a return to this build. */
  blocked: boolean;
}

/**
 * What the updater tells each page. No file holds it.
 *
 * `client/src/global.d.ts` has a copy, because the build of the desktop app cannot
 * import this module. A type in `update-contracts.test.ts` fails the type check when
 * the two differ.
 */
export interface UpdatesState {
  /** `none`: this build cannot update itself, and `reason` says why. */
  support: "full" | "none";
  reason?: "development" | "platform" | "architecture";
  running: UpdatesKnownBuild;
  channel: ReleaseChannel;
  phase: "current" | "checking" | "downloading" | "ready" | "failed";
  /** The time of the last check that got the feed. Absent before the first one. */
  checkedAt?: string;
  /** Present in the phase `failed`, and after a failed download also while a check runs. */
  error?: { reason: "timeout" | "unreachable" | "bad-feed" | "download-failed"; message: string };
  /** The build that the updater offers to the user. */
  offered?: UpdatesFeedBuild;
  /** The build that the updater downloads, or has ready. */
  wanted?: UpdatesFeedBuild;
  /** The build that installs at the next quit, or at once with `applyNow`. */
  ready?: UpdatesFeedBuild;
  /** The build that the user left for an older one. */
  returnedFrom?: UpdatesKnownBuild;
  /** The target of a return that did not take place, as in `UpdateRecordSchema`. */
  failedReturn?: UpdatesKnownBuild;
  /** The build that the user chose, when Roubo does not install it by itself. */
  chosen?: UpdatesKnownBuild;
  /** A build that the user chose, and that Roubo does not install any more. */
  droppedChoice?: UpdatesKnownBuild;
  /** A cancel that runs, or that failed: the next quit can then still install the build. */
  cancel?: { version: string; phase: "running" | "failed" };
  /** The version whose notes the user saw. */
  notesShownFor?: string;
  /** Each build of the channel but the running one, so also a later one. */
  targets: UpdatesTarget[];
}
