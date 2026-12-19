import "server-only";
import { ACCESS_FIELDS, getAccountSendProblem } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { getDmarcHosts, getDmarcStatus } from "@/lib/dmarc-rules";
import { readRecords, readTxt } from "@/lib/dns-check";
import {
	DNS_FRESH_MINUTES,
	DNS_RECHECK_HOURS,
	getDnsProblemMessage,
	getRecordLookups,
	getRecordState,
	isDnsStale,
	mergeDnsProblems,
} from "@/lib/domain-dns-rules";
import { getEmailDomain, withActiveProvider } from "@/lib/sender-rules";
import Account from "@/models/Account";
import Domain from "@/models/Domain";

async function readRecordState(record) {
	const lookups = Object.entries(getRecordLookups(record));
	const answers = await Promise.all(lookups.map(([, [host, type]]) => readRecords(host, type)));
	return getRecordState(record, Object.fromEntries(lookups.map(([key], index) => [key, answers[index]])));
}

// The DMARC record receivers apply to mail from the domain: { status, host }. A failed lookup says nothing (null), so the
// last answer stays.
async function findDmarc(domain) {
	for (const host of getDmarcHosts(domain)) {
		const records = await readTxt(`_dmarc.${host}`);
		if (!records) return null;
		const status = getDmarcStatus(records);
		if (status) return { status, host };
	}
	return { status: "missing" };
}

// Looks up the domain's sending records and DMARC record and saves what's wrong with them; a record whose lookup failed
// keeps its last state, so a resolver down neither stops nor frees a domain. dns.stoppedAt: when a look first found them
// stopping it. Its owner hears then if it was verified before its last look, not while it's being set up: once, however
// long it stays stopped, and again only after it could send in between.
export async function checkDomainDns(domain) {
	const records = domain.records ?? [];
	const [states, dmarc] = await Promise.all([Promise.all(records.map(readRecordState)), findDmarc(domain.domain)]);
	const now = new Date();
	const looked = { checkedAt: now, problems: mergeDnsProblems(records, states, domain.dns?.problems) };
	const { verified: isSending, dnsProblems } = withActiveProvider({ ...domain, dns: looked, ...(dmarc && { dmarc }) });
	const isStopped = !isSending && dnsProblems.length > 0;
	const stoppedAt = isStopped ? (domain.dns?.stoppedAt ?? now) : null;
	const dns = { ...looked, ...(stoppedAt && { stoppedAt }) };
	await Domain.updateOne({ accountId: domain.accountId, _id: domain._id }, { $set: { dns, ...(dmarc && { dmarc }) } });
	const checked = { ...domain, dns, ...(dmarc && { dmarc }) };
	const wasInUse = domain.verifiedAt && domain.dns?.checkedAt && new Date(domain.verifiedAt) <= new Date(domain.dns.checkedAt);
	if (isStopped && !domain.dns?.stoppedAt && wasInUse) await alertStopped(checked);
	return checked;
}

// An account that can't send anyway, blocked or without a plan, isn't told.
async function alertStopped(domain) {
	const account = await Account.findById(domain.accountId).select({ ...ACCESS_FIELDS, status: 1 }).lean();
	if (!account || getAccountSendProblem(account)) return;
	await sendAlert({
		accountId: domain.accountId,
		key: `domain-dns-${domain._id}`,
		title: `Sending from ${domain.domain} stopped`,
		detail: getDnsProblemMessage(domain.domain, withActiveProvider(domain).dnsProblems),
		action: "Then click Check now on the Domains page. Until then nothing goes out from it, and a campaign sending from it pauses.",
		path: "/domains",
		cooldownMinutes: DNS_RECHECK_HOURS * 60,
		domain: domain.domain,
	});
}

// Before a test or a send from a domain of the account's own.
export async function checkSenderDns(account, newsletter) {
	const domain = await Domain.findOne({ accountId: account._id, domain: getEmailDomain(newsletter?.fromEmail) }).lean();
	if (domain?.verified && isDnsStale(domain, DNS_FRESH_MINUTES)) await checkDomainDns(domain);
}
