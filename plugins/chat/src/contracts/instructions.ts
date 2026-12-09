/**
 * The line that starts each instruction-file block in a system prompt
 * (`Instructions from: <path>`). This copies Kilo's own format: Kilo writes
 * its loaded files this way, kilo.chat writes the additional folders' files
 * the same way, and kilo.local-inference keeps blocks by it when it sends a
 * compact prompt.
 */
export const INSTRUCTIONS_HEADING = "Instructions from: ";

/**
 * The lines kilo.chat puts around the system text it sends with each turn.
 * Kilo writes no end marker after an instruction block and joins this text
 * into the same system message as its own, so a reader that keeps blocks
 * (kilo.local-inference) ends a block at either line: nothing of Kilo
 * Desktop's own text rides along with Kilo's last block, nor Kilo's text with
 * Desktop's last one, whichever order Kilo joins them in.
 */
export const DESKTOP_CONTEXT_START = "# Kilo Desktop context";
export const DESKTOP_CONTEXT_END = "# End of Kilo Desktop context";
