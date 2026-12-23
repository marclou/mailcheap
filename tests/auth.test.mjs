import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { anonymous, as, catchNotFound, catchRedirect, countCollectionScans, form, platformEmails, signIn, startTestApp, withEnv } from "./helpers/app.mjs";

let app;
let auth;
let actions;
let accounts;
let Account;

before(async () => {
	app = await startTestApp();
	auth = await import("../lib/auth.js");
	actions = await import("../app/signin/actions.js");
	accounts = await import("../lib/accounts.js");
	Account = (await import("../models/Account.js")).default;
});

after(() => app?.stop());

test("the first sign-in creates the user and their account; the next ones reuse them", async () => {
	const first = await signIn("new@example.com");
	assert.ok(first.account, "account created at the first sign-in");
	assert.equal(String(first.account.ownerId), String(first.userId));
	assert.equal(first.account.subscriptionStatus, undefined, "no plan before checkout");
	assert.equal(first.account.status, "active");

	const again = await signIn("New@Example.com");
	assert.equal(String(again.accountId), String(first.accountId));
	assert.equal(await Account.countDocuments({ ownerId: first.userId }), 1);
	assert.equal(await mongoose.connection.db.collection("users").countDocuments({ email: "new@example.com" }), 1);
});

test("a returning user's sign-in opens no second account", async () => {
	const first = await signIn("signup@example.com");
	await signIn("signup@example.com");
	assert.equal(await accounts.createAccount(first.userId), false, "the account exists");
	assert.equal(await Account.countDocuments({ ownerId: first.userId }), 1);
});

test("sign-in codes go out through Resend and are stored hashed", async () => {
	const user = { email: "codes@example.com", jar: new Map(), ip: "198.51.100.200" };
	await as(user, () => actions.sendSigninCode(null, form({ email: user.email })));
	const email = platformEmails.at(-1);
	assert.deepEqual(email.to, [user.email]);
	assert.match(email.subject, /^\d{6} is your MailCheap code$/);
	const code = email.subject.slice(0, 6);
	const stored = await mongoose.connection.db.collection("verifications").findOne({ identifier: `sign-in-otp-${user.email}` });
	assert.ok(stored, "the code is waiting to be used");
	assert.equal(stored.value.includes(code), false, "the code itself isn't in the database");
});

test("an inbox gets 5 codes every 15 minutes, whatever dots or +tags its address takes", async () => {
	const emailsBefore = platformEmails.length;
	const addresses = ["jane.doe@gmail.com", "janedoe+1@gmail.com", "j.a.n.e.d.o.e@googlemail.com", "janedoe+2@gmail.com", "Jane.Doe+3@gmail.com"];
	for (const [index, email] of addresses.entries()) {
		const visitor = { jar: new Map(), ip: `198.51.100.${150 + index}` };
		assert.deepEqual(await as(visitor, () => actions.sendSigninCode(null, form({ email }))), { email: email.toLowerCase() }, email);
	}
	const sixth = { jar: new Map(), ip: "198.51.100.160" };
	assert.deepEqual(await as(sixth, () => actions.sendSigninCode(null, form({ email: "janedoe+4@gmail.com" }))), {
		error: "Too many codes. Try again in 15 minutes.",
	});
	assert.equal(platformEmails.length - emailsBefore, 5);
});

test("an inbox gets 10 codes a day and a network 30, however slowly they're asked for", async () => {
	const realNow = Date.now;
	let offset = 0;
	Date.now = () => realNow() + offset;
	const wait = (minutes) => (offset += minutes * 60_000);
	const ask = (email, ip) => as({ jar: new Map(), ip }, () => actions.sendSigninCode(null, form({ email })));
	const tooMany = { error: "Too many codes today. Try again tomorrow." };
	try {
		let nextIp = 0;
		for (let round = 0; round < 2; round++) {
			for (let index = 0; index < 5; index++) assert.deepEqual(await ask("daily@example.com", `192.0.2.${++nextIp}`), { email: "daily@example.com" });
			wait(16);
		}
		assert.deepEqual(await ask("daily@example.com", `192.0.2.${++nextIp}`), tooMany, "an 11th code the same day");
		assert.deepEqual(await ask("other@example.com", `192.0.2.${++nextIp}`), { email: "other@example.com" }, "another inbox");

		for (let round = 0; round < 3; round++) {
			for (let index = 0; index < 10; index++) {
				const email = `office${round * 10 + index}@example.com`;
				assert.deepEqual(await ask(email, "192.0.2.200"), { email }, email);
			}
			wait(16);
		}
		assert.deepEqual(await ask("office30@example.com", "192.0.2.200"), tooMany, "a 31st code from the same network");

		wait(24 * 60);
		assert.deepEqual(await ask("daily@example.com", "192.0.2.200"), { email: "daily@example.com" }, "the next day");
	} finally {
		Date.now = realNow;
	}
});

test("the sign-in page marks how this browser last signed in, only after a sign-in that worked", async () => {
	const user = await signIn("last-used@example.com");
	assert.equal(await as(user, async () => auth.getLastSigninMethod(await (await import("next/headers")).cookies())), "email");
	const read = (value) => auth.getLastSigninMethod({ get: () => (value === undefined ? undefined : { value }) });
	assert.equal(read("google"), "google");
	for (const value of [undefined, "", "passkey", "__proto__", "constructor"]) assert.equal(read(value), null, String(value));
	assert.equal(auth.getLastSigninMethod(undefined), null);
});

