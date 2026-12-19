// The MCP server's address, apart from the clients' setup (mcp-clients.js), which reads the site extensions: the OAuth
// consent page needs it in the browser too (lib/oauth-rules.js).
export function getMcpUrl(appUrl) {
	return `${appUrl}/mcp`;
}
