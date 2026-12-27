import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Sign in", robots: { index: false } };

/** Sign-in happens in its own tab, so the script open in the editor is not disturbed. */
export default async function SignedInPage({
  searchParams,
}: {
  searchParams: Promise<{ failed?: string | string[] }>;
}) {
  const failed = (await searchParams).failed !== undefined;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-panel px-4 text-center text-foreground">
      <h1 className="font-serif text-2xl font-semibold">{failed ? "Sign-in did not work" : "You are signed in"}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        {failed
          ? "GitHub did not confirm the sign-in, or it took too long. Your script is still open in the other tab."
          : "Close this tab and go back to the editor. Your script is still open there."}
      </p>
      {failed ? (
        // A plain link: this is a redirect to GitHub, not a page to prefetch.
        // eslint-disable-next-line @next/next/no-html-link-for-pages
        <a href="/api/auth/github" className="text-sm underline">Try again</a>
      ) : (
        <Link href="/editor" className="text-sm underline">Open the editor here</Link>
      )}
    </main>
  );
}
