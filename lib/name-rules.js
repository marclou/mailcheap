// Names MailCheap Cloud refuses for a newsletter: insults, in its name or its slug, and a slug that passes for a known
// brand's account or support team. A slug becomes the newsletter's own subdomain of mailcheap.ai, which the email
// provider sees as soon as it's paid for. The lists only hold what's unambiguous across languages (Huila is a region
// of Colombia, retard is French for late, Chase a first name); the newsletter review at the first send catches the rest.

// Matched as whole words.
const INSULTS = new Set([
	"arschloch",
	"asshole",
	"assholes",
	"blya",
	"bullshit",
	"cazzo",
	"connasse",
	"cunt",
	"cunts",
	"dickhead",
	"encule",
	"fotze",
	"maricon",
	"mudak",
	"mudila",
	"nigga",
	"niggas",
	"pendejo",
	"pute",
	"putes",
	"salope",
	"salopes",
	"shit",
	"shits",
	"shitty",
	"slut",
	"sluts",
	"stronzo",
	"twat",
	"wanker",
	"whore",
	"whores",
]);

// Found inside joined words too, like mochagovno: none is part of an ordinary word.
const INSULT_ROOTS = [
	"blyad",
	"blyat",
	"connard",
	"eblan",
	"faggot",
	"fuck",
	"gilipoll",
	"govno",
	"huilo",
	"hujlo",
	"hurensohn",
	"huylo",
	"khuy",
	"motherf",
	"nigger",
	"orospu",
	"pezevenk",
	"pidaras",
	"pidoras",
	"pidor",
	"pizd",
	"shlyuh",
	"siktir",
	"vaffancul",
	"yebat",
	"zalup",
	"бляд",
	"блят",
	"говн",
	"ебан",
	"ебат",
	"залуп",
	"мудак",
	"пидар",
	"пидор",
	"пизд",
	"хуй",
	"шлюх",
];

// Brands phishing borrows the most. A slug with one passes for it alone or with an account word: google-ads-tips
// and amazon-seller-updates stay free, paypal and apple-support don't.
const BRANDS = new Set([
	"adobe",
	"aldi",
	"amazon",
	"amex",
	"anthropic",
	"apple",
	"appleid",
	"barclays",
	"binance",
	"cashapp",
	"chatgpt",
	"citibank",
	"coinbase",
	"dhl",
	"docusign",
	"dropbox",
	"facebook",
	"fedex",
	"gmail",
	"google",
	"hmrc",
	"hotmail",
	"hsbc",
	"icloud",
	"instagram",
	"irs",
	"lidl",
	"linkedin",
	"mailcheap",
	"mastercard",
	"metamask",
	"microsoft",
	"netflix",
	"office365",
	"openai",
	"paypal",
	"postshiba",
	"revolut",
	"roblox",
	"tiktok",
	"trustwallet",
	"twitter",
	"usps",
	"venmo",
	"wellsfargo",
	"whatsapp",
	"youtube",
	"zelle",
]);

const ACCOUNT_WORDS = new Set([
	"account",
	"accounts",
	"billing",
	"claim",
	"giveaway",
	"help",
	"helpdesk",
	"id",
	"login",
	"official",
	"payment",
	"payments",
	"prize",
	"recovery",
	"refund",
	"refunds",
	"reset",
	"secure",
	"security",
	"signin",
	"support",
	"team",
	"unlock",
	"verify",
	"verification",
	"wallet",
	"winner",
]);

export const NAME_REFUSED = "This name isn't available, pick another one";

// Lowercased, without accents: Enculé reads encule. Cyrillic й loses its mark too, so the lists go through it as well.
function fold(text) {
	return String(text ?? "")
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase();
}

const FOLDED_INSULTS = new Set([...INSULTS].map(fold));
const FOLDED_ROOTS = INSULT_ROOTS.map(fold);

// Words in any script, a slug's dashes splitting it.
function readWords(text) {
	return fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

export function hasInsult(text) {
	return readWords(text).some((word) => FOLDED_INSULTS.has(word) || FOLDED_ROOTS.some((root) => word.includes(root)));
}

function isBrandWithAccountWord(word) {
	for (const brand of BRANDS) {
		if (word.startsWith(brand) && ACCOUNT_WORDS.has(word.slice(brand.length))) return true;
		if (word.endsWith(brand) && ACCOUNT_WORDS.has(word.slice(0, -brand.length))) return true;
	}
	return false;
}

export function passesForBrand(slug) {
	const words = readWords(slug);
	if (words.some(isBrandWithAccountWord)) return true;
	if (!words.some((word) => BRANDS.has(word))) return false;
	return words.length === 1 || words.some((word) => ACCOUNT_WORDS.has(word));
}

export function isSlugRefused(slug) {
	return hasInsult(slug) || passesForBrand(slug);
}

// The name before the @ of an address reads as the brand's with the brand anywhere in it: google-ads@ too.
export function isSenderNameRefused(name) {
	return hasInsult(name) || readWords(name).some((word) => BRANDS.has(word) || isBrandWithAccountWord(word));
}

export function getSlugRefusedMessage(slug) {
	return `${slug} isn't available, pick another slug`;
}
