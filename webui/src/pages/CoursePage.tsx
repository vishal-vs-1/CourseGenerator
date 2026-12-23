/* Course workspace page: orchestrates the Learn/Settings views by composing
 * focused components under components/course/ and the Phase 4 feature panels
 * under components/features/. URL sync, data fetching, SSE updates, toasts,
 * build/material actions, and reader state all live in hooks (useCourseData,
 * useCourseBuild, useCourseMaterials, useCourseReader); this component wires
 * hook state/callbacks into CourseHeader, TopicSidebar, TopicReader,
 * ReaderRail, MaterialCard, VisualCard, BuildCard, GenerationCard,
 * AdditionalSourceForms, PlaylistSyncPanel, BuildHistoryPanel, CoveragePanel,
 * AskDrawer, SourcePlayer, CurationPanel, and ModelFallbackModal. */

import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";

import { api } from "../api";
import { ReadingProgress } from "../components/ReadingProgress";
import { useToast } from "../components/ToastProvider";
import { AdditionalSourceForms } from "../components/features/AdditionalSourceForms";
import { AskDrawer } from "../components/features/AskDrawer";
import { BuildHistoryPanel } from "../components/features/BuildHistoryPanel";
import { CoveragePanel } from "../components/features/CoveragePanel";
import { CurationPanel } from "../components/features/CurationPanel";
import { PlaylistSyncPanel } from "../components/features/PlaylistSyncPanel";
import { SourcePlayer } from "../components/features/SourcePlayer";
import type { SourcePlayerReference } from "../components/features/SourcePlayer";
import { BuildCard } from "../components/course/BuildCard";
import { CourseHeader } from "../components/course/CourseHeader";
import { CourseStatusStrip } from "../components/course/CourseStatusStrip";
import { EmptyCourseState } from "../components/course/EmptyCourseState";
import { GenerationCard } from "../components/course/GenerationCard";
import { MaterialCard } from "../components/course/MaterialCard";
import { ModelFallbackModal } from "../components/course/ModelFallbackModal";
import { QuickSetup } from "../components/course/QuickSetup";
import { ReaderRail } from "../components/course/ReaderRail";
import { TopicMobileDisclosure, TopicSidebar } from "../components/course/TopicSidebar";
import { TopicReader } from "../components/course/TopicReader";
import { VisualCard } from "../components/course/VisualCard";
import { useCourseBuild } from "../components/course/useCourseBuild";
import { useCourseData } from "../components/course/useCourseData";
import type { CourseNotify } from "../components/course/useCourseData";
import { useCourseMaterials } from "../components/course/useCourseMaterials";
import { useCourseReader } from "../components/course/useCourseReader";
import { ErrorBanner, Spinner } from "../components/ui";
import { coursePalette } from "../courseTheme";
import type { AskCitation, TopicReference } from "../types";

/**
 * Render the course workspace (Learn reader, Settings panels, and overlays).
 *
 * Args:
 *   None; the course id and URL view/topic params come from the router.
 *
 * Returns:
 *   The course header, active Learn or Settings view, and feature overlays
 *   (Ask drawer, source player, curation slide-over, model fallback modal).
 */
