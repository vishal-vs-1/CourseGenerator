import { Link } from "react-router-dom";

import { EmptyState } from "../components/ui";

export default function NotFoundPage() {
  return (
    <EmptyState
      title="Page not found"
      hint="The link you followed doesn't match anything in the app. Head back to your courses."
      action={
        <Link to="/" className="btn-primary">
          Back to courses
        </Link>
      }
    />
  );
}
