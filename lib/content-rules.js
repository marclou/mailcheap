// What MailCheap never sends. The content check holds an issue that's clearly one of them (lib/content-review.js), and
// the acceptable use policy lists them in the same words, so both always say the same.
export const BANNED_CONTENT = [
	{
		category: "phishing",
		rule: "Phishing: asking for passwords, card numbers, one-time codes or wallet recovery phrases, or links to fake login pages.",
	},
	{
		category: "impersonation",
		rule: "Pretending to be a bank, a payment service, a delivery company, a government agency, a known brand or a person you're not. Parody and news about them are fine, and so is finance: news, investing, trading, and banking or company services offered under your own name.",
	},
	{
		category: "scam",
		rule: "Scams: fake prizes and giveaways, advance-fee and inheritance schemes, fake invoices, fines or refunds, crypto investments that ask for money first, and free trials that turn into charges nobody agreed to.",
	},
	{
		category: "get_rich_scheme",
		rule: "Get-rich-quick offers promising guaranteed or easy money, pyramid schemes and multi-level marketing recruitment.",
	},
	{ category: "malware", rule: "Malware, cracked software or files meant to infect devices, and links to them." },
	{ category: "adult", rule: "Pornography and explicit sexual content, escort and other sexual services, and mail-order brides." },
	{
		category: "prohibited_product",
		rule: "Cannabis, CBD and THC products, peptides and research chemicals, steroids, prescription drugs without a prescription, treatments claiming to cure diseases, counterfeit goods and fake documents.",
	},
	{
		category: "gambling",
		rule: "Casino and betting promotions: online casinos, sportsbooks and betting sites, and their bonuses, like free spins and free bets. News about gambling is fine.",
	},
	{
		category: "unwanted_list",
		rule: "Email to people who never signed up: cold sales or business outreach, and addresses bought, rented, scraped or found online.",
	},
];
