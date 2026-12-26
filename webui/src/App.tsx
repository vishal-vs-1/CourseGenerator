import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { LayoutGroup, MotionConfig, motion } from "framer-motion";
import { BookOpen, HelpCircle, Moon, Search, Sun } from "lucide-react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useMatch,
  useParams,
} from "react-router-dom";

import { api } from "./api";
import { BuildDock } from "./components/BuildDock";
import CommandPalette, { OPEN_COMMAND_EVENT } from "./components/CommandPalette";
import { PageTransition } from "./components/motion";
import ShortcutHelp, { shouldToggleShortcutHelp } from "./components/ShortcutHelp";
import { ToastProvider } from "./components/ToastProvider";
import { Spinner } from "./components/ui";
import Dashboard from "./pages/Dashboard";
import NotFoundPage from "./pages/NotFoundPage";

// The library opens first, so only it is in the main file. Every other page
// (with its Markdown, maths, and diagram code) loads when it is needed.
const CoursePage = lazy(() => import("./pages/CoursePage"));
const ResultsPage = lazy(() => import("./pages/ResultsPage"));
const SelectPage = lazy(() => import("./pages/SelectPage"));
const SessionPage = lazy(() => import("./pages/SessionPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));

/** Spring used by the shared-layout active pill in the primary nav. */
const NAV_PILL_TRANSITION = {
  type: "spring",
  stiffness: 420,
  damping: 34,
} as const;

/* Navigation is supporting content: muted by default, one raised active pill
   whose shared layoutId slides between courses and settings. */
function navLinkClass(active: boolean): string {
  return `relative touch-target inline-flex items-center justify-center rounded-lg px-2 py-1.5 text-sm font-medium transition-colors sm:px-3 ${
    active ? "text-accentink" : "text-muted hover:bg-hover hover:text-ink"
  }`;
}

function RouteEffects() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0 });
    const parts = pathname.split("/").filter(Boolean);
    let title = "Library";
    if (parts[0] === "settings") title = "Settings";
    else if (parts[0] === "courses") {
      const sub = parts[2];
      title = sub === "select" ? "Select videos" : "Course";
    } else if (parts[0] === "sessions") {
      title = parts[2] === "results" ? "Results" : "Quiz";
    } else if (parts[0] === "404") {
      title = "Not found";
    }
    document.title = `${title} · Course Generator`;
  }, [pathname]);
  return null;
}

/** Old standalone notes links land on the canonical course reader. */
function NotesRedirect() {
  const { courseId = "" } = useParams();
  const location = useLocation();
  return <Navigate to={`/courses/${courseId}${location.search}`} replace />;
}

/** Old standalone practice pages now live inside the course Practice tab. */
function LegacyCourseTabRedirect({ tab, area }: { tab: string; area?: string }) {
  const { courseId = "" } = useParams();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("tab", tab);
  if (area) params.set("area", area);
  const query = params.toString();
  return <Navigate to={`/courses/${courseId}${query ? `?${query}` : ""}`} replace />;
}

/** Page body keyed by pathname so each route change rises in once. */
function RoutedContent() {
  const { pathname } = useLocation();
  return (
    <PageTransition key={pathname}>
      <Suspense
        fallback={
          <div className="flex justify-center py-24" role="status" aria-label="Loading page">
            <Spinner className="h-6 w-6" />
          </div>
        }
      >
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/courses/:courseId" element={<CoursePage />} />
          <Route path="/courses/:courseId/select" element={<SelectPage />} />
          <Route path="/courses/:courseId/notes" element={<NotesRedirect />} />
          <Route
            path="/courses/:courseId/quiz"
            element={<LegacyCourseTabRedirect tab="practice" />}
          />
          <Route
            path="/courses/:courseId/flashcards"
            element={<LegacyCourseTabRedirect tab="practice" area="flashcards" />}
          />
          <Route path="/sessions/:sessionId" element={<SessionPage />} />
          <Route path="/sessions/:sessionId/results" element={<ResultsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/404" element={<NotFoundPage />} />
          <Route path="*" element={<Navigate to="/404" replace />} />
        </Routes>
      </Suspense>
    </PageTransition>
  );
}

/** Apply a light/dark theme choice and persist it for next launch. */
function applyTheme(next: boolean): void {
  const theme = next ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("cg-theme", theme);
  } catch {
    /* private mode: theme still applies for this session */
  }
}

/** Light/dark switch: persists to localStorage, flips CSS variables. */
function ThemeToggle() {
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.theme !== "light",
  );
  useEffect(() => {
    const onToggle = () => {
      setDark((prev) => {
        const next = !prev;
        applyTheme(next);
        return next;
      });
    };
    window.addEventListener("cg-toggle-theme", onToggle);
    return () => window.removeEventListener("cg-toggle-theme", onToggle);
  }, []);
  function toggle() {
    const next = !dark;
    setDark(next);
    applyTheme(next);
  }
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={dark ? "Light mode" : "Dark mode"}
      className="text-muted hover:border-linestrong hover:bg-hover hover:text-ink touch-target flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface transition-colors"
    >
      {dark ? (
        <Sun className="h-[17px] w-[17px]" strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Moon className="h-[17px] w-[17px]" strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  );
}

