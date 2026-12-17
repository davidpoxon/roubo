import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectPermissionMode } from "@roubo/shared/delivery-v3/selectors/plan";

// The permission mode of the agents of a delivery, on the plan confirmation
// (DCB-TC-132, DCB-TC-133): the mode of `host.permission_mode`, with its
// source when `host.permission_mode_source` names one, such as "from the
// option of init". The modes `manual` and `dontAsk` deny each call that needs
// an approval, so the view warns about them and names the mode in the warning.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function PermissionMode({ host }: { host: DeliveryV3Record["host"] }) {
  const model = selectPermissionMode(host);
  return (
    <section
      aria-labelledby="plan-permission-mode-title"
      data-testid="plan-permission-mode"
      className="flex flex-col gap-1.5"
    >
      <h4 id="plan-permission-mode-title" className={EYEBROW}>
        Permission mode
      </h4>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-13 text-text-body">
        {model.mode === null ? (
          <span data-testid="plan-permission-mode-value" className="text-text-secondary">
            not named by the record
          </span>
        ) : (
          <span
            data-testid="plan-permission-mode-value"
            className="break-all font-mono text-text-primary"
          >
            {model.mode}
          </span>
        )}
        {model.sourceText !== null && (
          <span data-testid="plan-permission-mode-source" className="text-12 text-text-secondary">
            {model.sourceText}
          </span>
        )}
      </p>
      {model.warning !== null && (
        <p
          role="note"
          data-testid="plan-permission-mode-warning"
          className="rounded-control border border-danger-border bg-danger-surface px-2 py-1.5 text-12 text-danger-text"
        >
          {model.warning}
        </p>
      )}
    </section>
  );
}
