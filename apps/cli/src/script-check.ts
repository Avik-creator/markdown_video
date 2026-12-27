import { validateMarkdownSyntax } from "@markdown-video/core"

export interface ScriptProblem {
  /** One-based line, or null for a problem with the whole script. */
  line: number | null
  severity: "error" | "warning"
  message: string
  suggestion: string | null
}

export interface ScriptCheck {
  errors: ScriptProblem[]
  warnings: ScriptProblem[]
}

/** Check a script with the validation the editor and MCP server use. */
export function checkScript(markdown: string): ScriptCheck {
  const result = validateMarkdownSyntax(markdown)
  const problems = [...result.errors, ...result.warnings]
    .map(
      (problem): ScriptProblem => ({
        line: problem.line ?? null,
        severity: problem.severity === "error" ? "error" : "warning",
        message: problem.message,
        suggestion: problem.suggestion ?? null,
      }),
    )
    .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || 0)

  return {
    errors: problems.filter((problem) => problem.severity === "error"),
    warnings: problems.filter((problem) => problem.severity === "warning"),
  }
}

/** Compiler-style lines, so terminals and editors can link to the source. */
export function formatScriptProblems(check: ScriptCheck, sourceName: string) {
  return [...check.errors, ...check.warnings]
    .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || 0)
    .map((problem) => {
      const location = problem.line === null ? sourceName : `${sourceName}:${problem.line}`
      // "Did you mean" messages already contain their own suggestion.
      const suggestion =
        problem.suggestion && !problem.message.includes("Did you mean")
          ? ` (${problem.suggestion})`
          : ""
      return `${location}: ${problem.severity}: ${problem.message}${suggestion}\n`
    })
    .join("")
}
