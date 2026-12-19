// Common misspellings of the big mailbox providers' domains, and endings no domain has. Mail to them bounces, or
// reaches a lookalike domain registered to catch mistyped mail, some of them spam traps. Only listed misspellings
// count, so a real domain that looks like one of these is never refused.
const MISSPELLINGS = {
	"gmail.com": [
		"gmial.com",
		"gmai.com",
		"gmal.com",
		"gmil.com",
		"gmaill.com",
		"gmaul.com",
		"gnail.com",
		"gamil.com",
		"gmali.com",
		"gmeil.com",
		"gmsil.com",
		"gmaio.com",
		"gmaik.com",
		"ggmail.com",
		"gmmail.com",
		"gmaiil.com",
		"gmaail.com",
		"gamail.com",
		"gmaii.com",
		"gmaim.com",
		"gmailm.com",
		"gmailc.com",
		"gmalil.com",
		"gmaeil.com",
		"gmauil.com",
		"gmqil.com",
		"gmajl.com",
		"gmaip.com",
		"gmwil.com",
		"mgail.com",
		"ygmail.com",
		"gmail.co",
		"gmail.cm",
		"gmail.om",
	],
	"googlemail.com": ["googlemai.com", "googlemial.com", "goohlemail.com", "googlemail.co"],
	"yahoo.com": [
		"yaho.com",
		"yahooo.com",
		"yahho.com",
		"yhoo.com",
		"yhaoo.com",
		"yaoo.com",
		"yahool.com",
		"uahoo.com",
		"tahoo.com",
		"xahoo.com",
		"1yahoo.com",
		"ymaill.com",
		"yahoo.co",
		"yahoo.cm",
		"yahoo.om",
	],
	"hotmail.com": [
		"hotmial.com",
		"hotmal.com",
		"hotmai.com",
		"hotmil.com",
		"hotnail.com",
		"hotmali.com",
		"homail.com",
		"hotamil.com",
		"hotmaill.com",
		"htomail.com",
		"hormail.com",
		"hoymail.com",
		"hotmsil.com",
		"hotmqil.com",
		"hotmaul.com",
		"hotmeil.com",
		"hotmaim.com",
		"hoitmail.com",
		"hitmail.com",
		"jotmail.com",
		"uotmail.com",
		"hogmail.com",
		"hotmail.co",
		"hotmail.cm",
		"hotmail.om",
	],
	"outlook.com": [
		"outlok.com",
		"outllok.com",
		"outloook.com",
		"outlool.com",
		"oulook.com",
		"otlook.com",
		"outook.com",
		"ouook.com",
		"putlook.com",
		"oitlook.com",
		"ouitlook.com",
		"outlook.co",
		"outlook.cm",
	],
	"icloud.com": [
		"iclod.com",
		"icoud.com",
		"icoul.com",
		"iclou.com",
		"iclud.com",
		"icluod.com",
		"iclould.com",
		"icload.com",
		"iclound.com",
		"iclode.com",
		"iclopud.com",
		"iclousd.com",
		"ickoud.com",
		"ivloud.com",
		"icloud.co",
		"icloud.cm",
	],
	"comcast.net": ["comcst.net", "comcadt.net", "comcsst.net"],
};
const MEANT_DOMAINS = new Map(Object.entries(MISSPELLINGS).flatMap(([domain, typos]) => typos.map((typo) => [typo, domain])));
const MEANT_ENDINGS = new Map([
	["con", "com"],
	["cmo", "com"],
	["ocm", "com"],
	["vom", "com"],
	["xom", "com"],
	["cpm", "com"],
	["comm", "com"],
	["coom", "com"],
	["comn", "com"],
	["comb", "com"],
	["come", "com"],
	["clm", "com"],
	["gom", "com"],
	["ner", "net"],
	["nte", "net"],
	["nett", "net"],
	["ogr", "org"],
	["rog", "org"],
	["orgg", "org"],
]);

function fixEnding(domain) {
	const dot = domain.lastIndexOf(".");
	const ending = MEANT_ENDINGS.get(domain.slice(dot + 1));
	return ending ? `${domain.slice(0, dot)}.${ending}` : domain;
}

// For a normalized address: the one it was most likely meant to be, or null. jane.doe@gmial.con is jane.doe@gmail.com.
export function getEmailSuggestion(email) {
	const at = email.lastIndexOf("@");
	const domain = email.slice(at + 1);
	const fixed = fixEnding(domain);
	const meant = MEANT_DOMAINS.get(fixed) ?? fixed;
	return meant === domain ? null : `${email.slice(0, at)}@${meant}`;
}

export function isMisspelledDomain(domain) {
	return getEmailSuggestion(`x@${domain}`) !== null;
}
