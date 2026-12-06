import {
	createLogMessage,
	createRegisterMessage,
	readTapMessage,
	StdoutId,
	TapMessageType
} from "../extension/tap-link.js";
import { getCallers, shortenPosition } from "./callers.js";

export { toJSONSafe } from "../extension/value-tags.js";

const _console = console;
const noop = () => {};
const ReloadDelay = 100;
	// the wrapped methods are kept on the global object rather than in this module,
	// since separately bundled content scripts each get their own copy of this
	// module but share one global object.  otherwise, the second copy would wrap the
	// first one's wrapped console and send every message twice.
const MethodsKey = Symbol.for("stdout-mcp.methods");
	// the ignored callers are shared for the same reason, so that each bundle can
	// add its own copy of a log helper
const IgnoredKey = Symbol.for("stdout-mcp.ignoredCallers");

/**
 * @typedef {object} StdoutOptions
 *
 * @property {boolean} [enabled]  Whether to send console output to the `stdout-mcp`
 * extension.  Defaults to `true`.  When `false`, `stdout()` silently does nothing,
 * so you can use an environment variable or something similar to turn log
 * forwarding off in production.
 *
 * @property {boolean} [wrapConsole]  Whether to wrap the global `console` object
 * with methods that forward all calls to the `stdout-mcp` extension.
 *
 * @property {string} [filename]  The name of the current extension page.  Defaults
 * to the last segment of `location.pathname`, or to `content:` plus the page's
 * host in a content script.
 *
 * @property {Function[]} [ignoreCallers]  Functions to skip when finding where a
 * message was logged, such as your own log helpers, so that the line that called
 * the helper is shown instead.  Every call to `stdout()` adds to the list.
 */

/**
 * Get a default name for the current page.  In a content script, `location` is
 * the web page's, so its path says nothing about which script is logging.
 *
 * @returns {string}
 */
function getDefaultFilename()
{
		// guard against a missing or partial location, such as a fake one in a test
	const { protocol = "", pathname = "", hostname = "" } = globalThis.location ?? {};

	if (protocol === "chrome-extension:") {
		return pathname.split("/").pop() ?? "";
	}

	return "content:" + (hostname || protocol.slice(0, -1));
}

/**
 * Wrap the local `console` object with methods that forward all calls to the
 * `stdout-mcp` extension.  This lets you view the console output in the
 * `stdout-mcp` devtools window without having to keep your own extension's
 * devtools active.  The output will also be sent to your extension's console,
 * in case it's open.
 *
 * @param {StdoutOptions} [options]
 *
 * @returns {typeof console}
 */
export default function stdout(
	options)
{
	const {
		enabled = true,
		filename: filenameOption,
		ignoreCallers = [],
		wrapConsole = true,
	} = options ?? {};

		// a content script in the page's MAIN world has no extension APIs, so it
		// can't send anything to the stdout extension.  wrapping console there
		// would also replace the page's own console.
	if (!enabled || !globalThis.chrome?.runtime?.id) {
		return _console;
	}

		// do this before returning any existing methods, so that later calls can add
		// to the list
	const ignored = (globalThis[IgnoredKey] ??= new Set());

	ignoreCallers
		.filter((callee) => typeof callee === "function")
		.forEach((callee) => ignored.add(callee));

	let methods = globalThis[MethodsKey];

	if (methods) {
			// only generate the methods once, even if we're called multiple times
		return methods;
	}

		// work out the default name only once we know we'll run, so that a call
		// outside an extension, such as from a Node test, never reads location
	const filename = filenameOption ?? getDefaultFilename();
		// identify this extension in the logs that coding agents read
	const name = chrome.runtime.getManifest?.().name;
		// identify this page load, so agents can tell when a service worker restarts
		// or a popup is reopened.  crypto.randomUUID() isn't available to content
		// scripts on http: pages.
	const loadId = Date.now().toString(36) + Math.random().toString(36).slice(2);

		// let an agent reload this extension, including its manifest.  only the
		// service worker listens, so that open pages don't also respond.  add this
		// before registering below, since the stdout extension may ask us to reload
		// as soon as it hears from us.
	const isWorker = "ServiceWorkerGlobalScope" in globalThis;

	if (isWorker) {
		let reloading = false;

		chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
			if (sender.id === StdoutId && readTapMessage(message)?.type === TapMessageType.Reload) {
				sendResponse(true);

					// the stdout extension can ask twice while this worker is waking up
				if (!reloading) {
					reloading = true;
						// give the response time to get back to the stdout extension
					setTimeout(() => chrome.runtime.reload(), ReloadDelay);
				}
			}
		});
	}

		// tell the stdout extension about this one, so a coding agent can reload it
		// even if it hasn't logged anything.  a worker registering also tells it
		// that a reload worked.
	chrome.runtime.sendMessage(StdoutId, createRegisterMessage(isWorker)).then(noop, noop);

	const send = (method, args, callers) => {
		try {
			chrome.runtime.sendMessage(StdoutId, createLogMessage({ method, args, filename, name, loadId, callers }))
					// suppress any runtime.lastError messages, such as when the
					// stdout extension is not installed
				.then(noop, noop);
		} catch {
				// don't let a value that can't be sent, like an object with a
				// throwing getter, break the caller's logging
		}
	};

		// Chrome reports uncaught errors without calling console, so send them
		// ourselves.  Chrome still shows them in this extension's own console.
	globalThis.addEventListener?.("error", ({ error, message, filename: url, lineno, colno }) => {
			// anything can be thrown, so only an Error is sure to have a stack
		const callers = url ? [shortenPosition(`${url}:${lineno}:${colno}`)] : [];

		send("error", error == null ? [message] : ["Uncaught", error], callers);
	});
	globalThis.addEventListener?.("unhandledrejection", ({ reason }) => {
		send("error", ["Uncaught (in promise)", reason], []);
	});

		// wrap all the console methods in the local extension to send the arguments
		// passed to them onto the stdout extension, where they can be viewed in the
		// service worker console
	methods = Object.keys(console)
		.filter((key) => typeof console[key] === "function")
		.reduce((result, method) => {
			const wrapper = (...args) => {
				let callers = [];

				try {
					callers = getCallers(wrapper, [...ignored]);
				} catch {
						// a custom Error.prepareStackTrace() can throw
				}

				send(method, args, callers);

					// log the message locally as well
				_console[method](...args);
			};

				// every console method gets wrapped, so this ends up a whole Console
			return { ...result, [method]: wrapper };
		}, /** @type {Console} */ ({}));
	globalThis[MethodsKey] = methods;

	if (wrapConsole) {
		globalThis.console = methods;
	}

	return methods;
}
