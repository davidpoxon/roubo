import { useEffect, useMemo, useRef, type RefObject } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useLocation, useNavigate } from "react-router";
import {
  ArrowDownToLine,
  Bell,
  Layers,
  FolderGit2,
  Settings,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  PictureInPicture2,
} from "lucide-react";
import { useProjects } from "../hooks/useProjects";
import { useAllBenches } from "../hooks/useBenches";
import { useOpenWindows } from "../hooks/useOpenWindows";
import type { ReadyBuildNotice } from "../hooks/useReadyNotice";
import { useSidebarCollapsed } from "../hooks/useSidebarCollapsed";
import NotificationIndicator from "./NotificationIndicator";
import { usePileCards } from "./pile/pile-selector";
import { showPile, usePileVisibility } from "./pile/usePileVisibility";
import NavItem from "./ui/NavItem";
import IconButton from "./ui/IconButton";
import { navItemClass, STATUS_DOT_CLASSES, type StatusTone } from "./ui/styles";
import { useRegisterProjectModal } from "../hooks/useRegisterProjectModal";
import { collectActionNeeded } from "../lib/notifications";
import { benchWindowKey, ownBench, showBenchWindow, windowKey } from "../lib/window-mode";
import type { Bench, BenchStatus, RegisteredProject } from "@roubo/shared";

// Bench statuses onto the DESIGN.md status tokens. Clearing is work in
// progress, so it shares `status-preparing`.
const BENCH_STATUS_TONE: Record<BenchStatus, StatusTone> = {
  active: "active",
  preparing: "preparing",
  clearing: "preparing",
  error: "error",
  idle: "idle",
};

/**
 * The way back to the hidden pile, with the DESIGN.md Count badge: how many benches wait. It is
 * a part of its own, because only a pile that is away needs the terminals of the benches here.
 */
function HiddenPileItem({
  isRail = false,
  onPress,
  itemRef,
}: {
  isRail?: boolean;
  onPress: () => void;
  itemRef: RefObject<HTMLButtonElement | null>;
}) {
  const count = usePileCards().length;
  if (count === 0) return null;
  return (
    <AriaButton
      ref={itemRef}
      onPress={onPress}
      aria-label={`Needs a response: ${count}`}
      className={navItemClass(
        false,
        isRail ? "flex-col justify-center gap-0.5 w-9 px-0 py-1" : "w-full justify-between",
      )}
    >
      <span className="flex items-center gap-2">
        <Bell size={isRail ? 16 : 14} />
        {!isRail && "Needs a response"}
      </span>
      <span className="rounded-full bg-accent-muted px-1.5 text-11 font-medium tabular-nums text-accent-text">
        {count}
      </span>
    </AriaButton>
  );
}

const UPDATE_READY = { name: "Updates, an update is ready", title: "An update is ready" };
const RETURN_READY = { name: "Updates, a return is ready", title: "A return is ready" };

/** The mark of `Updates` while a build is ready and the user closed its notice. The name says it too. */
const UpdateMark = ({ title, className }: { title: string; className: string }) => (
  <span
    aria-hidden="true"
    title={title}
    className={`w-1.5 h-1.5 rounded-full shrink-0 ${STATUS_DOT_CLASSES.preparing} ${className}`}
  />
);

