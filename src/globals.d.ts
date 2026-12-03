// tsconfig.json loads no Node types and lib ES2022 has no DOM, so the
// compiler rejects Node APIs in src/. These are the web globals lineup uses,
// which Node and every Baseline browser provide, declared with only the
// members src/ uses rather than adding DOM to lib. tests/ and examples/ get
// the full types from @types/node and exclude this file, so the declarations
// don't clash.

interface AbortSignal {
  readonly aborted: boolean
  readonly reason: unknown
}

interface AbortController {
  readonly signal: AbortSignal
  abort(reason?: unknown): void
}
declare var AbortController: {
  prototype: AbortController
  new (): AbortController
}

declare function queueMicrotask(callback: () => void): void
