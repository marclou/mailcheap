// What MailCheap Cloud adds to what every server shares, on MailCheap Cloud only: its marketing site, and its own checks
// of who sends. next.config.mjs and tests/setup/hooks.mjs resolve this module to lib/marketing/site-extensions.js when
// that file exists. This default, the open source's, adds nothing. What they put on the page is in
// components/SiteExtensions.jsx.
export const siteExtensions = {
	// proxy.js renders landingPath at / for signed-out visitors and lets publicPages, and the paths isPublicPath
	// accepts, open without a session; a self-hosted server answers 404 for them. The sitemap lists publicPages.
	landingPath: null,
	publicPages: [],
	isPublicPath: () => false,
	// More pages that lead a signed-out visitor to sign-in, with what's under them, past the dashboard's (proxy.js).
	signedInPaths: [],
	headerLinks: [],
	headerAction: null,
	// { tagline, columns, company } in place of the footer's own.
	footer: null,
	twitterCreator: null,
	// A step only the server sees (a new account, a newsletter set up), for the analytics on the browser's next page.
	sendGoalOnNextPage: async () => {},
	// What the analytics needs on a Checkout session to attribute the payment.
	readCheckoutAttribution: async () => ({}),
	// A new account (lib/auth.js), given its user and { headers } of the request that made it, for what the cloud records
	// about where it came from. Never throws.
	onSignup: async () => {},
	// Each Stripe event the billing webhook verified, after billing handled it: what it returns joins the webhook's answer.
	// A throw makes Stripe deliver the event again, so it has to be safe to run twice.
	onStripeEvent: async () => ({}),
	// Links the admin pages' header adds, as { href, label }.
	adminLinks: [],
	// One-off jobs the admin overview runs, as { id, title, description, run }. run({ dryRun, cursor }) does a part of the
	// job and returns { rows, cursor } or { error }: rows, what it found or did until then, as getSenderAdminRows gives
	// them, and cursor, where the next part starts, null once it's done. The cursor comes back from the browser, so run
	// checks it. A dry run changes nothing.
	adminTasks: [],
	// Where customers reach support: a dashboard page that opens SupportChat (components/SiteExtensions.jsx) once it's
	// loaded, after sign-in for a visitor. "Chat with us" links lead there, and emails and API errors give its address.
	// Null: no support chat, and an admin unblocks accounts.
	supportChatPath: null,
	// Who "a person at MailCheap" is, in parentheses after it on the dashboard's cards and in the review emails while
	// something waits for one (lib/reviewer.js). Null: nothing added, for a server whose own admins look.
	reviewerAside: null,
	// The postal address newsletters print until they set their own (lib/postal-address.js). Null: none, and a
	// newsletter sends once it has one.
	defaultPostalAddress: null,
	// Guides to exporting a list from another platform, linked under the import dialog's drop zone, as { brand, name,
	// href }: brand is the platform's icon in components/IconBrand.jsx.
	importGuides: [],
	// MailCheap's page in AI assistants' own directories, as { id, name, kind, href }: id is the assistant's in AGENTS
	// (components/IconBrand.jsx). The docs' and the help center's setup for that assistant start there
	// (getAssistantListing in lib/docs/mcp-clients.js).
	assistantListings: [],
	// MailCheap Cloud's review of who sends a newsletter, before its first issues go out (lib/sender-review.js).
	// review({ account, newsletter, campaign, stored, now }): a review to keep and act on, { status, checkedAt, contacts,
	// summary, reasons, suggested, details }, or null when there's nothing new to look at. campaign: the issue going out or
	// just scheduled, or null before the signup emails of a newsletter never reviewed (lib/signup-holds.js). It isn't asked
	// while one waits for a person or after a rejection. reread({ account, newsletter, answers }): what it makes of its
	// owner's answers for the admins, { details, note }, or null. onApprove({ account, newsletter }): what it keeps as an
	// admin approves, { details }, so the issues released aren't held again. isEnabled(): whether it looks at anything now,
	// so that signups don't wait for a review switched off; without it, it does. Null: no review, and every send goes on.
	senderReview: null,
	// The bounces, complaints and refusals a send or an account is judged on (lib/rate-levels.js), as MailCheap Cloud
	// counts them, given which of the account's emails they're of. The default counts them all. holdReason on what it
	// returns: what it took out calls for an admin's look instead, and the send waits for one (lib/sending-checks.js).
	adjustRates: async (counts) => counts,
	// MailCheap Cloud's check of a send while it goes out (lib/sending.js checkSend). judge({ account, campaign, now }):
	// { hold: "account", "send" or null, pauseGmail, reason, checkAt }. hold: every send of the account, or this one, waits
	// for an admin. pauseGmail: the send's Gmail readers wait for the next day. reason: for the admins. checkAt: when to read
	// the send again, null when there's nothing left to read. judgeAutomation({ account, automation, since, now }): the same
	// of an automation's emails to new contacts since then, at their checks (lib/automations.js), { hold, reason, isOwn,
	// checkAt }, any hold holding the account, isOwn false when emails of its other sends led to it. recheckHold({ account,
	// campaign, check, now }), holdRecheckMinutes after a send's hold (lib/sending.js recheckHold): { release, reason },
	// release letting it go on without an admin. check: "account" or "send", the floor that held it. Without recheckHold, a
	// hold waits for an admin. Null: no such check.
	sendCheck: null,
	// MailCheap Cloud's content check (lib/content-review.js): getInstructions(boundary) in place of the open source's,
	// getFacts({ account, newsletter }), lines of what it knows of the sender, getWords({ account, newsletter }), lines of
	// the sender's own words, which go with the issue's, each null without any, and version, which content checked under
	// another is checked again for. Null: the open source's check.
	contentCheck: null,
	// What the admins' alert about a sending IP on a blocklist adds (lib/inbox-refusals.js), given { now }: a sentence the
	// server wrote about who sent in the hours before, or "" for nothing.
	getBlocklistSuspects: async () => "",
	// What a newsletter's admin page adds about who sends it, rendered on the server: { account, review }, each a list of
	// { label, items: [{ text, link: { href, label }, tone }] }, tone danger or muted. The default adds nothing.
	getSenderAdminRows: async () => ({ account: [], review: [] }),
	// First in an account's purge (lib/account-purge.js), for what the cloud keeps of it. It can run again.
	beforeAccountPurge: async () => {},
};
