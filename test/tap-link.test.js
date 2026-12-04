import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { runCommand } from "../extension/commands.js";
import { CommandNames, ManifestStatus } from "../extension/daemon-link.js";
import { StdoutId } from "../extension/tap-link.js";
import { createTapReceiver } from "../extension/tap-receiver.js";
import { toJSONSafe } from "../extension/value-tags.js";

const ReloadDelay = 100;
const NotListening = "Could not establish connection. Receiving end does not exist.";
const MethodsKey = Symbol.for("stdout-mcp.methods");
const IgnoredKey = Symbol.for("stdout-mcp.ignoredCallers");
const QuietConsole =Object.fromEntries(Object.keys(console).map((key) => [key, () => {}]));

let loads = 0;
let worlds = 0;

	// a stand-in for Chrome with the stdout-mcp extension and one extension being
	// debugged, whose tap and the stdout-mcp extension's receiver talk for real.  each
	// gets its own ID, since the stdout-mcp extension only stores a registration once.
function createWorld(
	t)
{
	const tapId = `tap${++worlds}`;
	const world = {
		tapId,
		entries: [],
		echoed: [],
		events: [],
		stored: {},
		reloads: 0,
		tapListener: null,
		onReload: () => {},
	};
	const receive = createTapReceiver({
		storeEntry: async (entry) => world.entries.push(entry),
		console: Object.fromEntries(Object.keys(console).map((method) => [method, (...args) => world.echoed.push([method, ...args])])),
	});
		// extension messages arrive as JSON.  like Chrome, give up on an answer if
		// the listener doesn't send one right away or return true to send it later.
	const deliver = (handler, message, sender) => new Promise((resolve) => {
		if (handler(JSON.parse(JSON.stringify(message)), sender, resolve) !== true) {
			resolve(undefined);
		}
	});

	t.mock.timers.enable({ apis: ["setTimeout"] });
	globalThis.chrome = {
		runtime: {
			id: tapId,
			getManifest: () => ({ name: "Test" }),
			reload: () => {
				world.reloads++;
				world.onReload();
			},
			onMessageExternal: {
				addListener: (listener) => {
					world.events.push("listen");
					world.tapListener = listener;
				},
			},
			sendMessage: async (id, message) => {
				if (id === StdoutId) {
					world.events.push(message?.type);

					return deliver(receive, message, { id: tapId });
				}

				if (id === tapId && world.tapListener) {
					return deliver(world.tapListener, message, { id: StdoutId });
				}

				throw new Error(NotListening);
			},
		},
		storage: {
			local: {
				get: async () => ({ ...world.stored }),
				set: async (items) => Object.assign(world.stored, items),
			},
		},
		management: {
			getAll: async () => [{ id: tapId, name: "Test", installType: "development", enabled: true }],
			get: async () => ({ id: tapId, enabled: true, version: "1.0" }),
			setEnabled: async () => {},
		},
	};
	t.after(() => {
		delete globalThis.chrome;
		delete globalThis.ServiceWorkerGlobalScope;
	});

	return world;
}

	// stdout() only sets itself up once per global object, so load a fresh copy of
	// the tap and clear what it left on the global each time a page or worker of the
	// debugged extension starts
async function startTap(
	world,
	{ worker, ...options })
{
	const realConsole = globalThis.console;

	world.tapListener = null;
	delete globalThis[MethodsKey];
	delete globalThis[IgnoredKey];

	if (worker) {
		globalThis.ServiceWorkerGlobalScope = class {};
	} else {
		delete globalThis.ServiceWorkerGlobalScope;
	}

		// the tap also logs locally, which would clutter the test output
	globalThis.console = QuietConsole;

	try {
		const { default: stdout } = await import(`../lib/stdout.js?load=${++loads}`);

		return stdout({ filename: worker ? "sw.js" : "popup.html", wrapConsole: false, ...options });
	} finally {
		globalThis.console = realConsole;
	}
}

	// let everything waiting on promises catch up, then move the fake clock
