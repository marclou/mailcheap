import { getDomain, getPublicSuffix } from "tldts";

// Services handing out subdomains to anyone that the public suffix list doesn't name: FreeDNS's shared domains, and
// publicvm.com.
const FREE_SUBDOMAIN_SERVICES = new Set([
	"afraid.org",
	"chickenkiller.com",
	"crabdance.com",
	"ftp.sh",
	"ignorelist.com",
	"jumpingcrab.com",
	"mooo.com",
	"publicvm.com",
	"strangled.net",
	"twilightparadox.com",
	"us.to",
]);

// The service a domain is a subdomain of, where anyone gets one in a minute, so throwaway senders favor them: one in
// the public suffix list's private section (duckdns.org, eu.org, github.io) or above. null for a domain registered on
// its own, like example.com or news.example.co.uk.
export function getSubdomainService(domain) {
	const service = getPublicSuffix(domain, { allowPrivateDomains: true });
	if (service && service !== getPublicSuffix(domain)) return service;
	const registered = getDomain(domain);
	return registered && registered !== domain && FREE_SUBDOMAIN_SERVICES.has(registered) ? registered : null;
}