test("a wrong code doesn't sign in and doesn't set a session", async () => {
	const user = { email: "wrong@example.com", jar: new Map(), ip: "198.51.100.201" };
	await as(user, () => actions.sendSigninCode(null, form({ email: user.email })));
	const result = await as(user, () => actions.verifySigninCode(null, form({ email: user.email, code: "000000" })));
	assert.deepEqual(result, { email: user.email, error: "This code is wrong or expired" });
	assert.equal(user.jar.size, 0);
	assert.equal(await as(user, () => auth.getCurrentAccount()), null);
});

test("the app directories' review address signs in with its own code, mailed to nobody, which dies after 3 wrong tries too", async () => {
	await withEnv({ REVIEW_SIGNIN_EMAIL: "Review@Example.com", REVIEW_SIGNIN_CODE: "246810" }, async () => {
		const reviewer = { email: "review@example.com", jar: new Map(), ip: "198.51.100.203" };
		const send = () => as(reviewer, () => actions.sendSigninCode(null, form({ email: reviewer.email })));
		const verify = (code) => as(reviewer, () => actions.verifySigninCode(null, form({ email: reviewer.email, code })));
		const emailsBefore = platformEmails.length;
		assert.deepEqual(await send(), { email: reviewer.email });
		assert.equal(platformEmails.length, emailsBefore, "no email for it");
		for (const code of ["000000", "111111", "222222"]) assert.equal((await verify(code)).error, "This code is wrong or expired");
		assert.equal((await verify("246810")).error, "This code is wrong or expired", "3 wrong tries end the code");
		assert.equal(reviewer.jar.size, 0);

		assert.deepEqual(await send(), { email: reviewer.email });
		assert.equal(await catchRedirect(verify("246810")), "/");
		assert.equal((await as(reviewer, () => auth.getCurrentAccount())).user.email, reviewer.email);

		const other = { jar: new Map(), ip: "198.51.100.204" };
		assert.deepEqual(await as(other, () => actions.sendSigninCode(null, form({ email: "not-review@example.com" }))), { email: "not-review@example.com" });
		assert.deepEqual(platformEmails.at(-1).to, ["not-review@example.com"], "every other address gets its code by email");

		reviewer.jar.clear();
		for (let miss = 4; miss < 20; miss++) assert.equal((await verify("000000")).error, "This code is wrong or expired");
		assert.deepEqual(await send(), { email: reviewer.email });
		assert.equal((await verify("246810")).error, "This code is wrong or expired", "20 wrong tries in a month stop the right one too");
		assert.equal(reviewer.jar.size, 0);
	});
});

test("without a Resend key the code only shows in the console, and only in development", async () => {
	const previous = { key: process.env.RESEND_API_KEY, env: process.env.NODE_ENV };
	const logged = [];
	const info = console.info;
	console.info = (...args) => logged.push(args.join(" "));
	try {
		delete process.env.RESEND_API_KEY;
		process.env.NODE_ENV = "development";
		const user = { email: "dev@example.com", jar: new Map(), ip: "198.51.100.202" };
		assert.deepEqual(await as(user, () => actions.sendSigninCode(null, form({ email: user.email }))), { email: user.email });
		assert.ok(logged.some((line) => /\[signin\] Code for dev@example\.com: \d{6}/.test(line)));

		logged.length = 0;
		process.env.NODE_ENV = "production";
		const result = await as(user, () => actions.sendSigninCode(null, form({ email: "prod@example.com" })));
		assert.equal(result.error, "Couldn't send the code. Try again in a minute.");
		assert.equal(logged.some((line) => line.includes("Code for")), false, "never logged in production");
	} finally {
		console.info = info;
		process.env.RESEND_API_KEY = previous.key;
		process.env.NODE_ENV = previous.env;
	}
});

test("pages need a session, and open without a plan", async () => {
	assert.equal(await anonymous(() => catchRedirect(auth.requireAccount())), "/signin");
	const user = await signIn("unpaid@example.com");
	const { account } = await as(user, () => auth.requireAccount());
	assert.equal(String(account._id), String(user.accountId));
	assert.equal(account.subscriptionStatus, undefined);
});

test("a signed-in request finds its session, and a sign-in its user and code, from an index rather than every one", async () => {
	const user = await signIn("indexed@example.com");
	const collections = ["sessions", "users", "verifications"];
	const scans = async () => Object.fromEntries(await Promise.all(collections.map(async (name) => [name, await countCollectionScans(name)])));
	const before = await scans();
	await as(user, () => auth.requireAccount());
	await signIn("indexed@example.com");
	const after = await scans();
	assert.deepEqual(Object.fromEntries(collections.map((name) => [name, after[name] - before[name]])), { sessions: 0, users: 0, verifications: 0 });
});

test("signing out ends the session", async () => {
	const user = await signIn("leaving@example.com");
	assert.equal(await as(user, () => catchRedirect(actions.signOut())), "/signin");
	assert.equal(await as(user, () => auth.getCurrentAccount()), null);
});

test("only verified ADMIN_EMAILS are admins, and the admin pages 404 for everyone else", async () => {
	assert.equal(auth.isAdmin({ email: "Admin@Example.com", emailVerified: true }), true);
	assert.equal(auth.isAdmin({ email: "admin@example.com", emailVerified: false }), false);
	assert.equal(auth.isAdmin({ email: "someone@example.com", emailVerified: true }), false);

	const admin = await signIn("admin@example.com");
	const someone = await signIn("someone@example.com");
	assert.equal((await as(admin, () => auth.requireAdmin())).email, "admin@example.com");
	assert.equal(await as(someone, () => catchNotFound(auth.requireAdmin())), true);
	assert.equal(await anonymous(() => catchNotFound(auth.requireAdmin())), true);
});
