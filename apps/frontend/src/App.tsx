import { useState, useEffect } from "react";
import { JobMonitoring } from "./components/JobMonitoring";
import { PostsList } from "./components/PostsList";
import { CredentialsPage } from "./pages/CredentialsPage";
import { AccountWarning } from "./components/AccountWarning";
import { Button } from "./components/ui/button";
import { signOut } from "./session/session";
import { FileText, Activity, Key, LogOut } from "lucide-react";
import { AccountContextProvider } from "./context/AccountContextProvider";
import { LiveIndicator } from "./live/LiveIndicator";
import { LiveProvider } from "./live/LiveProvider";

type TabType = "posts" | "control" | "settings";

const tabs = [
  { id: "posts", label: "Posts", icon: FileText },
  { id: "control", label: "Control Center", icon: Activity },
  { id: "settings", label: "Accounts", icon: Key },
] as const;

function App() {
  const [activeTab, setActiveTab] = useState<TabType>(() => {
    // Initialize from URL on mount
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get("tab") as TabType | null;
    if (tabParam && ["posts", "control", "settings"].includes(tabParam)) {
      return tabParam;
    }
    return "posts";
  });

  // Update URL when tab changes
  const handleTabChange = (tab: TabType) => {
    setActiveTab(tab);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", tab);
    window.history.pushState({}, "", `${window.location.pathname}?${params}`);
  };

  const [signOutError, setSignOutError] = useState("");
  const handleSignOut = async () => {
    try {
      await signOut();
      window.location.reload();
    } catch {
      setSignOutError("Could not sign out. Try again.");
    }
  };

  // Handle browser back/forward
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab") as TabType | null;
      setActiveTab(tabs.some((tab) => tab.id === tabParam) && tabParam ? tabParam : "posts");
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  return (
    <LiveProvider><AccountContextProvider>
      <div className="min-h-screen bg-background">
        <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-background focus:p-2">
          Skip to content
        </a>
        <header className="border-b bg-background">
          <div className="container mx-auto flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
            <a href="?tab=posts" className="flex items-center gap-2 font-semibold">
              <FileText aria-hidden="true" className="size-5" />
              Threads Post Scheduler
            </a>
            <nav aria-label="Main navigation" className="flex gap-1">
              {tabs.map(({ id, label, icon: Icon }) => (
                <a key={id} href={`?tab=${id}`}
                  aria-current={activeTab === id ? "page" : undefined}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    handleTabChange(id);
                  }}
                  className="flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-2 text-sm font-medium hover:bg-muted aria-[current=page]:bg-muted">
                  <Icon aria-hidden="true" className="size-4" />
                  {label}
                </a>
              ))}
            </nav>
            <div className="flex items-center gap-2">
              <LiveIndicator />
              <Button variant="ghost" size="sm" onClick={handleSignOut}>
                <LogOut aria-hidden="true" className="size-4" />Sign out
              </Button>
            </div>
            {signOutError && <p role="alert" className="w-full text-sm text-red-700">{signOutError}</p>}
          </div>
        </header>

        <main id="main-content" className="container mx-auto px-4 py-5 sm:py-8">
          <AccountWarning onOpenAccounts={activeTab === "settings" ? undefined : () => handleTabChange("settings")} />
          {activeTab === "posts" && <PostsList onConnectAccount={() => handleTabChange("settings")} />}

          {/* Control Center Tab */}
          {activeTab === "control" && <JobMonitoring />}

          {/* Settings Tab */}
          {activeTab === "settings" && <CredentialsPage />}
        </main>

        {/* Debug Panel */}
        {/* <SchedulerDebug /> */}
      </div>
    </AccountContextProvider></LiveProvider>
  );
}

export default App;
