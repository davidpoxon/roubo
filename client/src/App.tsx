import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Routes, Route, Navigate, useMatch, useLocation, useNavigate } from "react-router";
import ProjectSidebar from "./components/ProjectSidebar";
import ErrorBoundary from "./components/ErrorBoundary";
import TitleBar from "./components/TitleBar";
import { useProjects } from "./hooks/useProjects";
import { ALL_BENCHES_KEY } from "./hooks/useBenches";
import BenchDashboard from "./components/BenchDashboard";
import AllBenchesView from "./components/AllBenchesView";
import BenchesTab from "./components/BenchesTab";
import ProjectSettingsTab from "./components/ProjectSettingsTab";
import ProjectSettings from "./components/ProjectSettings";
import UpdatesPage from "./components/UpdatesPage";
import BenchDetail from "./components/BenchDetail";
import JigEditor from "./components/jig-editor/JigEditor";
import { useThemeSync } from "./hooks/useSettings";
import { useNotificationStream } from "./hooks/useNotificationStream";
import { useAppBadge } from "./hooks/useAppBadge";
import { useMenuNav } from "./hooks/useMenuNav";
import { useDeepLink } from "./hooks/useDeepLink";
import { useFocusSession } from "./hooks/useFocusSession";
import { useReadyNotice } from "./hooks/useReadyNotice";
import { useWhatsNew } from "./hooks/useWhatsNew";
import { RegisterProjectModalProvider } from "./components/RegisterProjectModalProvider";
import { DeclinedSourceOffersProvider } from "./components/DeclinedSourceOffersProvider";
import ProjectDeclaredSourceOffer from "./components/marketplace/ProjectDeclaredSourceOffer";
import SystemStatusBanner from "./components/SystemStatusBanner";
import InputChangeNotices from "./components/InputChangeNotices";
import WindowCapNotice from "./components/WindowCapNotice";
import ReadyNotice from "./components/updates/ReadyNotice";
import WhatsNewNotice from "./components/updates/WhatsNewNotice";
import { fetchAllBenches } from "./lib/api";
import FacetRoute from "./components/FacetRoute";
import { onShowBench, ownBench, ownFacet } from "./lib/window-mode";

export default function App() {
  useThemeSync();
  useNotificationStream();
  useAppBadge();
  useDeepLink();
  useFocusSession();
  useMenuNav();
  const readyNotice = useReadyNotice();
  const whatsNew = useWhatsNew();
  const projectMatch = useMatch({ path: "/projects/:projectId", end: false });
  const projectId = projectMatch?.params.projectId;
  const location = useLocation();
  const { data: projects } = useProjects();
  const currentProject = projectId ? projects?.find((p) => p.id === projectId) : undefined;
  const projectName = currentProject?.config?.project?.displayName ?? projectId;
  // The window of a bench has no sidebar and carries the name of the bench. A link can
  // lead to another page, such as the settings, and there the sidebar is the way back.
  const bench = ownBench();
  // The window of a terminal has the address of its bench, and shows only the terminal there.
  // On another page it is as the window of a bench.
  const isOwnPage = bench?.path === location.pathname;
  const facet = isOwnPage ? ownFacet() : null;
  const isBenchWindow = isOwnPage && !facet;
  const benchName = isBenchWindow ? `Bench ${bench.benchId} (${projectName})` : undefined;
  useEffect(() => {
    if (!benchName) return;
    const before = document.title;
    document.title = benchName;
    return () => void (document.title = before);
  }, [benchName]);
  const navigate = useNavigate();
  const wayBack = isOwnPage ? undefined : bench?.path;
  useEffect(() => {
    if (wayBack) return onShowBench(() => void navigate(wayBack));
  }, [wayBack, navigate]);
  // The window of a bench or of its terminal goes with the bench, on each of its pages,
  // because the next bench can get the same number. A read that failed says nothing about
  // the bench.
  // This read also goes on while the window is hidden, as the other reads do not. It has
  // no retry, because a retry waits until the window is shown and holds up each next read.
  const { data: benches } = useQuery({
    queryKey: ALL_BENCHES_KEY,
    queryFn: fetchAllBenches,
    enabled: bench !== null,
    retry: false,
    refetchInterval: 5000,
    refetchIntervalInBackground: true,
  });
  const isCleared =
    bench !== null &&
    benches !== undefined &&
    !benches.some((b) => b.projectId === bench.projectId && String(b.id) === bench.benchId);
  useEffect(() => {
    // A window that cannot close stays, as the last one does.
    if (isCleared) window.roubo?.closeWindow().catch(() => undefined);
  }, [isCleared]);
  const projectOfCleared = isCleared && isBenchWindow ? bench.projectId : undefined;
  useEffect(() => {
    if (projectOfCleared) void navigate(`/projects/${projectOfCleared}`);
  }, [projectOfCleared, navigate]);
  if (facet) {
    return (
      <ErrorBoundary>
        <FacetRoute facet={facet} benchName={`Bench ${facet.benchId} (${projectName})`} />
      </ErrorBoundary>
    );
  }
  return (
    <DeclinedSourceOffersProvider>
      <RegisterProjectModalProvider>
        <div className="flex flex-col h-screen">
          <TitleBar projectName={benchName ?? projectName} />
          <SystemStatusBanner />
          {projectId && (
            <ProjectDeclaredSourceOffer projectId={projectId} project={currentProject} />
          )}
          <div className="flex flex-1 min-h-0">
            {!isBenchWindow && (
              <ProjectSidebar closedNotice={readyNotice?.isClosed ? readyNotice : null} />
            )}
            <main className="flex-1 overflow-auto flex flex-col">
              {/* A render error in any route shows a recoverable panel instead of
                  blanking the whole window. Keyed on pathname so navigating away
                  clears a failed route. */}
              <ErrorBoundary resetKey={location.pathname}>
                <Routes>
                  <Route path="/" element={<AllBenchesView />} />
                  <Route path="/projects" element={<BenchDashboard />} />
                  <Route path="/projects/:projectId" element={<BenchDashboard />}>
                    <Route index element={<BenchesTab />} />
                    <Route path="settings/*" element={<ProjectSettingsTab />} />
                    <Route path="*" element={<Navigate to=".." relative="path" replace />} />
                  </Route>
                  <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
                  <Route path="/settings" element={<ProjectSettings />} />
                  <Route path="/updates" element={<UpdatesPage newVersion={whatsNew?.version} />} />
                  <Route path="/jigs/new" element={<JigEditor mode="create" scope="global" />} />
                  <Route
                    path="/jigs/edit/:jigId"
                    element={<JigEditor mode="edit" scope="global" />}
                  />
                  <Route
                    path="/projects/:projectId/jigs/new"
                    element={<JigEditor mode="create" scope="project" />}
                  />
                  <Route
                    path="/projects/:projectId/jigs/edit/:jigId"
                    element={<JigEditor mode="edit" scope="project" />}
                  />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </ErrorBoundary>
            </main>
          </div>
          <InputChangeNotices />
          <WindowCapNotice />
          {/* Above the save bar of a settings page and above a toast of one line. */}
          <div className="fixed right-6 bottom-16 z-40 flex w-[340px] max-w-[calc(100%-3rem)] flex-col gap-3">
            <WhatsNewNotice whatsNew={whatsNew} />
            <ReadyNotice notice={readyNotice} />
          </div>
        </div>
      </RegisterProjectModalProvider>
    </DeclinedSourceOffersProvider>
  );
}
