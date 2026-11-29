/**
 * The transcript's vertical rhythm, in blank rows. Three steps and no more: nothing
 * between the parts of one thing (a summary and the calls under it), one between the
 * parts of a run, two before a run without a user prompt. A styled prompt directly
 * following an assistant reply hides pi’s native spacer.
 */
export const GAP_PART = 1;
export const GAP_RUN = 2;
/** Rows a closed reply frame keeps clear inside its top and bottom edges. */
export const FRAME_PADDING_Y = 1;
