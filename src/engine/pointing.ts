// Pointing: what pick mode picks, and how a chip is put to the Jobs. The chip's words are the
// Jobs' only view of what the owner pointed at, so each names the thing and gives its content.

import type { Picked } from "./adapters";
import type { SpecSection } from "./view-model";

/**
 * The Spec's body in sections, split at its Markdown headings: each heading's text up to the next.
 * What comes before the first heading is under `title`, the Spec's own. Empty sections are left out.
 */
export function specSections(title: string, body: string): SpecSection[] {
  const sections: SpecSection[] = [];
  let heading = title;
  let lines: string[] = [];
  const close = () => {
    const text = lines.join("\n").trim();
    if (text !== "") sections.push({ heading, text });
  };
  for (const line of body.split("\n")) {
    const match = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) {
      close();
      heading = match[1]!;
      lines = [];
    } else lines.push(line);
  }
  close();
  return sections;
}

/** The words a turn's chip adds for the Jobs: what the owner is pointing at, in full. */
export function pointedAt(picked: Picked): string {
  switch (picked.kind) {
    case "spec-section":
      return `The owner is pointing at the Spec's section "${picked.heading}":\n${picked.text}`;
    case "ticket":
      return `The owner is pointing at Ticket #${picked.number}: ${picked.title}.`;
    case "prototype": {
      const { x, y, width, height } = picked.bounds;
      return (
        `The owner is pointing at an element in the prototype for ${picked.purpose}: ` +
        `${picked.loc ?? "(no source location)"}, selector \`${picked.selector}\`, ` +
        `at x ${x}, y ${y}, ${width}×${height} px:\n${picked.html}`
      );
    }
  }
}
