import { useEffect, useState } from "react";
import {
  Button as AriaButton,
  Dialog,
  Heading,
  Modal,
  ModalOverlay,
  TabPanel,
} from "react-aria-components";
import {
  CASE_IMAGE_SIDES,
  caseImageName,
  type CaseImageSide,
  type CaseImages as CaseImagesModel,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { decisionImageUrl } from "../../lib/api";
import { stampAriaModal } from "../../lib/aria-modal";
import Button from "../ui/Button";
import { DIALOG_FRAME_CLASS, DIALOG_OVERLAY_CLASS } from "../ui/Dialog";
import { focusRingOffset } from "../ui/focus-ring";
import { Tab, TabList, Tabs } from "../ui/Tabs";

// The images of a visual case on a decision card (DCP-WU-020), after the Case
// image of DESIGN.md: the built screen beside the prototype, each in a frame
// with its side and the name of its file. A button fills the frame and opens
// the dialog of the two images at full size, on its own side. The tabs of the
// dialog change the image in one place, so a difference shows: both images stay
// loaded, the scroll position stays, and no motion comes with the change.
//
// A side with no image is no button and reads "No image". With no image at
// all, a neutral note gives the reason in place of the pair. An image that the
// server cannot give leaves a line of text in its place, until a later read gives it.

const SIDE_LABEL: Record<CaseImageSide, string> = { built: "Built", prototype: "Prototype" };

const NO_IMAGE = "No image";
const NO_REASON = "The record gives no reason.";

// The background and the padding are the ones of the frame, for a side with an
// image and for one with none.
const FRAME =
  "flex min-w-0 flex-col items-stretch gap-1.5 rounded-sm border border-border-strong bg-bg-base p-1 text-left text-text-body";
const PLACE = "flex aspect-8/5 w-full items-center justify-center rounded-sm bg-bg-surface";

// The time to the next read of an image that the server could not give, such as
// one that the browser asked for while the server started again.
const RETRY_MS = 5000;

interface CaseImagesProps {
  images: CaseImagesModel;
  // What the images are of: the case, or the decision when it names no case.
  name: string;
  deliveryId: string;
  decisionId: string;
  projectId: string;
  benchId: number;
}

type SideProps = Omit<CaseImagesProps, "name"> & { side: CaseImageSide };

export default function CaseImages({
  isSmall = false,
  ...props
}: CaseImagesProps & {
  // The smaller size of a closed card.
  isSmall?: boolean;
}) {
  const { images } = props;
  const [opened, setOpened] = useState<CaseImageSide | null>(null);

  if (CASE_IMAGE_SIDES.every((side) => images[side] === null)) {
    return (
      <div
        role="note"
        data-testid="case-images-none"
        className="flex w-full flex-col gap-1 rounded-control border border-border bg-bg-base p-3 text-13"
      >
        <p className="font-medium text-text-primary">{NO_IMAGE}</p>
        <p className="whitespace-pre-wrap break-words text-text-body">
          {images.reason ?? NO_REASON}
        </p>
      </div>
    );
  }
  const isPartial = CASE_IMAGE_SIDES.some((side) => images[side] === null);
  return (
    <>
      <div
        role="group"
        aria-label={`Images of ${props.name}`}
        className={`grid w-full grid-cols-2 gap-3 ${isSmall ? "max-w-sm" : "max-w-3xl"}`}
      >
        {CASE_IMAGE_SIDES.map((side) => (
          <CaseImageFrame key={side} {...props} side={side} onOpen={() => setOpened(side)} />
        ))}
      </div>
      {isPartial && images.reason !== null && (
        <p className="whitespace-pre-wrap break-words text-12 text-text-secondary">
          {images.reason}
        </p>
      )}
      {opened !== null && (
        <CaseImagesDialog {...props} initialSide={opened} onClose={() => setOpened(null)} />
      )}
    </>
  );
}

function CaseImageFrame({ onOpen, ...props }: SideProps & { onOpen: () => void }) {
  const { images, side } = props;
  const [size, setSize] = useState<string | null>(null);
  const path = images[side];
  const label = (
    <span className="font-mono text-11 font-medium text-text-primary">{SIDE_LABEL[side]}</span>
  );
  if (path === null) {
    return (
      <div data-testid="case-image-absent" className={FRAME}>
        <span className={`${PLACE} text-12 text-text-secondary`}>{NO_IMAGE}</span>
        {label}
      </div>
    );
  }
  // The button fills the frame and does not hold the text: WCAG 2.5.3 asks that
  // the name of a control has each text in it, and the name does not have the
  // file. It is behind the image and the text, which let the press through, so
  // axe can still read the contrast of the text.
  return (
    <div
      className={`${FRAME} relative transition-colors has-data-[hovered]:bg-bg-hover has-data-[pressed]:bg-bg-pressed`}
    >
      <AriaButton
        aria-label={`Open the ${side} image at full size`}
        onPress={onOpen}
        className={`absolute -inset-px cursor-pointer rounded-sm ${focusRingOffset}`}
      />
      <span className={`${PLACE} pointer-events-none relative overflow-hidden`}>
        <CaseImage
          key={path}
          {...props}
          path={path}
          alt=""
          className="h-full w-full object-contain"
          onSize={setSize}
        />
      </span>
      <span className="pointer-events-none relative flex min-w-0 flex-col items-start gap-0.5">
        {label}
        <span className="max-w-full break-all font-mono text-11 text-text-secondary">
          {caseImageName(path)}
          {size !== null && ` · ${size}`}
        </span>
      </span>
    </div>
  );
}

// The image itself, or a line of text when the server cannot give it.
function CaseImage({
  deliveryId,
  decisionId,
  projectId,
  benchId,
  side,
  path,
  alt,
  className,
  onSize,
}: SideProps & {
  path: string;
  alt: string;
  className: string;
  // Takes the size of the image in words, once the browser knows it.
  onSize?: (size: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  // The last attempt that failed, or null once an attempt gave the image.
  const [failedAttempt, setFailedAttempt] = useState<number | null>(null);
  const failed = failedAttempt !== null;
  useEffect(() => {
    // An attempt that is still in progress keeps its time, however slow it is.
    if (failedAttempt !== attempt) return;
    const timer = setTimeout(() => setAttempt(attempt + 1), RETRY_MS);
    return () => clearTimeout(timer);
  }, [failedAttempt, attempt]);
  // The text stays until an attempt gives the image. A new key is a new read.
  return (
    <>
      {failed && (
        <span className="p-3 text-12 text-text-secondary">The {side} image cannot be read.</span>
      )}
      <img
        key={attempt}
        src={decisionImageUrl(projectId, benchId, decisionId, side, { deliveryId, path })}
        alt={alt}
        className={failed ? "hidden" : className}
        onError={() => setFailedAttempt(attempt)}
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
          setFailedAttempt(null);
          onSize?.(`${naturalWidth} × ${naturalHeight}`);
        }}
      />
    </>
  );
}

// The dialog starts on its selected tab, so the arrow keys change the image at
// once. The tab mounts later than the dialog, so an effect of the dialog does
// not find it.
function focusOnMount(tab: HTMLElement | null): void {
  tab?.focus();
}

/** The two images of a visual case at full size, each on its tab. */
export function CaseImagesDialog({
  initialSide = "built",
  onClose,
  ...props
}: CaseImagesProps & { initialSide?: CaseImageSide; onClose: () => void }) {
  const { images, name } = props;
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_OVERLAY_CLASS}
    >
      <Modal className="animate-rise-in mx-4 w-full min-w-0 max-w-[1480px]">
        <Dialog ref={stampAriaModal} data-region="dialog" className={DIALOG_FRAME_CLASS}>
          <div className="flex items-center justify-between gap-3 px-5 py-4">
            <Heading slot="title" className="text-16 font-semibold text-text-primary">
              Images of {name}
            </Heading>
            <Button onPress={onClose}>Close</Button>
          </div>
          <Tabs defaultSelectedKey={initialSide}>
            <TabList aria-label={`Images of ${name}`} className="px-5">
              {CASE_IMAGE_SIDES.map((side) => (
                <Tab key={side} id={side} ref={side === initialSide ? focusOnMount : undefined}>
                  {SIDE_LABEL[side]}
                </Tab>
              ))}
            </TabList>
            {/* A panel takes the focus, so that the keys scroll its image. The
                ring is on this frame, because the frame clips a ring of the panel. */}
            <div className="max-h-[75vh] overflow-auto bg-bg-base has-focus-visible:ring-2 has-focus-visible:ring-focus-ring">
              {CASE_IMAGE_SIDES.map((side) => (
                <TabPanel
                  key={side}
                  id={side}
                  shouldForceMount
                  className="outline-none"
                  style={({ isInert }) => (isInert ? { display: "none" } : {})}
                >
                  {images[side] === null ? (
                    <p className="p-5 text-13 text-text-secondary">
                      {NO_IMAGE}
                      {images.reason !== null && `: ${images.reason}`}
                    </p>
                  ) : (
                    <CaseImage
                      key={images[side]}
                      {...props}
                      path={images[side]}
                      side={side}
                      alt={side === "built" ? "The built screen" : "The prototype"}
                      className="mx-auto block max-w-none"
                    />
                  )}
                </TabPanel>
              ))}
            </div>
          </Tabs>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
