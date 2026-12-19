import { AsyncLocalStorage } from "node:async_hooks";

// A request for the code that runs inside it: its headers, and a cookie jar that cookies().set() writes
// to, the way a browser keeps the session cookie between requests. Like a browser's, it comes from a page on the host it's
// sent to (its Origin), unless headers set origin to undefined, as a script's does.
const storage = new AsyncLocalStorage();

export function runWithRequest({ jar = new Map(), headers = {} } = {}, run) {
	const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
	const host = headers.host ?? "localhost:3000";
	const all = { "x-forwarded-for": "203.0.113.10", "user-agent": "node-test", host, origin: `http://${host}`, ...headers };
	const requestHeaders = new Headers(Object.entries(all).filter(([, value]) => value !== undefined));
	if (cookie) requestHeaders.set("cookie", cookie);
	return storage.run({ jar, headers: requestHeaders }, run);
}

function current() {
	const request = storage.getStore();
	if (!request) throw new Error("`headers` was called outside a request scope.");
	return request;
}

export async function headers() {
	return current().headers;
}

export async function cookies() {
	const { jar } = current();
	return {
		get: (name) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
		getAll: () => [...jar].map(([name, value]) => ({ name, value })),
		has: (name) => jar.has(name),
		set(name, value, options = {}) {
			const isExpired = options.maxAge === 0 || (options.expires && new Date(options.expires) <= new Date());
			if (isExpired || value === "") jar.delete(name);
			else jar.set(name, value);
		},
		delete: (name) => jar.delete(typeof name === "string" ? name : name.name),
	};
}
