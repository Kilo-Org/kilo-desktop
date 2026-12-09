import { createPagesMainEntry } from "./entry.js";

export { createPagesMainEntry, type PagesMainOptions } from "./entry.js";

/** kilo.pages' main entry: the local Pages server (celld), identity bridge, output frame, and MCP entry. */
export const pagesMainEntry = createPagesMainEntry();