export default function ProjectSidebar({
  closedNotice = null,
}: {
  /** The notice of the build that is ready, when the user closed it. */
  closedNotice?: Pick<ReadyBuildNotice, "readyReturn"> | null;
}) {
  const mark = closedNotice && (closedNotice.readyReturn ? RETURN_READY : UPDATE_READY);
  const location = useLocation();
  const navigate = useNavigate();
  const { data: projects } = useProjects();
  const { data: allBenches } = useAllBenches();
  const { open: openRegisterModal } = useRegisterProjectModal();
  // Projects-sidebar collapse (#525): reclaim its fixed 240px so the main
  // content (e.g. the TestBench case-detail pane) can grow wide enough for its
  // expanded layouts. Persisted app-wide.
  const { collapsed, setCollapsed } = useSidebarCollapsed();
  const otherWindows = (useOpenWindows() ?? []).filter((key) => key !== windowKey());

  const benchesByProject = useMemo(() => {
    const map = new Map<string, NonNullable<typeof allBenches>>();
    for (const bench of allBenches ?? []) {
      const existing = map.get(bench.projectId);
      if (existing) existing.push(bench);
      else map.set(bench.projectId, [bench]);
    }
    return map;
  }, [allBenches]);

  const isActive = (path: string) => location.pathname === path;
  const isProjectActive = (projectId: string) => location.pathname === `/projects/${projectId}`;
  const isBenchActive = (projectId: string, benchId: number) =>
    location.pathname === `/projects/${projectId}/benches/${benchId}`;

  const { isHidden, topKey } = usePileVisibility();
  // The pile can wait for the work in the dashboard before it comes back, such as a request
  // that runs. Its badge stays until then, so that one of the two is always there.
  const isPileAway = isHidden || topKey !== null;
  const pileItemRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The control that hid the pile had the focus and is gone, so the way back gets it.
    if (isHidden) pileItemRef.current?.focus();
  }, [isHidden]);
  // A page with unsaved changes can stop the way to the pile, so the pile stays hidden, with its
  // badge, until this navigation arrives. Its id leaves out an older entry of the history.
  const wayBack = useRef<string>(null);
  const arrivedBy = (location.state as { pileReturn?: string } | null)?.pileReturn;
  useEffect(() => {
    if (arrivedBy === undefined || arrivedBy !== wayBack.current) return;
    wayBack.current = null;
    showPile();
  }, [arrivedBy]);
  const returnToPile = () => {
    // The dashboards show the pile. The page of a project without a config does not.
    const isOnDashboard =
      isActive("/") ||
      isActive("/projects") ||
      projects?.some(({ id, config }) => config && isProjectActive(id));
    if (isOnDashboard) return showPile();
    wayBack.current = crypto.randomUUID();
    void navigate("/", { state: { pileReturn: wayBack.current } });
  };

  if (collapsed) {
    // Icon-only rail: All Benches, Projects, an expand control, Settings, and Updates.
    // The project list is hidden to free horizontal space (#525).
    return (
      <aside
        data-region="side-nav"
        className="w-12 h-full flex flex-col items-center border-r border-border bg-bg-base shrink-0"
      >
        <div className="flex-1 px-1.5 pt-3 flex flex-col items-center gap-1">
          <NavItem
            onPress={() => navigate("/")}
            aria-label="All Benches"
            isSelected={isActive("/")}
            className="justify-center w-9 h-9 px-0 py-0"
          >
            <Layers size={16} />
          </NavItem>
          {isPileAway && <HiddenPileItem isRail onPress={returnToPile} itemRef={pileItemRef} />}
          <NavItem
            onPress={() => navigate("/projects")}
            aria-label="Projects"
            isSelected={isActive("/projects")}
            className="justify-center w-9 h-9 px-0 py-0"
          >
            <FolderGit2 size={16} />
          </NavItem>
          <IconButton
            onPress={() => setCollapsed(false)}
            label="Expand sidebar"
            aria-expanded={false}
            placement="right"
            className="w-9 h-9"
          >
            <PanelLeftOpen size={16} />
          </IconButton>
        </div>
        <div className="px-1.5 py-3 border-t border-border w-full flex flex-col items-center gap-1">
          <NavItem
            onPress={() => navigate("/settings")}
            aria-label="Settings"
            isSelected={isActive("/settings")}
            className="justify-center w-9 h-9 px-0 py-0"
          >
            <Settings size={16} />
          </NavItem>
          <NavItem
            onPress={() => navigate("/updates")}
            aria-label={mark?.name ?? "Updates"}
            isSelected={isActive("/updates")}
            className="relative justify-center w-9 h-9 px-0 py-0"
          >
            <ArrowDownToLine size={16} />
            {mark && <UpdateMark title={mark.title} className="absolute top-1.5 right-1.5" />}
          </NavItem>
        </div>
      </aside>
    );
  }

  return (
    <aside
      data-region="side-nav"
      className="w-60 h-full flex flex-col border-r border-border bg-bg-base shrink-0"
    >
      <nav className="flex-1 px-3 pt-3 overflow-auto">
        <NavItem
          onPress={() => navigate("/")}
          isSelected={isActive("/")}
          className="w-full justify-between"
        >
          <span className="flex items-center gap-2">
            <Layers size={14} />
            All Benches
          </span>
          <NotificationIndicator notifications={collectActionNeeded(allBenches ?? [])} />
        </NavItem>
        {isPileAway && <HiddenPileItem onPress={returnToPile} itemRef={pileItemRef} />}

        <div className="mt-6">
          {/* The section label doubles as the destination for the projects
              overview, so it keeps the section-header type role. */}
          <div className="flex items-center justify-between gap-1 pb-2">
            <NavItem
              onPress={() => navigate("/projects")}
              isSelected={isActive("/projects")}
              className="flex-1"
            >
              <span className="text-11 font-semibold uppercase tracking-label">Projects</span>
            </NavItem>
            {(projects?.length ?? 0) > 0 && (
              <IconButton onPress={openRegisterModal} label="Register project" className="p-0.5">
                <Plus size={14} />
              </IconButton>
            )}
          </div>
          {(projects?.length ?? 0) > 0 && (
            <>
              <div className="space-y-0.5">
                {projects?.map((project) => (
                  <ProjectSidebarRow
                    key={project.id}
                    project={project}
                    projectBenches={benchesByProject.get(project.id) ?? []}
                    isProjectActive={isProjectActive(project.id)}
                    isBenchActive={isBenchActive}
                    otherWindows={otherWindows}
                    navigate={navigate}
                  />
                ))}
              </div>
              <NavItem onPress={openRegisterModal} className="w-full gap-2 mt-0.5 text-12">
                <Plus size={12} />
                Register project
              </NavItem>
            </>
          )}
        </div>
      </nav>

      <div className="px-3 py-3 border-t border-border space-y-0.5">
        <div className="flex items-center gap-1">
          <NavItem
            onPress={() => navigate("/settings")}
            isSelected={isActive("/settings")}
            className="w-full gap-2"
          >
            <Settings size={14} />
            Settings
          </NavItem>
          <IconButton
            onPress={() => setCollapsed(true)}
            label="Collapse sidebar"
            aria-expanded={true}
            className="shrink-0 p-2"
          >
            <PanelLeftClose size={14} />
          </IconButton>
        </div>
        <NavItem
          onPress={() => navigate("/updates")}
          aria-label={mark?.name}
          isSelected={isActive("/updates")}
          className="w-full gap-2"
        >
          <ArrowDownToLine size={14} />
          Updates
          {mark && <UpdateMark title={mark.title} className="ml-auto" />}
        </NavItem>
      </div>
    </aside>
  );
}

