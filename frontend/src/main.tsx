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

const client = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 10_000 } },
  mutationCache: new MutationCache({ onSuccess: () => undefined }),
});

const Placeholder = ({ title }: { title: string }) => <div className="p-10 text-ink-3">{title}（建设中）</div>;

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: "/", element: <DashboardPage /> },
      { path: "/tasks", element: <TasksPage /> },
      { path: "/tasks/*", element: <Placeholder title="任务详情" /> },
      { path: "/areas/*", element: <Placeholder title="场景" /> },
      { path: "/review/*", element: <Placeholder title="审核" /> },
      { path: "/materials/*", element: <Placeholder title="物料" /> },
      { path: "/purchasing", element: <Placeholder title="采购" /> },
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
