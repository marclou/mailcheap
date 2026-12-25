export const RSS_ISSUE_LIMIT = 20;

export function getIssueDate(issue) {
	return issue?.sentAt || issue?.startedAt || null;
}
