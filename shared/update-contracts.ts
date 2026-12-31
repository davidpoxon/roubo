import { z } from "zod";

// The files that the updater reads and keeps. The job that builds the feed, the
// desktop app and the update page all use these shapes, and a build that shipped
// reads the files of each later build (PU-NFR-022). So a change only adds an
// optional field, and each object is loose: it keeps a field that it does not know.

/** `draft`: a build from before its release. `stable`: a release. */
export const BuildKindSchema = z.enum(["draft", "stable"]);
export type BuildKind = z.infer<typeof BuildKindSchema>;

const VersionSchema = z.string().min(1);
const SizeSchema = z.number().int().positive();
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const DateTimeSchema = z.iso.datetime();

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

/** `v1/builds/<version>.json` of the feed: one build that the updater can download. */
export const BuildFileSchema = z.object(downloadFields).loose();
export type BuildFile = z.infer<typeof BuildFileSchema>;

/** `v1/notes/<version>.json` of the feed: a copy of the text of the release. */
export const NotesFileSchema = z
  .object({
    version: VersionSchema,
    /** False until a person approved the text. */
    reviewed: z.boolean(),
    body: z.string(),
  })
  .loose();
export type NotesFile = z.infer<typeof NotesFileSchema>;

/** `roubo-build.json`: what the release job writes about a build. */
export const BuildRecordSchema = z
  .object({
    recordFormat: z.literal(1),
    version: VersionSchema,
    kind: BuildKindSchema,
    buildDate: DateTimeSchema,
    /** The format of the state that the build writes (`HEAD_FORMAT` of the steps). */
    stateFormat: z.number().int().nonnegative(),
    ...downloadFields,
  })
  .loose();
export type BuildRecord = z.infer<typeof BuildRecordSchema>;
