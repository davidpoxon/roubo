import { useState, useMemo } from "react";
import { ModalOverlay, Modal, Dialog, Heading, Button } from "react-aria-components";
import { stampAriaModal } from "../../lib/aria-modal";
import { useProjects } from "../../hooks/useProjects";
import { useQuery } from "@tanstack/react-query";
import * as api from "../../lib/api";
import Select from "../Select";
import { permissionsErrorText } from "./permissionsError";
import { PermissionsRulesTable } from "./PermissionsRulesTable";
import { ALL_RULE_TYPES, flattenPermissions } from "./permissionsTable";
import { ruleKey, permissionsDiff, mergeWithSelection } from "./permissionsDiff";
import type { ProjectPermissions } from "@roubo/shared";
import type { PermissionRule, RuleType } from "./permissionTypes";

interface ImportPermissionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentProjectId: string;
  currentPermissions: ProjectPermissions;
  onImport: (rules: PermissionRule[]) => void;
  /**
   * The rule tiers THIS project's agent carries (#1345). The source project may
   * have been on another agent, so its rules can include a tier this one drops;
   * both tables mark those rather than offering them as though they applied.
   */
  tiers?: RuleType[];
}

function projectDisplayName(repoPath: string): string {
  return repoPath.split("/").filter(Boolean).pop() ?? repoPath;
}

export function ImportPermissionsModal({
  isOpen,
  onClose,
  currentProjectId,
  currentPermissions,
  onImport,
  tiers = ALL_RULE_TYPES,
}: ImportPermissionsModalProps) {
  const { data: projects } = useProjects();
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const otherProjects = (projects ?? []).filter((p) => p.id !== currentProjectId);

  const {
    data: sourcePermissions,
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["project-permissions", selectedProjectId],
    queryFn: () => api.fetchProjectPermissions(selectedProjectId as string),
    enabled: !!selectedProjectId,
  });

  const currentFlat = useMemo(() => flattenPermissions(currentPermissions), [currentPermissions]);
  const sourceRules = useMemo(
    () => (sourcePermissions ? flattenPermissions(sourcePermissions) : []),
    [sourcePermissions],
  );
  const { newRules } = useMemo(
    () => permissionsDiff(sourceRules, currentFlat),
    [sourceRules, currentFlat],
  );
  const { merged, addedKeys } = useMemo(
    () => mergeWithSelection(currentFlat, newRules, selectedKeys),
    [currentFlat, newRules, selectedKeys],
  );

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allSelected = newRules.length > 0 && selectedKeys.size === newRules.length;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(newRules.map(ruleKey)));
    }
  };

  const handleProjectChange = (id: string) => {
    setSelectedProjectId(id || null);
    setSelectedKeys(new Set());
  };

  const handleImport = () => {
    onImport(newRules.filter((r) => selectedKeys.has(ruleKey(r))));
    onClose();
  };

  const handleClose = () => {
    setSelectedProjectId(null);
    setSelectedKeys(new Set());
    onClose();
  };

  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
      isDismissable
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim backdrop-blur-sm p-4"
    >
      <Modal className="animate-rise-in w-full max-w-5xl">
        <Dialog
          ref={stampAriaModal}
          className="bg-bg-surface border border-border rounded-card shadow-elevation-1 outline-none"
        >
          {() => (
            <>
              {/* Header */}
              <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-border">
                <div className="flex items-center gap-4">
                  <Heading
                    slot="title"
                    className="text-16 font-semibold text-text-primary shrink-0"
                  >
                    Import from project
                  </Heading>
                  <div className="w-56">
                    <Select
                      items={otherProjects.map((p) => ({
                        value: p.id,
                        label: projectDisplayName(p.repoPath),
                      }))}
                      value={selectedProjectId ?? ""}
                      onChange={handleProjectChange}
                      placeholder="Choose a project…"
                    />
                  </div>
                </div>
                <Button
                  onPress={handleClose}
                  aria-label="Close"
                  className="text-text-secondary hover:text-text-primary outline-none text-16 leading-none transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  ×
                </Button>
              </div>

              {/* Body: two-panel */}
              <div className="grid grid-cols-2 divide-x divide-border">
                {/* Left: new rules picker */}
                <div className="px-5 py-4 space-y-3 min-h-[320px]">
                  <div className="flex items-center justify-between h-5">
                    <span className="text-11 font-medium text-text-secondary uppercase tracking-label">
                      {selectedProjectId && !isLoading && newRules.length > 0
                        ? `New rules (${newRules.length})`
                        : "New rules"}
                    </span>
                    {selectedProjectId && !isLoading && newRules.length > 0 && (
                      <Button
                        onPress={toggleSelectAll}
                        className="text-11 text-accent-text hover:underline underline-offset-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring"
                      >
                        {allSelected ? "Deselect all" : "Select all"}
                      </Button>
                    )}
                  </div>

                  {!selectedProjectId ? (
                    <p className="text-12 text-text-secondary py-8 text-center">
                      {otherProjects.length === 0
                        ? "No other registered projects found."
                        : "Choose a source project to see importable rules."}
                    </p>
                  ) : isLoading ? (
                    <p className="text-12 text-text-secondary py-8 text-center">
                      Loading permissions…
                    </p>
                  ) : isError ? (
                    <p className="text-12 text-danger-text py-8 text-center">
                      {permissionsErrorText(error, "Failed to load permissions. Please try again.")}
                    </p>
                  ) : newRules.length === 0 ? (
                    <p className="text-12 text-text-secondary py-8 text-center">
                      All rules from this project are already present.
                    </p>
                  ) : (
                    <PermissionsRulesTable
                      rules={newRules}
                      editable={false}
                      paginate
                      showTypeFilter
                      selection={{ selectedKeys, onToggleKey: toggleKey }}
                      emptyMessage="No rules to import."
                      tiers={tiers}
                    />
                  )}
                </div>

                {/* Right: merged preview */}
                <div className="px-5 py-4 space-y-3 min-h-[320px]">
                  <div className="flex items-center h-5">
                    <span className="text-11 font-medium text-text-secondary uppercase tracking-label">
                      {`Preview${merged.length > 0 ? ` (${merged.length})` : ""}`}
                    </span>
                  </div>
                  <PermissionsRulesTable
                    rules={merged}
                    editable={false}
                    paginate
                    showTypeFilter
                    highlightKeys={addedKeys}
                    emptyMessage="No rules."
                    tiers={tiers}
                  />
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
                <Button
                  onPress={handleClose}
                  className="text-11 text-text-secondary hover:text-text-primary px-3 py-1.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Cancel
                </Button>
                <Button
                  onPress={handleImport}
                  isDisabled={selectedKeys.size === 0}
                  className="text-11 font-medium px-3 py-1.5 rounded-control bg-accent not-disabled:hover:bg-accent-hover disabled:opacity-40 text-on-accent outline-none transition-colors not-disabled:active:bg-accent-active focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Import
                  {selectedKeys.size > 0
                    ? ` ${selectedKeys.size} rule${selectedKeys.size !== 1 ? "s" : ""}`
                    : ""}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
