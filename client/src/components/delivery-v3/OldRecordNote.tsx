import { useState } from "react";
import { useNavigate } from "react-router";
import type { Bench, SpecBenchBindMode, SpecBenchDecisionMode } from "@roubo/shared";
import { useCreateBench } from "../../hooks/useBenches";
import { setBenchActiveTab } from "../../hooks/useBenchViewState";
import SpecBenchSetupModal, { type SpecBenchLaunchChoice } from "../delivery/SpecBenchSetupModal";
import Button from "../ui/Button";

// The note on a record of the old kernel that is not complete (DCP-TC-091,
// the `old-record` screen). No kernel continues such a delivery, so the note
// names the one way forward: a new delivery, which seats the units that
// merged. It is a fact and not a fault, so it takes no danger colour. Its
// button opens the set-up dialog on the specification of the bench, and the
// confirm creates a new Spec Bench and opens its Delivery tab.

export default function OldRecordNote({ bench }: { bench: Bench }) {
  const [isSettingUp, setSettingUp] = useState(false);
  const createBench = useCreateBench();
  const navigate = useNavigate();
  const slug = bench.focusedSpecPath?.split("/").filter(Boolean).pop();

  // A create that is still running keeps its state, so the dialog that is
  // opened again cannot confirm a second bench. A settled one is cleared.
  const open = () => {
    if (!createBench.isPending) createBench.reset();
    setSettingUp(true);
  };
  const close = () => setSettingUp(false);

  const confirm = (
    focusedSpecPath: string,
    deliveryMode: SpecBenchBindMode,
    decisionMode: SpecBenchDecisionMode,
    agentPluginId: string | null,
    launch: SpecBenchLaunchChoice | null,
  ) => {
    createBench.mutate(
      {
        projectId: bench.projectId,
        variant: "specbench",
        focusedSpecPath,
        deliveryMode,
        decisionMode,
        ...(agentPluginId !== null && { agentPluginId }),
        ...(launch !== null && { agentParams: launch.agentParams }),
      },
      {
        onSuccess: (result) => {
          const created = result as Bench;
          close();
          setBenchActiveTab(bench.projectId, created.id, "delivery");
          void navigate(`/projects/${bench.projectId}/benches/${String(created.id)}`);
        },
      },
    );
  };

  return (
    <div
      role="note"
      data-region="notice"
      data-testid="old-record-note"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-control border border-border bg-bg-surface p-4"
    >
      <p className="min-w-0 flex-1 basis-80 text-13 text-text-body">
        The old kernel is gone, so no kernel can continue this delivery. Set up a new delivery: it
        seats the units that merged.
      </p>
      <Button variant="primary" onPress={open}>
        Set up a new delivery
      </Button>
      {isSettingUp && (
        <SpecBenchSetupModal
          isOpen
          onClose={close}
          projectId={bench.projectId}
          onConfirm={confirm}
          isCreating={createBench.isPending}
          error={createBench.error?.message ?? null}
          initialSpecSlug={slug}
        />
      )}
    </div>
  );
}
