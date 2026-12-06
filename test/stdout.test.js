import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import stdout from "../lib/stdout.js";
import nodeStdout from "stdout-mcp";

const MethodsKey = Symbol.for("stdout-mcp.methods");
const IgnoredKey = Symbol.for("stdout-mcp.ignoredCallers");

afterEach(() => {
	delete globalThis.chrome;
	delete globalThis.location;
	delete globalThis[MethodsKey];
	delete globalThis[IgnoredKey];
});

test("stdout() returns the console in plain Node, with no location", () => {
	assert.equal(stdout(), console);
});

test("stdout({ enabled: false }) returns the console without reading location", () => {
	globalThis.location = /** @type {any} */ ({});
	globalThis.chrome = /** @type {any} */ ({ runtime: { id: "abc" } });

	assert.equal(stdout({ enabled: false }), console);
});

test("stdout() handles a location with no protocol", () => {
	const sent = [];

	globalThis.location = /** @type {any} */ ({});
	globalThis.chrome = /** @type {any} */ ({
		runtime: {
			id: "abc",
			getManifest: () => ({ name: "test" }),
			sendMessage: (id, message) => {
				sent.push(message);
				return Promise.resolve();
			},
		},
	});

	const methods = stdout({ wrapConsole: false });

	assert.notEqual(methods, console);
	assert.equal(typeof methods.log, "function");
	assert.equal(globalThis.console, console);
});

test("the package's node entry point returns the console", () => {
	assert.equal(nodeStdout(), console);
	assert.equal(nodeStdout({ enabled: true }), console);
});
