import { TextField, Label, Input, Button, TooltipTrigger, Tooltip } from "react-aria-components";
import { Info, Plus, X } from "lucide-react";
import { INPUT } from "../setup/styles";

interface Props {
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  errorText?: string;
}

export default function SubmodulesEditor({ value, onChange, errorText }: Props) {
  const entries = Object.entries(value);

  const add = () => onChange({ ...value, "": "" });
  const update = (oldKey: string, newKey: string, val: string) => {
    const next = { ...value };
    if (oldKey !== newKey) Reflect.deleteProperty(next, oldKey);
    next[newKey] = val;
    onChange(next);
  };
  const remove = (key: string) => {
    const next = { ...value };
    Reflect.deleteProperty(next, key);
    onChange(next);
  };

  return (
    <div>
      <Label className="block text-12 text-text-secondary mb-1.5">Submodules</Label>
      {entries.length > 0 && (
        <div className="flex items-center gap-2 mb-1">
          <span className="flex-1 flex items-center gap-1 text-11 text-text-secondary">
            Alias
            <TooltipTrigger delay={500}>
              <Button
                aria-label="About the alias"
                className="text-text-secondary hover:text-text-primary transition-colors outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-focus-ring rounded-control"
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
        {entries.map(([key, val], i) => (
          <div key={i} className="flex items-center gap-2">
            <TextField
              value={key}
              onChange={(v) => update(key, v, val)}
              aria-label="Submodule alias"
              className="flex-1"
            >
              <Input placeholder="alias (e.g. backend)" className={INPUT} />
            </TextField>
            <TextField
              value={val}
              onChange={(v) => update(key, key, v)}
              aria-label="Submodule directory"
              className="flex-1"
            >
              <Input placeholder="directory name" className={INPUT} />
            </TextField>
            <Button
              aria-label={`Remove submodule ${key || i + 1}`}
              onPress={() => remove(key)}
              className="p-1 text-text-secondary hover:text-danger-text transition-colors shrink-0 outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-focus-ring rounded-control"
            >
              <X size={14} />
            </Button>
          </div>
        ))}
      </div>
      <Button
        onPress={add}
        className="flex items-center gap-1 mt-2 text-11 text-text-secondary hover:text-text-primary transition-colors outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-focus-ring rounded-control"
      >
        <Plus size={12} />
        Add submodule
      </Button>
      {errorText && <p className="mt-1.5 text-11 text-danger-text">{errorText}</p>}
    </div>
  );
}