export default function CoursePage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  // One adapter feeds both hook-level notices and feature `onToast` props.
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
    error,
    setError,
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
    loadQuizCounts,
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
    setError,
    reloadCourse: load,
    fallbackPrompt: build.fallbackPrompt,
  });

  // Feature overlay state stays in the page orchestrator so every child
  // shares the same Ask, player, curation, and highlight-refresh lifecycle.
  const [curationOpen, setCurationOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askQuote, setAskQuote] = useState<string | null>(null);
  const [playerReference, setPlayerReference] = useState<SourcePlayerReference | null>(null);
  const [highlightsRefreshKey, setHighlightsRefreshKey] = useState(0);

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
    // Close the drawer so the docked player is visible beside the reader.
    setAskOpen(false);
    setAskQuote(null);
    setPlayerReference({
      source_id: citation.source_id,
      ts: citation.ts,
      page: citation.page,
    });
  }, []);
  const bumpHighlights = useCallback(
    () => setHighlightsRefreshKey((key) => key + 1),
    [],
  );
  const refreshCourseContent = useCallback(() => {
    void refreshAll();
  }, [refreshAll]);
  const refreshAfterQuestions = useCallback(async () => {
    await Promise.all([load(), loadQuizCounts()]);
  }, [load, loadQuizCounts]);
  const openGlobalSettings = useCallback(() => navigate("/settings"), [navigate]);

  if (!detail && !error) {
    return (
      <div className="text-muted flex items-center gap-3 text-sm">
        <Spinner /> Loading course…
      </div>
    );
  }
  if (!detail) {
    return <ErrorBanner message={error} />;
  }

  const palette = coursePalette(detail.course.title);
  const topicNavProps = {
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
    <div className="course-wide space-y-6">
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
      />

      <ErrorBanner message={error} />

      <CourseStatusStrip
        detail={detail}
        view={view}
        buildBusy={build.buildingBusy}
        cancelling={build.cancelling}
        autoBuild={build.autoBuild}
        onToggleAutoBuild={build.onToggleAutoBuild}
        onBuildNow={() => build.onBuildClick("build")}
        onRetryDead={materials.onRetryDead}
        onCancelBuild={() => void build.onCancelBuild()}
        onOpenSettings={() => setView("settings")}
        onOpenVisualSettings={reader.onOpenVisualSettings}
        onEnableVisualAndRetry={materials.onEnableVisualAndRetry}
      />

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
              onOpenSettings={() => setView("settings")}
            />
          ) : detail.topics.length === 0 ? (
            <EmptyCourseState
              building={detail.building}
              sourceCount={detail.sources.length}
              palette={palette}
              onOpenSettings={() => setView("settings")}
            />
          ) : (
            <>
              <ReadingProgress />
              <div
                className={
                  reader.focusMode
                    ? "grid grid-cols-1 items-start gap-7"
                    : "grid grid-cols-1 items-start gap-7 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)_220px]"
                }
              >
                {!reader.focusMode ? (
                  <TopicSidebar
                    {...topicNavProps}
                    completedTopics={detail.completed_topics}
                    totalTopics={detail.topics.length}
                  />
                ) : null}

                <div
                  className={`min-w-0 ${
                    reader.focusMode ? "mx-auto w-full max-w-[46rem]" : "w-full"
                  }`}
                >
                  {!reader.focusMode ? (
                    <TopicMobileDisclosure
                      {...topicNavProps}
                      selectedIndex={selectedIndex}
                      topicsCount={detail.topics.length}
                      completedTopics={detail.completed_topics}
                      filteredCount={reader.filteredTopics.length}
                    />
                  ) : null}

                  {selectedTopic ? (
                    <TopicReader
                      courseId={courseId}
                      topic={selectedTopic}
                      topicIndex={selectedIndex}
                      topicsCount={detail.topics.length}
                      note={selectedNote}
                      notesLoaded={notesLoaded}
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
                      onOpenSettings={() => setView("settings")}
                      onOpenAsk={openAsk}
                      onOpenReference={openReference}
                      highlightsRefreshKey={highlightsRefreshKey}
                      onHighlightsChanged={bumpHighlights}
                      onQuestionsExtended={refreshAfterQuestions}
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
            </>
          )}
        </div>
      )}

      {view === "settings" && (
        <div className="animate-rise mx-auto max-w-4xl space-y-5">
          <div>
            <h2 className="text-ink text-lg font-semibold">Course settings</h2>
            <p className="text-muted mt-1 text-sm">
              Add material, enable optional Visual OCR, build the course, then review generation
              status, coverage, build history, and backups.
            </p>
          </div>

          <MaterialCard
            courseId={courseId}
            sources={detail.sources}
            visibleSources={materials.visibleSources}
            totalSources={materials.totalSources}
            doneCount={materials.doneCount}
            deadCount={materials.deadCount}
            addTab={materials.addTab}
            onAddTabChange={materials.setAddTab}
            url={materials.url}
            onUrlChange={materials.setUrl}
            pdfFile={materials.pdfFile}
            onPdfFileChange={materials.setPdfFile}
            pdfInputRef={materials.pdfInput}
            pdfPageStart={materials.pdfPageStart}
            onPdfPageStartChange={materials.setPdfPageStart}
            pdfPageEnd={materials.pdfPageEnd}
            onPdfPageEndChange={materials.setPdfPageEnd}
            videoFile={materials.videoFile}
            onVideoFileChange={materials.setVideoFile}
            captionsFile={materials.captionsFile}
            onCaptionsFileChange={materials.setCaptionsFile}
            videoInputRef={materials.videoInput}
            captionsInputRef={materials.captionsInput}
            busy={materials.busy}
            onYouTubeSubmit={materials.onYouTube}
            onPdfSubmit={materials.onPdf}
            onVideoSubmit={materials.onVideo}
            sourceQuery={materials.sourceQuery}
            onSourceQueryChange={materials.setSourceQuery}
            stateFilter={materials.stateFilter}
            onStateFilterChange={materials.setStateFilter}
            onRetryDead={materials.onRetryDead}
            onRetry={materials.onRetry}
            onDeleteSource={materials.onDeleteSource}
            onPdfQueued={refreshCourseContent}
            onToast={notify}
          />

          <AdditionalSourceForms
            courseId={courseId}
            onAdded={refreshCourseContent}
            onToast={notify}
          />

          <PlaylistSyncPanel courseId={courseId} onToast={notify} />

          <VisualCard
            enabled={detail.visual_enabled}
            timing={detail.visual_timing}
            height={detail.visual_height}
            onToggle={materials.onToggleVisual}
            onTimingChange={materials.onTimingChange}
            onHeightChange={materials.onHeightChange}
            onAddPictures={materials.onAddPictures}
          />

          <BuildCard
            building={detail.building}
            topicCount={detail.topic_count}
            buildProgress={detail.build_progress}
            buildModel={build.buildModel}
            buildModels={build.buildModels}
            modelOptions={build.modelOptions}
            buildModelValid={build.buildModelValid}
            buildThinking={build.buildThinking}
            buildingBusy={build.buildingBusy}
            cancelling={build.cancelling}
            savingDefault={build.savingDefault}
            saveDefaultNotice={build.saveDefaultNotice}
            saveDefaultError={build.saveDefaultError}
            buildError={build.buildError}
            onBuildModelChange={build.onBuildModelChange}
            onThinkingChange={build.onThinkingChange}
            onSaveAsDefault={build.onSaveAsDefault}
            onBuildClick={build.onBuildClick}
            onUseDefault={build.onUseDefault}
            onCancelBuild={build.onCancelBuild}
          />

          <GenerationCard
            detail={detail}
            exportUrl={api.exportJsonUrl(courseId)}
            buildingBusy={build.buildingBusy}
            cancelling={build.cancelling}
            onCancelBuild={build.onCancelBuild}
            onBuildClick={build.onBuildClick}
          />

          <BuildHistoryPanel courseId={courseId} refreshKey={buildHistoryKey} />

          <CoveragePanel
            courseId={courseId}
            onToast={notify}
            onOpenSettings={openGlobalSettings}
            onChanged={refreshCourseContent}
          />
        </div>
      )}

      <ModelFallbackModal
        prompt={build.fallbackPrompt}
        buildingBusy={build.buildingBusy}
        onCancel={build.onDismissFallback}
        onTryDefault={build.onTryDefaultModel}
      />

      <CurationPanel
        courseId={courseId}
        initialTopicId={selectedTopic?.id ?? null}
        open={curationOpen}
        onClose={closeCuration}
        onChanged={refreshCourseContent}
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

      {/* Portal the fixed player out of the animated route wrapper so its
          viewport positioning is not relative to a transformed ancestor. */}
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
