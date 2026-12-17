import {
  NO_READY_LAYER_TEXT,
  type OpenCapPrompt as OpenCapPromptModel,
} from "@roubo/shared/delivery-v3/selectors/open-cap";
import { MergeAction, MergeNote } from "./MergeOnForge";

// The prompt at the open cap (DCB-WU-016), in the cap item of the strip of
// what needs the operator: the ready layers, from the lowest layer up, each
// with its id, its title and its button "Merge on GitHub" (see
// selectors/open-cap). The note to merge one layer at a time shows once,
// above the layers. A ready layer that cannot merge yet names the layers that
// must merge first in place of its button.
//
// The prompt has no region of its own: it is part of the strip, the region
// `needs-you`. The button of `primaryUnit` is the primary button of the strip
// (see NeedsYouStrip), so the strip keeps one primary button.

export default function OpenCapPrompt({
  prompt,
  primaryUnit = null,
}: {
  prompt: OpenCapPromptModel;
  primaryUnit?: string | null;
}) {
  return (
    <div
      data-testid="open-cap-prompt"
      data-count={prompt.count}
      data-cap={prompt.cap}
      className="flex w-full flex-col items-start gap-1"
    >
      {prompt.layers.length === 0 ? (
        <p data-testid="open-cap-none" className="text-12 text-text-secondary">
          {NO_READY_LAYER_TEXT}
        </p>
      ) : (
        <>
          <MergeNote />
          <ol aria-label="Layers to merge" className="flex w-full flex-col gap-1">
            {prompt.layers.map((layer) => (
              <li
                key={layer.unit}
                data-testid="open-cap-layer"
                data-unit={layer.unit}
                className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5"
              >
                <span className="shrink-0 font-mono text-12 text-text-primary">{layer.unit}</span>
                {layer.title !== null && (
                  <span className="min-w-0 flex-1 break-words text-12 text-text-body">
                    {layer.title}
                  </span>
                )}
                {layer.merge !== null ? (
                  <MergeAction
                    offer={layer.merge}
                    variant={layer.unit === primaryUnit ? "primary" : "secondary"}
                  />
                ) : (
                  <span data-testid="open-cap-cannot" className="text-12 text-text-secondary">
                    Cannot merge yet: {layer.cannot}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
