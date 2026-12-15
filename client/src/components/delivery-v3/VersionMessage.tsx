import { unknownVersionText } from "@roubo/shared/delivery-v3/view";

// What the Delivery tab shows for a record of a major version that this Roubo
// does not read (DCB-FR-001, the `version` screen): the version the record
// names, the majors Roubo reads, and the record file. It shows no data of the
// delivery and offers no control, so nothing can write to it.

export default function VersionMessage({
  found,
  supported,
  recordPath,
}: {
  found: string;
  supported: readonly number[];
  recordPath: string | undefined;
}) {
  return (
    <section
      data-region="empty"
      data-testid="delivery-version-message"
      aria-labelledby="delivery-version-title"
      className="flex max-w-2xl flex-col gap-3 pt-6"
    >
      <h2 id="delivery-version-title" className="text-16 font-semibold text-text-primary">
        This record has contract version {found}
      </h2>
      <p className="text-13 text-text-body">{unknownVersionText(supported)}</p>
      <p className="text-13 text-text-body">
        Update Roubo to read it. The delivery itself continues in its session.
      </p>
      {recordPath !== undefined && (
        <p className="break-all font-mono text-12 text-text-secondary">{recordPath}</p>
      )}
    </section>
  );
}
