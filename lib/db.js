import { attachDatabasePool } from "@vercel/functions";
import mongoose from "mongoose";

const cached = globalThis.__mailcheapMongoose ?? { connection: null, promise: null };
globalThis.__mailcheapMongoose = cached;

export async function connectDb() {
	if (cached.connection) return cached.connection;
	if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");

	// Each Vercel instance has a pool of its own, and a suspended instance keeps its sockets open: idle connections
	// close after 60 seconds, and attachDatabasePool keeps the instance awake that long after its last query, so a
	// burst of requests reuses the same sockets instead of opening new ones. It does nothing off Vercel. A query waits
	// up to 15 seconds for a primary, long enough for the replica set to elect one or Atlas to restart it, which takes
	// about 10. The pool stays small so many warm instances don't exhaust Atlas.
	cached.promise ??= mongoose
		.connect(process.env.MONGODB_URI, {
			maxPoolSize: 5,
			maxIdleTimeMS: 60_000,
			serverSelectionTimeoutMS: 15_000,
		})
		.then((connected) => {
			attachDatabasePool(connected.connection.getClient());
			return connected;
		})
		.catch((error) => {
			cached.promise = null;
			throw error;
		});
	cached.connection = await cached.promise;
	return cached.connection;
}
