import { parseMarkdownFull } from "@markdown-video/core";

const MAX_TITLE_CHARACTERS = 80;
/** The title is near the top, so a huge document need not be parsed whole. */
const MAX_PARSED_CHARACTERS = 20_000;

/** The first line of text a script shows, to recognise it in a list. */
export function projectTitle(markdown: string): string {
  const { scenes } = parseMarkdownFull(markdown.slice(0, MAX_PARSED_CHARACTERS));
  for (const scene of scenes) {
    const line = scene.text?.content.split("\n").find((text) => text.trim() !== "");
    if (line) return [...line.trim()].slice(0, MAX_TITLE_CHARACTERS).join("");
  }
  return "Untitled project";
}
