import { useEffect, useRef, useState } from "react";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  reviewAcceptRequest,
  type DecisionCardModel,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { useV3Control } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS } from "../ui/styles";

// Accepts each decision that an agent or the judge took, one control after the
// other. A refused send ends it, and so does another screen in place of the list. The
// ones that are left stay in the list. A decision that left it meanwhile, such as one
// that the operator overturned, gets no control.

export default function AcceptAll({
  cards,
  record,
  projectId,
  benchId,
}: {
  cards: readonly DecisionCardModel[];
  record: Pick<DeliveryV3Record, "phase">;
  projectId: string;
  benchId: number;
}) {
  const { send, error } = useV3Control(projectId, benchId);
  const [accepting, setAccepting] = useState(false);
  const availability = controlAvailability(record.phase, "review.accept");

  // The list of now, and none once the button has left the page.
  const listed = useRef(cards);
  useEffect(() => {
    listed.current = cards;
    return () => {
      listed.current = [];
    };
  }, [cards]);

  async function acceptAll() {
    setAccepting(true);
    for (const { id } of cards) {
      const card = listed.current.find((one) => one.id === id);
      if (card === undefined) continue;
      const built = reviewAcceptRequest(card);
      if (!built.ok || (await send(built.request)) === null) break;
    }
    setAccepting(false);
  }

  if (cards.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <Button
        size="sm"
        isDisabled={!availability.available}
        isHeld={accepting}
        onPress={() => void acceptAll()}
      >
        Accept all
      </Button>
      {!availability.available && (
        <p className="text-12 text-text-secondary">{availability.reason}</p>
      )}
      {error !== null && (
        <p role="alert" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
    </div>
  );
}