async function advance(
	t,
	ms)
{
	for (let i = 0; i < 20; i++) {
		await nextTurn();
	}

	t.mock.timers.tick(ms);
}

	// keep the fake clock moving until a command finishes, so one that waits on
	// something that never happens fails instead of hanging
async function settle(
	t,
	promise)
{
	let done = false;

	promise.finally(() => done = true);

	for (let i = 0; i < 100 && !done; i++) {
		await advance(t, 1000);
	}

	assert.ok(done, "the command never finished");

	return promise;
}

const reload = (world) => runCommand({
	name: CommandNames.Reload,
	args: { extension: world.tapId, reloadManifest: true },
});

test("a tap's console call is stored and echoed by the stdout-mcp extension", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: true });
	const map = new Map([[1, new Set(["a"])]]);

	tap.log("%s items", 2, map, undefined);
	await advance(t, 0);

	const [entry] = world.entries;

	assert.equal(world.entries.length, 1);
	assert.equal(entry.extensionId, world.tapId);
	assert.equal(entry.extensionName, "Test");
	assert.equal(entry.filename, "sw.js");
	assert.equal(entry.method, "log");
	assert.equal(typeof entry.loadId, "string");
	assert.equal(typeof entry.time, "number");
	assert.deepEqual(entry.args, JSON.parse(JSON.stringify(["%s items", 2, map, undefined].map((arg) => toJSONSafe(arg)))));

	const [method, format, ...rest] = world.echoed[0];

	assert.equal(method, "log");
	assert.match(format, /%c %s items$/);
	assert.deepEqual(rest.slice(-4, -1), [2, map, undefined]);
	assert.equal(world.stored[`registered:${world.tapId}`], true);
});

test("a console call is sent with the lines that made it", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: false });
	const helper = (...args) => tap.log(...args);

	helper("from a helper");
		// native frames like forEach() are skipped
	["from a callback"].forEach(tap.log);
	tap.time("timer");
	await advance(t, 0);

	const [{ callers }, callback] = world.entries;
	const lines = callers.map((caller) => Number(caller.match(/tap-link\.test\.js:(\d+):\d+$/)[1]));

	assert.equal(lines.length, 2);
	assert.equal(lines[1] - lines[0], 2);
	assert.match(callback.callers[0], /tap-link\.test\.js:/);
	assert.ok(world.echoed[0].at(-1) === `⫷tap-link.test.js:${lines[0]}⫸`);
		// a timer's label can't depend on the line, or timeEnd() wouldn't match it
	assert.deepEqual(world.echoed[2], ["time", "popup.html timer"]);
});

test("the caller in an echo isn't used up by a spare substitution", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: false });

	tap.log("%s and %s", "one");
	await advance(t, 0);

	const [, format, ...rest] = world.echoed[0];

	assert.match(format, /%s and %s ⫷tap-link\.test\.js:\d+⫸$/);
	assert.equal(rest.at(-1), "one");
});

test("ignored callers are skipped, up to the outermost one", async (t) => {
	const world = createWorld(t);
	const inner = (...args) => tap.log(...args);
	const outer = (...args) => inner(...args);
	const limit = Error.stackTraceLimit;
	const lineOf = ({ callers }) => Number(callers[0].match(/:(\d+):\d+$/)[1]);
	const tap = await startTap(world, { worker: false, ignoreCallers: [outer, inner, null] });
		// many frames, so the default stack limit couldn't tell the two apart
	const deep = (depth) => depth ? deep(depth - 1) : outer("deep");

	tap.log("direct"); inner("inner"); outer("outer");
	deep(30);
	await advance(t, 0);

	const lines = world.entries.map(lineOf);

	assert.equal(lines[1], lines[0]);
	assert.equal(lines[2], lines[0]);
	assert.equal(lines[3], lines[0] - 2);
	assert.equal(Error.stackTraceLimit, limit);
});

