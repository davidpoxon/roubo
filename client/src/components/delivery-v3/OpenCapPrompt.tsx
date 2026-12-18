import type { OpenCapPrompt as OpenCapPromptModel } from "@roubo/shared/delivery-v3/selectors/open-cap";
import { MergeButton, NoValidPrUrl } from "./MergeOnForge";

// The actions of the prompt at the open cap (DCB-WU-016), in the cap item of
// the strip of what needs the operator: one button for each ready layer that
// can merge, from the lowest layer up (see selectors/open-cap). The first
// button names its unit in full, "Merge WU-002 on GitHub", and each later one
// reads the unit alone. The item says in text why a ready layer cannot merge
// yet (see selectors/strip).
//
// The prompt has no region of its own: it is part of the strip, the region
// `needs-you`. `primary` gives the first button the primary style when the
// item is the first of the strip (see NeedsYouStrip), so the strip keeps one
// primary button. A URL that fails its check gives no button: the prompt names
// each such layer, with the text that the record gives no valid URL.

export default function OpenCapPrompt({
  prompt,
  primary = false,
}: {
  prompt: OpenCapPromptModel;
  primary?: boolean;
}) {
  const offers = prompt.layers.flatMap((layer) => (layer.merge === null ? [] : [layer.merge]));
  const withUrl = offers.filter((offer) => offer.url !== null);
  const withoutUrl = offers.filter((offer) => offer.url === null).map((offer) => offer.unit);
  return (
    <div
      data-testid="open-cap-prompt"
      data-count={prompt.count}
      data-cap={prompt.cap}
      data-units={prompt.layers.map((layer) => layer.unit).join(" ")}
      className="flex flex-wrap items-center justify-end gap-2"
    >
      {withUrl.map((offer, index) =>
        offer.url === null ? null : (
          <MergeButton
            key={offer.unit}
            unit={offer.unit}
            url={offer.url}
            naming={index === 0 ? "unit" : "short"}
            variant={index === 0 && primary ? "primary" : "secondary"}
            size={index === 0 && primary ? "md" : "sm"}
          />
        ),
      )}
      {withoutUrl.length > 0 && <NoValidPrUrl units={withoutUrl} />}
    </div>
  );
}
