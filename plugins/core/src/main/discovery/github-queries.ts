/**
 * Every query Kilo sends to GitHub. They are constants because the GitHub CLI's
 * token can write: nothing the agent supplies may become part of the text.
 */

const ITEM = `__typename url number title body state updatedAt author { login } repository { nameWithOwner }
	assignees(first: 5) { nodes { login } } labels(first: 5) { nodes { name } }`;
const PULL_REQUEST = `${ITEM} isDraft mergedAt headRefName reviewDecision mergeable
	viewerLatestReview { state submittedAt }
	reviewRequests(first: 10) { nodes { requestedReviewer {
		__typename ... on User { login } ... on Team { combinedSlug }
	} } }`;
const CHECK_STATE = `commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;
const CHECK_RUNS = `commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(last: 50) { nodes {
	__typename
	... on CheckRun { name status conclusion }
	... on StatusContext { context state }
} } } } } }`;
const COMMENT = `author { login } body createdAt`;

const ACCESS = `repository { nameWithOwner isPrivate viewerPermission }`;
/**
 * The agent writes the search itself, which GitHub takes as a value: it can only find items.
 * The plain ISSUE type answers OR and parentheses with nothing at all, not an error, which
 * would read as "no work". ISSUE_ADVANCED understands them.
 */
export const SEARCH_QUERY = `query($search: String!, $after: String) {
	results: search(type: ISSUE_ADVANCED, first: 40, query: $search, after: $after) {
		issueCount pageInfo { hasNextPage endCursor }
		nodes {
			... on PullRequest { ${PULL_REQUEST} ${CHECK_STATE} ${ACCESS} }
			... on Issue { ${ITEM} ${ACCESS} }
		}
	}
}`;

export const PULL_REQUEST_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
	repository(owner: $owner, name: $repo) { item: pullRequest(number: $number) {
		${PULL_REQUEST} additions deletions changedFiles
		${CHECK_RUNS}
		reviews(last: 15) { nodes { author { login } state submittedAt body } }
		reviewThreads(last: 30) { nodes { isResolved isOutdated path comments(last: 3) { nodes { ${COMMENT} } } } }
		comments(last: 15) { nodes { ${COMMENT} } }
	} }
}`;

export const ISSUE_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
	repository(owner: $owner, name: $repo) { item: issue(number: $number) {
		${ITEM}
		comments(last: 15) { nodes { ${COMMENT} } }
	} }
}`;
