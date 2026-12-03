	// enough to show both a log helper and the code that called it
const MaxCallers = 2;
	// a stack line looks like "at fn (url:1:2)" or "at url:1:2".  native and eval
	// frames don't end in a URL, so they're skipped.
const FramePattern = /^\s*at (?:.*?\()?([a-z-]+:\/\/\S+:\d+:\d+)\)?$/;
const OriginPattern = /^[a-z-]+:\/\/[^/]*\//;
	// dev servers add things like ?t=123 to a module's URL
const QueryPattern = /\?.*(?=:\d+:\d+$)/;

/**
 * Shorten a script position like `chrome-extension://id/src/popup.js:42:7` to
 * `src/popup.js:42:7`.
 *
 * @param {string} position
 * @returns {string}
 */
export function shortenPosition(
	position)
{
	return position.replace(OriginPattern, "").replace(QueryPattern, "");
}

/**
 * Find where a function was called from.
 *
 * @param {Function} callee  Only the callers above this function are returned.
 * @returns {string[]} Positions like `src/popup.js:42:7`, nearest caller first.
 */
export function getCallers(
	callee)
{
	const trace = {};

		// @ts-ignore  the types for this are only in newer versions of TypeScript
	Error.captureStackTrace(trace, callee);

		// the extension may have replaced Error.prepareStackTrace(), which can
		// make the stack something other than a string
	if (typeof trace.stack !== "string") {
		return [];
	}

	return trace.stack.split("\n")
		.map((line) => line.match(FramePattern)?.[1])
		.filter(Boolean)
		.slice(0, MaxCallers)
		.map(shortenPosition);
}
