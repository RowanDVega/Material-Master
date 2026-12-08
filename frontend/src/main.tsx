import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Toaster } from "sonner";
import "./index.css";
import { Shell } from "./shell/Shell";
import { ConfirmProvider } from "./ui/overlay";
import { DashboardPage } from "./pages/Dashboard";
import { TasksPage } from "./pages/Tasks";
import { TaskDetailPage } from "./pages/tasks/TaskDetail";
import { TaskEditorPage } from "./pages/tasks/TaskEditor";
import { ComboEditorPage } from "./pages/tasks/ComboEditor";
import { ReviewQueuePage } from "./pages/review/ReviewQueue";
import { ReviewSessionPage } from "./pages/review/ReviewSession";
import { AreaDetailPage, AreasPage } from "./pages/areas/Areas";
import { MaterialsPage } from "./pages/materials/Materials";
import { MaterialDetailPage } from "./pages/materials/MaterialDetail";
import { MaterialInboxPage } from "./pages/materials/MaterialInbox";
import { MeshHubPage } from "./pages/meshes/MeshHub";
import { MeshDetailPage } from "./pages/meshes/MeshDetail";
import { PurchasingPage } from "./pages/purchasing/Purchasing";
import { MaterialPhotosPage } from "./pages/purchasing/MaterialPhotos";

const client = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 10_000 } },
  mutationCache: new MutationCache({ onSuccess: () => undefined }),
});

const Placeholder = ({ title }: { title: string }) => <div className="p-10 text-ink-3">{title}</div>;

const router = createBrowserRouter([
  { path: "/material-photos", element: <MaterialPhotosPage /> },
  { path: "/material-photos5", element: <MaterialPhotosPage /> },
  {
    element: <Shell />,
    children: [
      { path: "/", element: <DashboardPage /> },
      { path: "/tasks", element: <TasksPage /> },
      { path: "/tasks/new", element: <TaskEditorPage /> },
      { path: "/tasks/new-combo", element: <ComboEditorPage /> },
      { path: "/tasks/:taskId", element: <TaskDetailPage /> },
      { path: "/tasks/:taskId/edit", element: <TaskEditorPage /> },
      { path: "/tasks/:taskId/combo", element: <ComboEditorPage /> },
      { path: "/areas", element: <AreasPage /> },
      { path: "/areas/:areaId", element: <AreaDetailPage /> },
      { path: "/review", element: <ReviewQueuePage /> },
      { path: "/review/session", element: <ReviewSessionPage /> },
      { path: "/materials", element: <MaterialsPage /> },
      { path: "/materials/inbox", element: <MaterialInboxPage /> },
      { path: "/materials/:materialId", element: <MaterialDetailPage /> },
      { path: "/meshes", element: <MeshHubPage /> },
      { path: "/meshes/:captureId", element: <MeshDetailPage /> },
      { path: "/purchasing", element: <PurchasingPage /> },
      { path: "*", element: <Placeholder title="页面不存在" /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Tooltip.Provider>
        <ConfirmProvider>
          <RouterProvider router={router} />
          <Toaster position="top-center" toastOptions={{ className: "!rounded-xl !border-line !text-[13.5px] !shadow-[var(--shadow-pop)]" }} />
        </ConfirmProvider>
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
);