function BrandMark() {
  return (
    <span className="bg-accent flex h-8 w-8 items-center justify-center rounded-lg text-[color:var(--accent-contrast)]">
      <BookOpen className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

/**
 * Discoverable header search trigger: opens the global CommandPalette via the
 * `cg:open-command` window event. Compact icon-only below `md`; expands into a
 * search-field affordance with a `Ctrl K` hint on larger screens.
 */
function HeaderSearchTrigger() {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_EVENT))}
      aria-label="Search courses, notes, questions, and transcripts"
      aria-keyshortcuts="Control+K Meta+K"
      title="Search courses & notes (Ctrl+K)"
      className="text-muted hover:border-linestrong hover:bg-hover hover:text-ink touch-target inline-flex h-8 w-8 shrink-0 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-0 transition-colors md:w-64 md:justify-start md:px-2.5 lg:w-72"
    >
      <Search className="h-[15px] w-[15px] shrink-0" strokeWidth={1.9} aria-hidden="true" />
      <span className="hidden min-w-0 flex-1 truncate text-left text-[13px] md:block">
        Search courses &amp; notes…
      </span>
      <kbd className="kbd hidden shrink-0 md:inline-flex">Ctrl K</kbd>
    </button>
  );
}

/**
 * Header shortcut reference trigger: opens the ShortcutHelp dialog from a
 * compact icon button beside the theme toggle so the action cluster keeps the
 * same spacing, border, and hover treatment. Hidden below `sm` so the 320px
 * header row fits without horizontal overflow; touch users get the same help
 * through the app's visible controls instead of a keyboard-only shortcut key.
 */
function HelpButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Keyboard shortcuts"
      aria-keyshortcuts="?"
      title="Keyboard shortcuts"
      className="text-muted hover:border-linestrong hover:bg-hover hover:text-ink touch-target hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface transition-colors sm:flex"
    >
      <HelpCircle className="h-[17px] w-[17px]" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/**
 * Primary navigation with a shared-layout active pill. Courses owns the
 * dashboard plus every course and session route; Settings owns /settings.
 * Links keep explicit `aria-current` so assistive tech tracks the same active
 * state the pill visualizes. The shortcut help and theme toggles ride at the
 * end of the same cluster so the header never gains another layout row.
 */
function PrimaryNav({ onOpenHelp }: { onOpenHelp: () => void }) {
  const { pathname } = useLocation();
  const coursesActive =
    pathname === "/" ||
    pathname === "/courses" ||
    pathname.startsWith("/courses/") ||
    pathname === "/sessions" ||
    pathname.startsWith("/sessions/");
  const settingsActive = pathname === "/settings" || pathname.startsWith("/settings/");
  const links: Array<{ to: string; label: string; active: boolean }> = [
    { to: "/", label: "Library", active: coursesActive },
    { to: "/settings", label: "Settings", active: settingsActive },
  ];

  return (
    <nav className="flex items-center gap-0.5 sm:gap-1" aria-label="Primary">
      <LayoutGroup id="primary-nav">
        {links.map((link) => (
          <Link
            key={link.to}
            to={link.to}
            aria-current={link.active ? "page" : undefined}
            className={navLinkClass(link.active)}
          >
            {link.active ? (
              <motion.span
                layoutId="primary-nav-active-pill"
                className="bg-accentsoft border-accentline absolute inset-0 rounded-lg border shadow-sm"
                transition={NAV_PILL_TRANSITION}
                aria-hidden="true"
              />
            ) : null}
            <span className="relative z-10">{link.label}</span>
          </Link>
        ))}
      </LayoutGroup>
      <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />
      <HelpButton onOpen={onOpenHelp} />
      <ThemeToggle />
    </nav>
  );
}

export default function App() {
  const [helpOpen, setHelpOpen] = useState(false);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  // Opening the app re-checks the gateway catalog (new/removed models) once;
  // failure keeps the persisted list untouched.
  useEffect(() => {
    void api.refreshModels().catch(() => undefined);
  }, []);

  // The course workspace is wider than other pages; the header follows it.
  const onCoursePage = useMatch("/courses/:courseId") !== null;

  // Global "?" toggles the shortcut reference. The helper ignores typing
  // targets, modifier chords, key repeats, and other open dialogs/menus so
  // single-key page shortcuts never stack on top of an active overlay.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const otherOverlayOpen =
        document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]') !== null;
      if (!shouldToggleShortcutHelp(event, helpOpen, otherOverlayOpen)) return;
      event.preventDefault();
      setHelpOpen((open) => !open);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [helpOpen]);

  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <div className="flex min-h-screen flex-col">
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:border focus:border-line focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-ink"
          >
            Skip to content
          </a>
          {/* `app-header` lets reader focus mode hide global chrome via CSS. */}
          <header className="app-header glass sticky top-0 z-40 border-b border-line">
            <div
              className={`mx-auto flex h-14 w-full items-center gap-1.5 px-3 sm:gap-4 sm:px-6 ${
                onCoursePage ? "header-wide" : "max-w-6xl"
              }`}
            >
              <Link
                to="/"
                aria-label="Course Generator home"
                className="flex shrink-0 items-center gap-2.5 rounded-lg"
              >
                <BrandMark />
                <span className="hidden text-[15px] font-semibold tracking-tight text-ink sm:inline">
                  Course Generator
                </span>
              </Link>
              <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2.5">
                <HeaderSearchTrigger />
                <PrimaryNav onOpenHelp={openHelp} />
              </div>
            </div>
          </header>

          <main
            id="main"
            tabIndex={-1}
            className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 focus:outline-none sm:px-6 sm:py-10"
          >
            <RouteEffects />
            <RoutedContent />
          </main>

          <BuildDock />
          <CommandPalette
            onToggleTheme={() => window.dispatchEvent(new Event("cg-toggle-theme"))}
          />
          <ShortcutHelp open={helpOpen} onClose={closeHelp} />
        </div>
      </ToastProvider>
    </MotionConfig>
  );
}