test("later calls from separate copies of the tap add to the ignored callers", async (t) => {
	const world = createWorld(t);
	const first = (...args) => tap.log(...args);
	const second = (...args) => tap.log(...args);
	const tap = await startTap(world, { worker: false, ignoreCallers: [first] });
	const { default: stdout } = await import(`../lib/stdout.js?load=${++loads}`);

	stdout({ filename: "second.js", wrapConsole: false, ignoreCallers: [second] });
	tap.log("direct"); first("first"); second("second");
	await advance(t, 0);

	const lines = world.entries.map(({ callers }) => callers[0].match(/:(\d+):\d+$/)[1]);

	assert.equal(lines.length, 3);
	assert.equal(new Set(lines).size, 1);
});

test("a console call is still sent if the stack can't be read", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: false });
	const original = Error.prepareStackTrace;

	t.after(() => Error.prepareStackTrace = original);
	Error.prepareStackTrace = (error, frames) => frames;
	tap.log("not a string");
	Error.prepareStackTrace = () => { throw new Error("broken"); };
	tap.log("throws");
	Error.prepareStackTrace = original;
	await advance(t, 0);

	assert.deepEqual(world.entries.map(({ args, callers }) => [args[0], callers]), [["not a string", []], ["throws", []]]);
});

test("uncaught errors and rejections are sent", async (t) => {
	const world = createWorld(t);
	const listeners = {};

	globalThis.addEventListener = (type, listener) => listeners[type] = listener;
	t.after(() => delete globalThis.addEventListener);
	await startTap(world, { worker: false });

	const at = { filename: "chrome-extension://abc/src/popup.js?t=1", lineno: 4, colno: 2 };

	listeners.error({ ...at, message: "Uncaught Error: bad", error: new Error("bad") });
	listeners.error({ ...at, message: "Uncaught null", error: null });
	listeners.unhandledrejection({ reason: "nope" });
	await advance(t, 0);

	const [error, thrownNull, rejection] = world.entries;

	assert.equal(error.method, "error");
	assert.equal(error.args[0], "Uncaught");
	assert.equal(error.args[1].message, "bad");
	assert.deepEqual(error.callers, ["src/popup.js:4:2"]);
	assert.deepEqual(thrownNull.args, ["Uncaught null"]);
	assert.deepEqual(rejection.args, ["Uncaught (in promise)", "nope"]);
});

test("content scripts with separate copies of the tap share the first one's methods", async (t) => {
	const world = createWorld(t);
	const first = await startTap(world, { filename: "first.js" });
		// a second bundle in the same isolated world loads its own copy of the module,
		// but sees the same global object
	const { default: stdout } = await import(`../lib/stdout.js?load=${++loads}`);
	const second = stdout({ filename: "second.js", wrapConsole: false });

	second.log("once");
	await advance(t, 0);

	assert.equal(second, first);
	assert.equal(world.entries.length, 1);
	assert.equal(world.entries[0].filename, "first.js");
});

test("a tap without extension APIs, like in a MAIN-world script, sends nothing", async (t) => {
	const world = createWorld(t);

	delete chrome.runtime;

	const tap = await startTap(world, {});

	tap.log("hidden");
	await advance(t, 0);

	assert.equal(tap, QuietConsole);
	assert.deepEqual(world.events, []);
	assert.deepEqual(world.entries, []);
});

for (const [url, filename] of [
	["chrome-extension://abc/popup.html", "popup.html"],
	["https://example.com/some/page", "content:example.com"],
	["file:///C:/page.html", "content:file"],
]) {
	test(`a tap on ${url} is named ${filename} by default`, async (t) => {
		const world = createWorld(t);

		globalThis.location = new URL(url);
		t.after(() => delete globalThis.location);

		const tap = await startTap(world, { filename: undefined });

		tap.log("named");
		await advance(t, 0);

		assert.equal(world.entries[0].filename, filename);
	});
}

test("a disabled tap sends nothing and doesn't listen for reloads", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: true, enabled: false });

	tap.log("hidden");
	await advance(t, 0);

	assert.equal(tap, QuietConsole);
	assert.deepEqual(world.events, []);
	assert.deepEqual(world.entries, []);
});

