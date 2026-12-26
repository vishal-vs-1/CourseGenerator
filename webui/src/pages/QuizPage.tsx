/* Legacy standalone quiz route wrapper: the unified practice experience now
 * lives in CoursePracticeTab inside the course Practice tab. */

import { useParams } from "react-router-dom";

import { CoursePracticeTab } from "../components/course/CoursePracticeTab";

export default function QuizPage() {
  const { courseId = "" } = useParams();
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <h1 className="text-ink text-2xl font-semibold tracking-tight">Practice</h1>
      <CoursePracticeTab courseId={courseId} />
    </div>
  );
}
