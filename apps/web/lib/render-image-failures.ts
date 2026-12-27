import { z } from "zod";

const MAX_LISTED = 10;
const MAX_SOURCE_LENGTH = 200;

const imageFailureSchema = z.object({
  // A failed data: URL can be hundreds of kilobytes.
  src: z
    .string()
    .transform((src) =>
      src.length > MAX_SOURCE_LENGTH ? `${src.slice(0, MAX_SOURCE_LENGTH)}…` : src
    ),
  reason: z.enum(["failed", "timeout"]),
  detail: z.string().optional(),
});

export type RenderImageFailure = z.infer<typeof imageFailureSchema>;

/** Optional because a separately deployed render worker may be older. */
export const imageFailuresSchema = z.array(imageFailureSchema).default([]);

/** Read the failures a render worker attached to its MP4 response. */
export function parseImageFailuresHeader(value: string | null): RenderImageFailure[] {
  if (!value) return [];
  try {
    return imageFailuresSchema.parse(JSON.parse(decodeURIComponent(value)));
  } catch {
    // A warning that cannot be read must not discard a finished render.
    return [];
  }
}

/** Tells an agent which images are missing and what it can do about it. */
export function describeImageFailures(failures: RenderImageFailure[]): string {
  if (failures.length === 0) return "";
  const listed = failures
    .slice(0, MAX_LISTED)
    .map(({ src, reason }) => `- ${src}${reason === "timeout" ? " (timed out)" : ""}`);
  const hidden = failures.length - listed.length;
  if (hidden > 0) listed.push(`- and ${hidden} more`);
  return `\n\nWarning: these images could not be loaded and are missing from the frames:\n${listed.join("\n")}\nThis renderer blocks remote and local images. Embed them as data: URLs instead.`;
}