function ProjectSidebarRow({
  project,
  projectBenches,
  isProjectActive,
  isBenchActive,
  otherWindows,
  navigate,
}: {
  project: RegisteredProject;
  projectBenches: Bench[];
  isProjectActive: boolean;
  isBenchActive: (projectId: string, benchId: number) => boolean;
  otherWindows: RouboWindowKey[];
  navigate: (path: string) => void;
}) {
  return (
    <div data-project-id={project.id}>
      <NavItem
        onPress={() => navigate(`/projects/${project.id}`)}
        isSelected={isProjectActive}
        className="w-full justify-between gap-2"
      >
        <span className="truncate">{project.config?.project?.displayName ?? project.id}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          <NotificationIndicator notifications={collectActionNeeded(projectBenches)} />
          {projectBenches.length > 0 && (
            <span className="text-11 font-medium text-text-secondary tabular-nums min-w-[18px] text-center">
              {projectBenches.length}
            </span>
          )}
        </div>
      </NavItem>
      {projectBenches.map((bench) => {
        const active = isBenchActive(project.id, bench.id);
        const isPoppedOut = otherWindows.includes(benchWindowKey(project.id, bench.id));
        const page = `/projects/${project.id}/benches/${bench.id}`;
        const openHere = () => navigate(page);
        const focusWindow = () => void showBenchWindow(project.id, bench.id).catch(openHere);
        return (
          <NavItem
            key={bench.id}
            // In the window of a terminal, the address of its bench leads back to the terminal.
            onPress={isPoppedOut && ownBench()?.path !== page ? focusWindow : openHere}
            isSelected={active}
            className="w-full gap-2 pl-7 text-12"
          >
            <span
              role="img"
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${STATUS_DOT_CLASSES[BENCH_STATUS_TONE[bench.status]]}`}
              aria-label={bench.status}
            />
            <span className="font-mono text-11 truncate">{bench.branch}</span>
            {isPoppedOut && (
              <PictureInPicture2
                size={12}
                role="img"
                aria-label="In its own window"
                className="shrink-0"
              />
            )}
            {!active && <NotificationIndicator notifications={bench.notifications} />}
          </NavItem>
        );
      })}
    </div>
  );
}
