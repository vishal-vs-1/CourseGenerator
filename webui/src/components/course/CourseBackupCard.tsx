/* Course More-tab "Export & backup" card: one place for the full JSON
 * backup plus study-ready Markdown, HTML, DOCX, Anki TSV, and Obsidian
 * exports. Purely presentational; URLs come from `api.exportUrl` /
 * `api.exportJsonUrl` and downloads are served by the backend. */

import {
  Archive,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType,
  Printer,
  SquarePen,
} from "lucide-react";

import { api } from "../../api";

export interface CourseBackupCardProps {
  /** Course whose backups/exports should be linked. */
  courseId: string;
  /** Course title shown in descriptions and link titles. */
  courseTitle: string;
}

interface ExportLink {
  key: string;
  label: string;
  description: string;
  href: string;
  icon: typeof Download;
  /** Printable HTML opens in a new tab so the browser can print/save as PDF. */
  newTab?: boolean;
}

/**
 * Render the export and backup link grid for one course.
 *
 * Args:
 *   courseId: Active course id used to build export URLs.
 *   courseTitle: Course title shown in link tooltips/descriptions.
 *
 * Returns:
 *   The export/backup `<section>` panel.
 */
export function CourseBackupCard({ courseId, courseTitle }: CourseBackupCardProps) {
  const links: ExportLink[] = [
    {
      key: "json",
      label: "JSON backup",
      description: "Full backup: notes, quiz, highlights, cards, and progress",
      href: api.exportJsonUrl(courseId),
      icon: FileJson,
    },
    {
      key: "notes",
      label: "Markdown notes",
      description: "Clean study notes ready to read anywhere",
      href: api.exportUrl(courseId, "notes"),
      icon: FileText,
    },
    {
      key: "quiz",
      label: "Markdown quiz",
      description: "Question bank with answers included",
      href: api.exportUrl(courseId, "quiz"),
      icon: SquarePen,
    },
    {
      key: "html",
      label: "Printable HTML / PDF",
      description: "Opens a print-ready study guide in a new tab",
      href: api.exportUrl(courseId, "html"),
      icon: Printer,
      newTab: true,
    },
    {
      key: "docx",
      label: "Word document (.docx)",
      description: "Formatted study guide for Microsoft Word",
      href: api.exportUrl(courseId, "docx"),
      icon: FileType,
    },
    {
      key: "anki",
      label: "Anki TSV",
      description: "Tab-separated flashcards for Anki import",
      href: api.exportUrl(courseId, "anki", "tsv"),
      icon: FileSpreadsheet,
    },
    {
      key: "obsidian",
      label: "Obsidian vault (.zip)",
      description: "Interlinked Markdown notes with frontmatter",
      href: api.exportUrl(courseId, "obsidian"),
      icon: Archive,
    },
  ];

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="course-backup-title">
      <p className="eyebrow">Export &amp; backup</p>
      <h3 id="course-backup-title" className="text-ink mt-1 text-base font-semibold">
        Download {courseTitle}
      </h3>
      <p className="text-muted mt-1 text-xs leading-relaxed">
        JSON backups hold everything except Ask chats and uploaded files, and can be re-imported from the Courses dashboard. Other
        formats are ready to read, print, or import into study tools.
      </p>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2">
        {links.map((item) => {
          const Icon = item.icon;
          const content = (
            <>
              <Icon
                className="text-muted mt-0.5 h-4 w-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="text-ink block text-xs font-medium">{item.label}</span>
                <span className="text-muted mt-0.5 block text-[11px] leading-snug">
                  {item.description}
                </span>
              </span>
            </>
          );
          return (
            <li key={item.key}>
              {item.newTab ? (
                <a
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  className="border-line hover:border-accentline hover:bg-hover flex items-start gap-2.5 rounded-lg border px-3 py-2.5 transition"
                  title={`Open printable HTML for ${courseTitle}`}
                >
                  {content}
                </a>
              ) : (
                <a
                  href={item.href}
                  download
                  className="border-line hover:border-accentline hover:bg-hover flex items-start gap-2.5 rounded-lg border px-3 py-2.5 transition"
                  title={`Download ${item.label} for ${courseTitle}`}
                >
                  {content}
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
