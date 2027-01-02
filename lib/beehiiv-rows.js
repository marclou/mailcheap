import { COLUMN_ALIASES, guessFieldType, planColumns } from "./csv-import.js";

// beehiiv's subscribers as rows named like the columns of its own CSV export, so what comes through its API is read,
// field by field, as the file is (lib/csv-import.js).
const BEEHIIV_COLUMNS = new Set([
	"subscriber_id",
	"api_subscription_id",
	"email",
	"tags",
	"status",
	"created_at",
	"updated_at",
	"unsubscribed_at",
	"stripe_customer_id",
	"referred_by",
	"campaign",
	"channel",
	"acquisition_source",
	"referring_url",
	"acquisition_term",
	"acquisition_content",
	"device_type",
	"total_revenue_cents",
	"referral_count",
	"total_sent",
	"total_delivered",
	"total_unique_opened",
	"total_clicked",
	"total_unique_clicked",
	"open_rate",
	"click_rate",
	"last_opened_at",
	"last_clicked_at",
	"Free Tier",
]);
const FIELD_TYPES = { integer: "number", double: "number", date: "date", datetime: "date" };

// 62.5 (percent) of 48 emails: the 30 the export's total_unique_opened would say.
function countFromRate(received, percent) {
	const count = Math.round((Number(received) * Number(percent)) / 100);
	return Number.isFinite(count) && count > 0 ? String(count) : "";
}

function toPercent(rate) {
	return Number.isFinite(Number(rate)) && rate !== null && rate !== "" && rate !== undefined ? `${rate}%` : "";
}

function toText(value) {
	if (value === null || value === undefined) return "";
	return Array.isArray(value) ? value.join(", ") : String(value);
}

export function toExportRow(subscriber) {
	const stats = subscriber.stats ?? {};
	// beehiiv's API answers with its export's names. Its docs have emails_received and click_through_rate instead, and no
	// counts of opens and clicks.
	const received = stats.total_received ?? stats.emails_received;
	const clickRate = stats.click_rate ?? stats.click_through_rate;
	const custom = (subscriber.custom_fields ?? [])
		.map(({ name, value }) => [String(name ?? "").trim(), toText(value)])
		.filter(([name]) => name && !BEEHIIV_COLUMNS.has(name));
	return {
		email: toText(subscriber.email),
		tags: toText(subscriber.tags),
		status: toText(subscriber.status),
		created_at: toText(subscriber.created),
		campaign: toText(subscriber.utm_campaign),
		channel: toText(subscriber.utm_channel),
		acquisition_source: toText(subscriber.utm_source),
		referring_url: toText(subscriber.referring_site),
		total_delivered: toText(received),
		total_unique_opened: toText(stats.total_unique_opened ?? countFromRate(received, stats.open_rate)),
		total_unique_clicked: toText(stats.total_unique_clicked ?? countFromRate(received, clickRate)),
		open_rate: toPercent(stats.open_rate),
		click_rate: toPercent(clickRate),
		// Last, as in the file: a field the writer named "Status" or "Email address" never stands for the real one.
		...Object.fromEntries(custom),
	};
}

// Where the columns go, decided as they first show up with a value: the plan so far, then the columns these rows fill
// that it doesn't have, as the import dialog would suggest them. kinds: beehiiv's kind for its custom fields, by name,
// which says more about a new field's type than its first values do. What isn't beehiiv's own column, by its kinds or in
// its list (isList), is the writer's field: nobody checks this plan, so one named "Canceled at" stays a field instead of
// saying who unsubscribed.
export function extendPlan(plan, rows, { fields = [], kinds = {}, isList = false } = {}) {
	const isCustom = (column) => !BEEHIIV_COLUMNS.has(column) && (isList || Object.hasOwn(kinds, column));
	const pickTarget = ({ column, target }) => {
		const isOwnColumn = Object.hasOwn(COLUMN_ALIASES, target) && isCustom(column);
		if (!isOwnColumn && !target.startsWith("new:")) return target;
		if (Object.hasOwn(kinds, column)) return `new:${FIELD_TYPES[kinds[column]] ?? "text"}`;
		return isOwnColumn ? `new:${guessFieldType(rows.map((row) => row[column]))}` : target;
	};
	const planned = new Set(plan.map(({ column }) => column));
	const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
	const isFilled = (column) => rows.some((row) => String(row[column] ?? "").trim());
	const added = planColumns(headers, fields, rows)
		.filter(({ column }) => !planned.has(column) && isFilled(column))
		.map((item) => ({ column: item.column, target: pickTarget(item) }));
	return [...plan, ...added];
}
