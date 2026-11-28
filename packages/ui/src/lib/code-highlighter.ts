/**
 * The highlighter engine every `@pierre/diffs` surface uses: `@pierre/highlights`,
 * the engine `@pierre/words` highlights markdown code with
 * (`use-markdown-highlighter`). One engine means one copy of its WASM, grammars
 * and themes per window (diffs' main-thread highlighting and markdown share
 * them; each diffs worker loads its own), and the same token colours in diffs,
 * the file editor and code blocks. Diffs allows one engine per JavaScript realm,
 * so every surface in the window must pass this same value.
 */
export const DIFFS_HIGHLIGHTER = "highlights" as const;
