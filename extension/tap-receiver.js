import { notifyWorkerStarted, registerExtension } from "./commands.js";
import { fromJSONSafe } from "./deserialize.js";
import { readTapMessage, TapMessageType } from "./tap-link.js";

const FilenameStyle = "color: light-dark(#aaa, #888)";
const ResetStyle = "color: initial";
const ErrorLabelStyle = "color: light-dark(#c00, #f66); font-weight: bold";
	// ignore %%, which escapes the % character
const SubstitutionPattern = /%[^%]/;
	// these take a label as their first argument, so the sender goes in the label
	// instead of in front of it, which also keeps each tap's counters and timers
	// apart
const LabelMethods = new Set(["count", "countReset", "time", "timeLog", "timeEnd"]);
	// these show their first argument as a structure, which a label in front of
	// it would replace, so the label goes on its own line
const StructureMethods = new Set(["table", "dir", "dirxml"]);

/**
 * Get a short form of the line that made a console call, like "⫷popup.js:42⫸",
 * to show after the message.
 *
 * @param {string[]} callers
 * @returns {string|undefined}
 */
function formatCaller(
	[caller])
{
		// leave off the folders and column to keep it short
	return caller && `⫷${caller.split("/").pop().replace(/:\d+$/, "")}⫸`;
}

/**
 * Echo a tap's console call in this extension's console, labeled with where it
 * came from.
 */
function echo(
	console,
	{ method, args, callers },
	senderInfo)
{
	if (typeof console[method] !== "function") {
		return;
	}

	const caller = formatCaller(callers);

	if (method === "assert") {
		const [condition, ...rest] = args;

		if (!fromJSONSafe(condition)) {
				// show a failed assertion the way errors are shown below
			echoWithLabel(console, "warn", ["%cassertion failed %c%s", ErrorLabelStyle, FilenameStyle, senderInfo], rest, caller);
		}

		return;
	}

	if (LabelMethods.has(method)) {
		const [label = "default", ...rest] = args.map(fromJSONSafe);

			// leave out the caller, so that a timeEnd() matches its time()
		console[method](`${senderInfo} ${label}`, ...rest);

		return;
	}

	if (StructureMethods.has(method)) {
		console.log("%c%s", FilenameStyle, caller ? `${senderInfo} ${caller}` : senderInfo);
		console[method](...args.map(fromJSONSafe));

		return;
	}

		// Chrome lists console.error() calls on chrome://extensions as errors in
		// this extension, so show other extensions' errors as labeled warnings
	if (method === "error") {
		echoWithLabel(console, "warn", ["%cerror %c%s", ErrorLabelStyle, FilenameStyle, senderInfo], args, caller);
	} else {
		echoWithLabel(console, method, ["%c%s", FilenameStyle, senderInfo], args, caller);
	}
}

/**
 * Call a console method with a styled label in front of the arguments and the
 * caller, if any, after them, keeping any string substitutions in the first
 * argument working.
 */
function echoWithLabel(
	console,
	method,
	label,
	args,
	caller)
{
	const [firstArg, ...rest] = args;
	let outputArgs = [...label, ...args.map(fromJSONSafe)];
	let inFormat = false;

	if (typeof firstArg === "string" && SubstitutionPattern.test(firstArg) && rest.length) {
			// firstArg contains a string substitution and there are additional args
			// that can be substituted in.  (a string with a % in it but no following
			// args, like "Pct light speed (%c)", wouldn't trigger a substitution.)
			// that firstArg has to be in the first argument to work, so add a style
			// reset substitution to our initial string (the second %c) and then
			// concat the first arg from the message.  then pass in the filename
			// style, the filename, and the reset style, and finally the rest of
			// the message args.
			//
			// if there are more substitutions than args, the first spare one would
			// use up a caller passed as an arg, so make it part of the string.
		const substitutions = firstArg.replaceAll("%%", "").match(/%[^%]/g) ?? [];

		inFormat = Boolean(caller) && substitutions.length > rest.length;
		outputArgs = [
			label[0] + "%c " + firstArg + (inFormat ? " " + caller.replaceAll("%", "%%") : ""),
			...label.slice(1),
			ResetStyle,
			...rest.map(fromJSONSafe)
		];
	}

	if (caller && !inFormat) {
		outputArgs.push(caller);
	}

	console[method](...outputArgs);
}

/**
 * Create the stdout-mcp extension's end of the Tap Link, which handles what taps
 * send it.
 *
 * @param {object} options
 * @param {(entry: object) => Promise<any>} options.storeEntry  Saves a log entry
 * in the buffer.
 * @param {Console} [options.console]  Where to echo the taps' console calls.
 * @returns {(message: any, sender: chrome.runtime.MessageSender, sendResponse: (response: boolean) => void) => void}
 * A listener for `chrome.runtime.onMessageExternal`.
 */
export function createTapReceiver(
	{ storeEntry, console = globalThis.console })
{
	const senderIDs = new Set();

	return function handleTapMessage(
		rawMessage,
		sender,
		sendResponse)
	{
		const message = readTapMessage(rawMessage);

		if (message?.type === TapMessageType.Register) {
			registerExtension(sender.id);

			if (message.worker) {
				notifyWorkerStarted(sender.id);
			}

			sendResponse(true);

			return;
		}

		if (message?.type !== TapMessageType.Log) {
			sendResponse(false);

			return;
		}

		const { time, name, filename, loadId, method, args, callers } = message;

		registerExtension(sender.id);
		senderIDs.add(sender.id);

			// store every message, whether or not agent mode is on, so that an agent
			// can see what happened before it connected.  the args arrive as JSON, so
			// they can be stored and sent on as is.
		storeEntry({
			time,
			extensionId: sender.id,
			extensionName: name,
			filename,
			loadId,
			method,
			args,
			callers,
		})
			.catch((error) => console.error("stdout-mcp: couldn't store log entry", error));

		echo(console, message, (senderIDs.size > 1 ? sender.id.slice(0, 4) + " " : "") + filename);

			// if we don't call sendResponse(), Chrome will keep the calling service worker
			// alive waiting for a response, up to 5 minutes.  sending the response here
			// lets the service worker get terminated after 30 seconds.
		sendResponse(true);
	};
}
