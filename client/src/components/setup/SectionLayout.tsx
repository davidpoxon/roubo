import { useCallback } from "react";
import { Button, TooltipTrigger, Tooltip, TextField, Input } from "react-aria-components";
import { Plus, X, Info } from "lucide-react";
import type { LayoutConfig, RepoScanResult } from "@roubo/shared";
import type { WizardAction } from "./wizardReducer";
import { INPUT } from "./styles";

interface Props {
  structure: Partial<LayoutConfig>;
  scanResult?: RepoScanResult;
  dispatch: React.Dispatch<WizardAction>;
}

const STRUCTURE_TYPES = ["meta-repo", "monorepo", "single-repo"] as const;

export default function SectionLayout({ structure, scanResult, dispatch }: Props) {
  const update = useCallback(
    (changes: Partial<LayoutConfig>) => {
      dispatch({ type: "UPDATE_STRUCTURE", payload: changes });
    },
    [dispatch],
  );

  const submodules = structure.submodules ?? {};
  const subEntries = Object.entries(submodules);

  const addSubmodule = () => {
    update({ submodules: { ...submodules, "": "" } });
  };

  const updateSubmodule = (oldKey: string, newKey: string, value: string) => {
    const updated = { ...submodules };
    if (oldKey !== newKey) Reflect.deleteProperty(updated, oldKey);
    updated[newKey] = value;
    update({ submodules: updated });
  };

  const removeSubmodule = (key: string) => {
    const updated = { ...submodules };
    Reflect.deleteProperty(updated, key);
    update({ submodules: updated });
  };

  return (
    <div className="space-y-5">
      <div>
        <label className="block text-12 text-text-secondary mb-1.5">Repository structure</label>
        <div className="flex gap-1">
          {STRUCTURE_TYPES.map((t) => (
            <Button
              key={t}
              onPress={() => update({ type: t })}
              className={`focus-visible:ring-2 focus-visible:ring-focus-ring px-3 py-1.5 text-12 rounded-control transition-colors outline-none ${
                structure.type === t
                  ? "bg-bg-pressed text-text-primary"
                  : "text-text-secondary hover:text-text-primary hover:bg-bg-hover"
              }`}
            >
              {t}
            </Button>
          ))}
        </div>
        {scanResult && structure.type === scanResult.detected.structureType && (
          <p className="mt-1 text-11 text-text-secondary">Auto-detected</p>
        )}
      </div>

      {structure.type === "meta-repo" && (
        <div>
          <label className="block text-12 text-text-secondary mb-1.5">Submodules</label>
          {subEntries.length > 0 && (
            <div className="flex items-center gap-2 mb-1">
              <span className="flex-1 flex items-center gap-1 text-11 text-text-secondary">
                Alias
                <TooltipTrigger delay={500}>
                  <Button
                    aria-label="About the alias"
                    className="text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <Info size={12} />
                  </Button>
                  <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0 max-w-56">
                    A short name used to reference this submodule in components and tools
                  </Tooltip>
                </TooltipTrigger>
              </span>
              <span className="flex-1 text-11 text-text-secondary">Directory</span>
              <span className="w-[22px] shrink-0" />
            </div>
          )}
          <div className="space-y-2">
            {subEntries.map(([key, value], i) => (
              <div key={i} className="flex items-center gap-2">
                <TextField
                  value={key}
                  onChange={(v) => updateSubmodule(key, v, value)}
                  aria-label="Submodule alias"
                  className="flex-1"
                >
                  <Input placeholder="alias (e.g. backend)" className={INPUT} />
                </TextField>
                <TextField
                  value={value}
                  onChange={(v) => updateSubmodule(key, key, v)}
                  aria-label="Submodule directory"
                  className="flex-1"
                >
                  <Input placeholder="directory name" className={INPUT} />
                </TextField>
                <Button
                  aria-label={`Remove submodule ${key || i + 1}`}
                  onPress={() => removeSubmodule(key)}
                  className="p-1 text-text-secondary hover:text-danger-text transition-colors shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <X size={14} />
                </Button>
              </div>
            ))}
          </div>
          <Button
            onPress={addSubmodule}
            className="flex items-center gap-1 mt-2 text-11 text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Plus size={12} />
            Add submodule
          </Button>
        </div>
      )}
    </div>
  );
}