test("a tap's errors are echoed as labeled warnings", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: false });

	tap.error("broken");
	await advance(t, 0);

	assert.equal(world.entries[0].method, "error");
	assert.equal(world.echoed[0][0], "warn");
	assert.match(world.echoed[0][1], /^%cerror /);
	assert.equal(world.echoed[0].at(-2), "broken");
});

test("a tap's assertions, counters and tables still work when echoed", async (t) => {
	const world = createWorld(t);
	const tap = await startTap(world, { worker: false });

	tap.assert(true, "passes");
	tap.assert(false, "fails %s", "badly");
	tap.count("clicks");
	tap.count();
	tap.table([{ a: 1 }]);
	await advance(t, 0);

		// agents get every call, whatever the echo shows
	assert.deepEqual(world.entries.map(({ method }) => method), ["assert", "assert", "count", "count", "table"]);
	assert.deepEqual(world.echoed.map(([method]) => method), ["warn", "count", "count", "log", "table"]);

	const [, format, ...rest] = world.echoed[0];

	assert.match(format, /^%cassertion failed %c%s%c fails %s$/);
	assert.equal(rest.at(-2), "badly");
	assert.deepEqual(world.echoed[1], ["count", "popup.html clicks"]);
	assert.deepEqual(world.echoed[2], ["count", "popup.html default"]);
	assert.deepEqual(world.echoed[4], ["table", [{ a: 1 }]]);
});

test("a worker's tap listens for reloads before it registers", async (t) => {
	const world = createWorld(t);

	await startTap(world, { worker: true });
	assert.deepEqual(world.events, ["listen", "register"]);
});

test("only a worker's tap listens for reloads", async (t) => {
	const world = createWorld(t);

	await startTap(world, { worker: false });
	assert.deepEqual(world.events, ["register"]);
	assert.equal(world.tapListener, null);
});

test("a tap reloads its extension once, however many times it's asked", async (t) => {
	const world = createWorld(t);

	await startTap(world, { worker: true });

	const answers = await Promise.all([
		chrome.runtime.sendMessage(world.tapId, { type: "reload" }),
		chrome.runtime.sendMessage(world.tapId, { type: "reload" }),
	]);

	await advance(t, ReloadDelay);
	assert.deepEqual(answers, [true, true]);
	assert.equal(world.reloads, 1);
});

test("a reload command sees the extension's worker start again", async (t) => {
	const world = createWorld(t);

	await startTap(world, { worker: true });
	world.onReload = () => startTap(world, { worker: true });

	const pending = reload(world);

	const { result } = await settle(t, pending);

	assert.equal(world.reloads, 1);
	assert.equal(result.manifest, ManifestStatus.Reloaded);
});

test("a popup starting during a reload isn't mistaken for the worker", async (t) => {
	const world = createWorld(t);

	await startTap(world, { worker: true });
		// the worker fails to start, but an open popup is reloaded with the extension
	world.onReload = () => startTap(world, { worker: false });

	const pending = reload(world);

	const { result } = await settle(t, pending);

	assert.equal(world.reloads, 1);
	assert.equal(result.manifest, ManifestStatus.Unconfirmed);
});

for (const [description, message] of [
	["a log entry without a type", { method: "log", args: ["hi"] }],
	["a log entry without args", { type: "log", method: "log", args: "hi" }],
	["a log entry without a method", { type: "log", args: ["hi"] }],
	["an unknown type", { type: "hello" }],
	["no message", null],
]) {
	test(`the stdout-mcp extension ignores ${description}`, async (t) => {
		const world = createWorld(t);
		const answer = await chrome.runtime.sendMessage(StdoutId, message);

		assert.equal(answer, false);
		assert.deepEqual(world.entries, []);
		assert.deepEqual(world.echoed, []);
		assert.deepEqual(world.stored, {});
	});
}
