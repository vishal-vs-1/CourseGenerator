/* Course workspace page: orchestrates the three everyday views (Learn,
 * Practice, Materials) plus contextual dialogs for generation, editing,
 * coverage, build history, export, add-material, curation, Ask, and the source
 * player. URL sync, data fetching, SSE updates, build/material actions, and
 * reader state live in the focused hooks under components/course/. */

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { X } from "lucide-react";

import { api } from "../api";
import { AnimatedDetails } from "../components/AnimatedDetails";
import { useToast } from "../components/ToastProvider";
import { AddMaterialModal } from "../components/creation/AddMaterialModal";
import { AskDrawer } from "../components/features/AskDrawer";
import { BuildHistoryPanel } from "../components/features/BuildHistoryPanel";
import { CoveragePanel } from "../components/features/CoveragePanel";
import { CurationPanel } from "../components/features/CurationPanel";
import { PlaylistSyncPanel } from "../components/features/PlaylistSyncPanel";
import { SourcePlayer } from "../components/features/SourcePlayer";
import type { SourcePlayerReference } from "../components/features/SourcePlayer";
import { AnimatedModal } from "../components/motion";
import { CourseBackupCard } from "../components/course/CourseBackupCard";
import { EditCourseDialog, GenerateDialog } from "../components/course/CourseDialogs";
import { CourseHeader } from "../components/course/CourseHeader";
import { CoursePracticeTab } from "../components/course/CoursePracticeTab";
import { CourseStatusStrip } from "../components/course/CourseStatusStrip";
import { EmptyCourseState } from "../components/course/EmptyCourseState";
import { MaterialCard } from "../components/course/MaterialCard";
import { ModelFallbackModal } from "../components/course/ModelFallbackModal";
import { QuickSetup } from "../components/course/QuickSetup";
import { ReaderRail } from "../components/course/ReaderRail";
import { TopicMergeDialog } from "../components/course/TopicMergeDialog";
import { TopicMobileDisclosure, TopicSidebar } from "../components/course/TopicSidebar";
import { TopicReader } from "../components/course/TopicReader";
import { useCourseBuild } from "../components/course/useCourseBuild";
import { useCourseData } from "../components/course/useCourseData";
import type { CourseNotify } from "../components/course/useCourseData";
import { useCourseMaterials } from "../components/course/useCourseMaterials";
import { useCourseReader } from "../components/course/useCourseReader";
import { ErrorBanner, Spinner } from "../components/ui";
import { coverPaletteFor } from "../components/dashboard/coverPresets";
import type { AskCitation, DuplicateTopicGroup, TopicReference } from "../types";

