import { describe, expect, it } from "vitest";

import { generateCaptions } from "../captions.js";
import { applyNarrationDurations } from "../narration.js";
import { parseMarkdownFull } from "../parser/index.js";
import { validateMarkdownSyntax } from "../validation.js";

const SCRIPT = `!scene
!duration 2
!voice "One two. Three four five!" voice:nova
!text
On screen

---

!scene
!duration 3
!text
Quiet
`;

describe("!voice", () => {
  it("parses text and voice, and is valid", () => {
    const { scenes } = parseMarkdownFull(SCRIPT);
    expect(scenes[0]!.voice).toEqual({ text: "One two. Three four five!", voice: "nova" });
    expect(scenes[0]!.text?.content).toBe("On screen");
    expect(scenes[1]!.voice).toBeUndefined();
    expect(validateMarkdownSyntax(SCRIPT).errors).toEqual([]);
  });

  it.each(["!voice", "!voice Hello there", '!voice " "'])("reports missing or unquoted text: %s", (line) => {
    const { errors } = validateMarkdownSyntax(`!scene\n${line}\n!text\nHi`);
    expect(errors).toMatchObject([{ line: 2, message: "!voice needs the narration in double quotes" }]);
  })

  it("checks a long unclosed quote quickly", () => {
    const started = performance.now()
    const { errors } = validateMarkdownSyntax(`!scene\n!voice "${"a".repeat(200_000)}\n!text\nHi`)
    expect(errors).toHaveLength(1)
    expect(performance.now() - started).toBeLessThan(2_000)
  });

  it("warns about narration outside a scene", () => {
    const { warnings } = validateMarkdownSyntax('!voice "Hi"\n!scene\n!text\nHi');
    expect(warnings).toMatchObject([{ line: 1 }]);
  });

  it("lengthens only scenes whose narration does not fit", () => {
    const { scenes } = parseMarkdownFull(SCRIPT);
    expect(applyNarrationDurations(scenes, { 0: 1.5 })[0]!.duration).toBe(2);
    expect(applyNarrationDurations(scenes, { 0: 4.00001 })[0]!.duration).toBe(4.301);
    expect(applyNarrationDurations(scenes, { 1: 9 })[1]!.duration).toBe(3);
    expect(scenes[0]!.duration).toBe(2);
  });

  it("captions what is said, sentence by sentence, while it is said", () => {
    const document = parseMarkdownFull(SCRIPT);
    const scenes = applyNarrationDurations(document.scenes, { 0: 4 });
    const cues = generateCaptions({ ...document, scenes });
    expect(cues.map((cue) => cue.text)).toEqual(["One two.", "Three four five!", "Quiet"]);
    expect(cues[0]!.startTime).toBe(0);
    expect(cues[1]!.startTime).toBe(cues[0]!.endTime);
    expect(cues[1]!.endTime).toBeCloseTo(4);
    expect(cues[2]!.startTime).toBeCloseTo(4.3);
  });

  it("does not split captions inside numbers", () => {
    const document = parseMarkdownFull('!scene\n!voice "Version 0.2 is out. Try it"\n!text\nHi');
    expect(generateCaptions(document).map((cue) => cue.text)).toEqual(["Version 0.2 is out.", "Try it"]);
  });
});
