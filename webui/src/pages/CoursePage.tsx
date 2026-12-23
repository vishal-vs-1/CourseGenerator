/* Course workspace page: orchestrates the Learn, Materials, Generate, Practice,
 * and More tab views by composing focused components under components/course/
 * and the Phase 4 feature panels under components/features/. URL sync, data
 * fetching, SSE updates, toasts, build/material actions, and reader state all
 * live in hooks (useCourseData, useCourseBuild, useCourseMaterials,
 * useCourseReader); this component wires hook state/callbacks into
 * CourseHeader, CourseStatusStrip, TopicSidebar, TopicReader, ReaderRail,
 * MaterialCard, AdditionalSourceForms, PlaylistSyncPanel, VisualCard,
 * BuildCard, GenerationCard, BuildHistoryPanel, CoveragePanel,
 * CoursePracticeTab, CourseMetadataCard, CourseBackupCard, AskDrawer,
 * SourcePlayer, CurationPanel, and ModelFallbackModal. */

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
import { CourseBackupCard } from "../components/course/CourseBackupCard";
import { CourseHeader } from "../components/course/CourseHeader";
import { CourseMetadataCard } from "../components/course/CourseMetadataCard";
import { CoursePracticeTab } from "../components/course/CoursePracticeTab";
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
 * Render the course workspace (five tab views and shared overlays).
 *
 * Args:
 *   None; the course id and URL view/topic params come from the router.
 *
 * Returns:
 *   The course header, status strip, active tab view, and feature overlays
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
    notesLoading,
    notesError,
    retryNotes,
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
  const openGenerateTab = useCallback(() => setView("generate"), [setView]);
  const openMaterialsTab = useCallback(() => setView("materials"), [setView]);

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
        onOpenSettings={openGenerateTab}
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
              onOpenSettings={openMaterialsTab}
            />
          ) : detail.topics.length === 0 ? (
            <EmptyCourseState
              building={detail.building}
              sourceCount={detail.sources.length}
              palette={palette}
              onOpenSettings={detail.sources.length > 0 ? openGenerateTab : openMaterialsTab}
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
                      onOpenSettings={openGenerateTab}
                      onOpenAsk={openAsk}
                      onOpenReference={openReference}
                      highlightsRefreshKey={highlightsRefreshKey}
                      onHighlightsChanged={bumpHighlights}
                      onQuestionsExtended={refreshAfterQuestions}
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
            </>
          )}
        </div>
      )}

      {view === "materials" && (
        <div className="animate-rise mx-auto max-w-4xl space-y-5">
          <div>
            <h2 className="text-ink text-lg font-semibold">Course materials</h2>
            <p className="text-muted mt-1 text-sm">
              Add and manage videos, PDFs, audio, text, and articles. Source processing
              (download, transcript/OCR, extraction) runs automatically before AI generation.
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

          <section className="space-y-2" aria-labelledby="more-material-title">
            <div>
              <h3 id="more-material-title" className="text-ink text-base font-semibold">
                More ways to add material
              </h3>
              <p className="text-muted mt-0.5 text-xs leading-relaxed">
                Upload audio or Markdown/text files, or save a public web article as a source.
              </p>
            </div>
            <AdditionalSourceForms
              courseId={courseId}
              onAdded={refreshCourseContent}
              onToast={notify}
            />
          </section>

          <section className="space-y-2" aria-labelledby="playlist-sync-title">
            <div>
              <h3 id="playlist-sync-title" className="text-ink text-base font-semibold">
                Playlist sync
              </h3>
              <p className="text-muted mt-0.5 text-xs leading-relaxed">
                Re-check saved YouTube playlists for newly added videos and choose what to add.
              </p>
            </div>
            <PlaylistSyncPanel courseId={courseId} onToast={notify} />
          </section>
        </div>
      )}

      {view === "generate" && (
        <div className="animate-rise mx-auto max-w-4xl space-y-5">
          <div>
            <h2 className="text-ink text-lg font-semibold">Generate &amp; build</h2>
            <p className="text-muted mt-1 text-sm">
              Configure optional Visual OCR, choose the AI model, build or regenerate notes and
              quiz, and review generation status and backup options.
            </p>
          </div>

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
            manualNotes={detail.generation.manual_notes}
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
            onRetryDead={materials.onRetryDead}
            onRetrySource={materials.onRetry}
          />
        </div>
      )}

      {view === "practice" && (
        <div className="animate-rise mx-auto max-w-4xl space-y-5">
          <div>
            <h2 className="text-ink text-lg font-semibold">Practice</h2>
            <p className="text-muted mt-1 text-sm">
              Jump into a quiz, review flashcards, and track recent attempts and missed
              questions for this course.
            </p>
          </div>
          <CoursePracticeTab courseId={courseId} />
        </div>
      )}

      {view === "more" && (
        <div className="animate-rise mx-auto max-w-4xl space-y-5">
          <div>
            <h2 className="text-ink text-lg font-semibold">More</h2>
            <p className="text-muted mt-1 text-sm">
              Course details, exports and backups, cross-source coverage, and build history.
            </p>
          </div>

          <CourseMetadataCard detail={detail} />

          <CourseBackupCard courseId={courseId} courseTitle={detail.course.title} />

          <CoveragePanel
            courseId={courseId}
            onToast={notify}
            onOpenSettings={openGlobalSettings}
            onChanged={refreshCourseContent}
          />

          <BuildHistoryPanel courseId={courseId} refreshKey={buildHistoryKey} />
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