/** Render the course workspace (Learn / Practice / Materials + dialogs). */
export default function CoursePage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const notify = useCallback<CourseNotify>(
    (message, tone = "info") => {
      pushToast({ message, tone });
    },
    [pushToast],
  );

  const data = useCourseData({ notify });
  const build = useCourseBuild({
    courseId: data.courseId,
    detail: data.detail,
    load: data.load,
    setError: data.setError,
    notify,
  });
  const materials = useCourseMaterials({
    courseId: data.courseId,
    detail: data.detail,
    load: data.load,
    setError: data.setError,
    notify,
    setAutoBuild: build.setAutoBuild,
  });

  const {
    courseId,
    view,
    setView,
    detail,
    notesMap,
    notesLoaded,
    notesLoading,
    notesError,
    retryNotes,
    error,
    refreshing,
    onRefresh,
    selectedTopic,
    selectedIndex,
    selectedPrev,
    selectedNext,
    selectedNote,
    selectedMinutes,
    topicQuizCount,
    showQuickSetup,
    setSelectedTopicId,
    refreshAll,
    load,
    buildHistoryKey,
  } = data;

  const reader = useCourseReader({
    courseId,
    view,
    setView,
    setSelectedTopicId,
    detail,
    notesMap,
    selectedTopic,
    selectedPrev,
    selectedNext,
    selectedNote,
    topicQuizCount,
    showQuickSetup,
    setError: data.setError,
    reloadCourse: load,
    fallbackPrompt: build.fallbackPrompt,
  });

  // Mirror reader focus mode on <body> so global chrome can step aside while
  // the learner is reading; always clean up when leaving the mode or page.
  useEffect(() => {
    const active = reader.focusMode && view === "learn";
    document.body.classList.toggle("reader-focus-mode", active);
    return () => {
      document.body.classList.remove("reader-focus-mode");
    };
  }, [reader.focusMode, view]);

  const [curationOpen, setCurationOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askQuote, setAskQuote] = useState<string | null>(null);
  const [playerReference, setPlayerReference] = useState<SourcePlayerReference | null>(null);
  const [highlightsRefreshKey, setHighlightsRefreshKey] = useState(0);
  const [addMaterialOpen, setAddMaterialOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [duplicateGroups, setDuplicateGroups] = useState<DuplicateTopicGroup[]>([]);
  const [duplicatesKey, setDuplicatesKey] = useState(0);
  const [mergeOpen, setMergeOpen] = useState(false);
  const duplicatesActive = view === "materials" || mergeOpen;

  const openCuration = useCallback(() => setCurationOpen(true), []);
  const closeCuration = useCallback(() => setCurationOpen(false), []);
  const openAsk = useCallback((quote?: string) => {
    setAskQuote(quote ?? null);
    setAskOpen(true);
  }, []);
  const closeAsk = useCallback(() => {
    setAskOpen(false);
    setAskQuote(null);
  }, []);
  const closePlayer = useCallback(() => setPlayerReference(null), []);
  const openReference = useCallback((ref: TopicReference) => {
    setPlayerReference({ source_id: ref.source_id, ts: ref.ts, page: ref.page });
  }, []);
  const openCitation = useCallback((citation: AskCitation) => {
    setAskOpen(false);
    setAskQuote(null);
    setPlayerReference({
      source_id: citation.source_id,
      ts: citation.ts,
      page: citation.page,
    });
  }, []);
  const bumpHighlights = useCallback(() => setHighlightsRefreshKey((key) => key + 1), []);
  const refreshCourseContent = useCallback(() => {
    void refreshAll();
  }, [refreshAll]);

  // A started build reports progress in the global BuildDock; close the setup
  // dialog as soon as the server confirms it is running. Reopening while a
  // build is running still shows the minimal Working/ Cancel state.
  useEffect(() => {
    if (detail?.building) setGenerateOpen(false);
  }, [detail?.building]);

  // Reader link "Open Visual OCR settings" asks Materials to open Generate.
  useEffect(() => {
    function onOpenGenerate() {
      setGenerateOpen(true);
    }
    window.addEventListener("cg:open-generate", onOpenGenerate);
    return () => window.removeEventListener("cg:open-generate", onOpenGenerate);
  }, []);

  // Load duplicate-topic suggestions lazily when Materials is opened (or while
  // the merge review dialog is open), keeping course-detail polling lightweight.
  useEffect(() => {
    if (!courseId || !duplicatesActive) return;
    let cancelled = false;
    api
      .getDuplicateTopics(courseId)
      .then((payload) => {
        if (!cancelled) {
          setDuplicateGroups(Array.isArray(payload?.groups) ? payload.groups : []);
        }
      })
      .catch(() => {
        if (!cancelled) setDuplicateGroups([]);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, duplicatesActive, duplicatesKey]);

  // Reload course content and duplicate suggestions after a merge or undo.
  const onMergeChanged = useCallback(async () => {
    setDuplicatesKey((key) => key + 1);
    await Promise.resolve(refreshAll()).catch(() => undefined);
  }, [refreshAll]);

  if (!detail && !error) {
    return (
      <div className="text-muted flex items-center gap-3 text-sm">
        <Spinner /> Loading course…
      </div>
    );
  }
  if (!detail) return <ErrorBanner message={error} />;

  const palette = coverPaletteFor(detail.course.title, detail.cover_color);
  const topicNavProps = {
    courseId,
    allTopics: detail.topics,
    filteredTopics: reader.filteredTopics,
    activeTopicId: selectedTopic?.id ?? null,
    bookmarks: reader.bookmarks,
    bookmarksOnly: reader.bookmarksOnly,
    topicQuery: reader.topicQuery,
    onTopicQueryChange: reader.setTopicQuery,
    onToggleBookmarksOnly: reader.onToggleBookmarksOnly,
    onSelectTopic: setSelectedTopicId,
  };

  return (
    <div className="course-wide space-y-5">
      {!reader.focusMode ? (
        <CourseHeader
          courseId={courseId}
          detail={detail}
          palette={palette}
          deadCount={materials.deadCount}
          cancelling={build.cancelling}
          refreshing={refreshing}
          view={view}
          onRefresh={onRefresh}
          onSetView={setView}
          onOpenCuration={openCuration}
          onOpenEdit={() => setEditOpen(true)}
          onOpenGenerate={() => setGenerateOpen(true)}
          onOpenCoverage={() => setCoverageOpen(true)}
          onOpenHistory={() => setHistoryOpen(true)}
          onOpenExport={() => setExportOpen(true)}
        />
      ) : null}

      <ErrorBanner message={error} />

      {view === "learn" && (
        <div>
          {showQuickSetup ? (
            <QuickSetup
              courseTitle={detail.course.title}
              palette={palette}
              busy={materials.busy}
              buildBusy={build.buildingBusy || detail.building}
              onAddOnly={materials.addQuickMaterial}
              onBuild={materials.onQuickBuild}
              onOpenSettings={() => setGenerateOpen(true)}
            />
          ) : detail.topics.length === 0 ? (
            <EmptyCourseState
              building={detail.building}
              sourceCount={detail.sources.length}
              palette={palette}
              onOpenSettings={detail.sources.length > 0 ? () => setGenerateOpen(true) : () => setView("materials")}
            />
          ) : (
            <div
              className={
                reader.focusMode
                  ? "grid grid-cols-1 items-start gap-6"
                  : "grid grid-cols-1 items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)_200px]"
              }
            >
              {!reader.focusMode ? (
                <TopicSidebar
                  {...topicNavProps}
                  completedTopics={detail.read_topics}
                  totalTopics={detail.topics.length}
                />
              ) : null}

              <div className={`min-w-0 ${reader.focusMode ? "mx-auto w-full max-w-[48rem]" : "w-full"}`}>
                {!reader.focusMode ? (
                  <TopicMobileDisclosure
                    {...topicNavProps}
                    selectedIndex={selectedIndex}
                    topicsCount={detail.topics.length}
                    completedTopics={detail.read_topics}
                    filteredCount={reader.filteredTopics.length}
                  />
                ) : null}

                {selectedTopic ? (
                  <TopicReader
                    courseId={courseId}
                    courseTitle={detail.course.title}
                    coverColor={detail.cover_color}
                    topic={selectedTopic}
                    topicIndex={selectedIndex}
                    topicsCount={detail.topics.length}
                    note={selectedNote}
                    notesLoaded={notesLoaded}
                    notesLoading={notesLoading}
                    notesError={notesError}
                    onRetryNotes={retryNotes}
                    minutes={selectedMinutes}
                    prevTopic={selectedPrev}
                    nextTopic={selectedNext}
                    bookmarked={reader.bookmarks.has(selectedTopic.id)}
                    onToggleBookmark={() => reader.toggleBookmark(selectedTopic.id)}
                    onSelectTopic={setSelectedTopicId}
                    focusMode={reader.focusMode}
                    onToggleFocusMode={reader.onToggleFocusMode}
                    startingQuiz={reader.startingQuiz}
                    topicQuizCount={topicQuizCount}
                    onQuizTopic={reader.onQuizTopic}
                    onOpenSettings={() => setGenerateOpen(true)}
                    onOpenAsk={openAsk}
                    onOpenReference={openReference}
                    highlightsRefreshKey={highlightsRefreshKey}
                    onHighlightsChanged={bumpHighlights}
                    onQuestionsExtended={refreshCourseContent}
                    onTopicStatusChanged={() => void load()}
                    onToast={notify}
                  />
                ) : null}
              </div>

              {!reader.focusMode ? (
                <aside className="hidden xl:sticky xl:top-20 xl:block" aria-label="Reading aids">
                  <ReaderRail
                    note={selectedNote}
                    activeSection={reader.activeSection}
                    onSelectSection={reader.setActiveSection}
                    onJumpToSources={reader.jumpToSources}
                  />
                </aside>
              ) : null}
            </div>
          )}
        </div>
      )}

      {view === "practice" && (
        <div className="animate-rise mx-auto max-w-4xl">
          <CoursePracticeTab courseId={courseId} />
        </div>
      )}

      {view === "materials" && (
        <div className="animate-rise mx-auto max-w-4xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-ink text-lg font-semibold">Materials</h2>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-primary !py-2 text-xs"
                onClick={() => setAddMaterialOpen(true)}
              >
                + Add material
              </button>
              <button
                type="button"
                className="btn-ghost !py-2 text-xs"
                onClick={() => setGenerateOpen(true)}
              >
                Generate
              </button>
            </div>
          </div>

          <CourseStatusStrip
            detail={detail}
            view={view}
            buildBusy={build.buildingBusy}
            cancelling={build.cancelling}
            autoBuild={build.autoBuild}
            onToggleAutoBuild={build.onToggleAutoBuild}
            onBuildNow={() => setGenerateOpen(true)}
            onRetryDead={materials.onRetryDead}
            onCancelBuild={() => void build.onCancelBuild()}
            onOpenSettings={() => setGenerateOpen(true)}
            onOpenVisualSettings={() => setGenerateOpen(true)}
            onEnableVisualAndRetry={materials.onEnableVisualAndRetry}
          />

          {duplicateGroups.length > 0 ? (
            <section
              className="border-amberline bg-amberbg text-amberink flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs"
              aria-label="Possible duplicate topics"
            >
              <span className="font-medium">
                {duplicateGroups.length} possible duplicate{" "}
                {duplicateGroups.length === 1 ? "group" : "groups"}
              </span>
              <button
                type="button"
                className="btn-primary !h-8 !px-3 !py-0 text-xs"
                onClick={() => setMergeOpen(true)}
              >
                Review →
              </button>
            </section>
          ) : null}

          <MaterialCard
            courseId={courseId}
            visibleSources={materials.visibleSources}
            totalSources={materials.totalSources}
            doneCount={materials.doneCount}
            deadCount={materials.deadCount}
            sourceQuery={materials.sourceQuery}
            onSourceQueryChange={materials.setSourceQuery}
            stateFilter={materials.stateFilter}
            onStateFilterChange={materials.setStateFilter}
            onRetryDead={materials.onRetryDead}
            onRetry={materials.onRetry}
            onDeleteSource={materials.onDeleteSource}
          />

          <AnimatedDetails
            className="panel px-4 py-3 text-sm"
            summaryClassName="text-ink2 flex w-full cursor-pointer items-center gap-2 font-medium"
            summary="Playlist sync"
          >
            <div className="pt-3">
              <PlaylistSyncPanel courseId={courseId} onToast={notify} />
            </div>
          </AnimatedDetails>
        </div>
      )}

      <ModelFallbackModal
        prompt={build.fallbackPrompt}
        buildingBusy={build.buildingBusy}
        onCancel={build.onDismissFallback}
        onTryDefault={build.onTryDefaultModel}
      />

      <AddMaterialModal
        courseId={courseId}
        open={addMaterialOpen}
        onClose={() => setAddMaterialOpen(false)}
        onAdded={refreshCourseContent}
        onToast={notify}
      />

      <GenerateDialog
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        build={{
          building: detail.building,
          topicCount: detail.topic_count,
          manualNotes: detail.generation.manual_notes,
          buildProgress: detail.build_progress,
          buildModel: build.buildModel,
          buildModels: build.buildModels,
          modelOptions: build.modelOptions,
          buildModelValid: build.buildModelValid,
          buildThinking: build.buildThinking,
          buildingBusy: build.buildingBusy,
          cancelling: build.cancelling,
          savingDefault: build.savingDefault,
          saveDefaultNotice: build.saveDefaultNotice,
          saveDefaultError: build.saveDefaultError,
          buildError: build.buildError,
          reviewMode: build.reviewMode,
          reviewerModel: build.reviewerModel,
          reviewerThinking: build.reviewerThinking,
          onBuildModelChange: build.onBuildModelChange,
          onThinkingChange: build.onThinkingChange,
          onReviewModeChange: build.setReviewMode,
          onReviewerModelChange: build.setReviewerModel,
          onReviewerThinkingChange: build.setReviewerThinking,
          onSaveAsDefault: build.onSaveAsDefault,
          onBuildClick: build.onBuildClick,
          onUseDefault: build.onUseDefault,
          onCancelBuild: build.onCancelBuild,
        }}
        visual={{
          enabled: detail.visual_enabled,
          hasVideo: detail.sources.some(
            (source) => source.kind === "youtube_video" || source.kind === "local_video",
          ),
          timing: detail.visual_timing,
          height: detail.visual_height,
          onToggle: materials.onToggleVisual,
          onTimingChange: materials.onTimingChange,
          onHeightChange: materials.onHeightChange,
          onAddPictures: materials.onAddPictures,
        }}
        notesSummary={
          detail.topic_count > 0
            ? `${detail.generation.notes_current} of ${detail.topic_count} notes up to date · ${detail.generation.questions_total} questions`
            : undefined
        }
      />

      <EditCourseDialog
        detail={detail}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onUpdated={refreshCourseContent}
      />

      <AnimatedModal open={coverageOpen} onClose={() => setCoverageOpen(false)} ariaLabel="Coverage">
        <div className="max-h-[90vh] w-[min(96vw,64rem)] overflow-y-auto">
          <div className="panel p-2">
            <div className="flex justify-end p-1">
              <button
                type="button"
                className="btn-quiet !p-1"
                aria-label="Close coverage"
                onClick={() => setCoverageOpen(false)}
              >
                <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <CoveragePanel
              courseId={courseId}
              onToast={notify}
              onOpenSettings={() => navigate("/settings")}
              onChanged={refreshCourseContent}
            />
          </div>
        </div>
      </AnimatedModal>

      <AnimatedModal open={historyOpen} onClose={() => setHistoryOpen(false)} ariaLabel="Build history">
        <div className="panel max-h-[90vh] w-[min(96vw,48rem)] overflow-y-auto p-4">
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              className="btn-quiet !p-1"
              aria-label="Close build history"
              onClick={() => setHistoryOpen(false)}
            >
              <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
          <BuildHistoryPanel courseId={courseId} refreshKey={buildHistoryKey} />
        </div>
      </AnimatedModal>

      <AnimatedModal open={exportOpen} onClose={() => setExportOpen(false)} ariaLabel="Export and backup">
        <div className="max-h-[90vh] w-[min(96vw,48rem)] overflow-y-auto">
          <div className="panel p-2">
            <div className="flex justify-end p-1">
              <button
                type="button"
                className="btn-quiet !p-1"
                aria-label="Close export"
                onClick={() => setExportOpen(false)}
              >
                <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <div className="p-2">
              <CourseBackupCard courseId={courseId} courseTitle={detail.course.title} />
            </div>
          </div>
        </div>
      </AnimatedModal>

      <CurationPanel
        courseId={courseId}
        initialTopicId={selectedTopic?.id ?? null}
        open={curationOpen}
        onClose={closeCuration}
        onChanged={refreshCourseContent}
        onToast={notify}
      />

      <TopicMergeDialog
        courseId={courseId}
        open={mergeOpen}
        groups={duplicateGroups}
        onClose={() => setMergeOpen(false)}
        onChanged={onMergeChanged}
        onToast={notify}
      />

      <AskDrawer
        courseId={courseId}
        topicId={selectedTopic?.id ?? null}
        open={askOpen}
        onClose={closeAsk}
        initialQuote={askQuote ?? undefined}
        onOpenCitation={openCitation}
        onToast={notify}
      />

      {createPortal(
        <SourcePlayer
          courseId={courseId}
          sources={detail.sources}
          reference={playerReference}
          onClose={closePlayer}
        />,
        document.body,
      )}
    </div>
  );
}
