// The entry point that Node and Node-based test runners resolve to through the
// "node" condition in package.json's exports.  There's no extension to forward
// logs to in Node, so stdout() leaves the console alone.  This keeps code that
// calls stdout() at load time importable from tests without an alias or a mock.

export { toJSONSafe } from "../extension/value-tags.js";

/**
 * Do nothing and return the global `console` object, since there's no
 * `stdout-mcp` extension to send console output to in Node.
 *
 * @param {import("./stdout.js").StdoutOptions} [options]
 *
 * @returns {typeof console}
 */
export default function stdout(
	options)
{
	return console;
}
