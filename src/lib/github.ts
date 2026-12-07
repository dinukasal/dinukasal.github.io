// Build-time GitHub stats for the Open Source section.
//
// Stars come from the public API. Repository views come from the traffic API,
// which GitHub only exposes to people with push access to the repo, so they are
// fetched only when a token with access is available (REPO_STATS_TOKEN in CI).
// Everything fails soft: a missing badge is better than a broken build.

export type RepoStats = {
    stars: number | null;
    views: number | null;
    uniques: number | null;
};

const OWNER = 'dinukasal';
const API = 'https://api.github.com';

export async function getRepoStats(repo: string): Promise<RepoStats> {
    const token = process.env.REPO_STATS_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

    const request = async <T,>(path: string): Promise<T | null> => {
        try {
            const res = await fetch(`${API}${path}`, {
                headers: {
                    Accept: 'application/vnd.github+json',
                    'User-Agent': 'dinuka.blog-build',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
            });
            return res.ok ? ((await res.json()) as T) : null;
        } catch {
            return null;
        }
    };

    const [meta, traffic] = await Promise.all([
        request<{ stargazers_count: number }>(`/repos/${OWNER}/${repo}`),
        token ? request<{ count: number; uniques: number }>(`/repos/${OWNER}/${repo}/traffic/views`) : null,
    ]);

    return {
        stars: meta?.stargazers_count ?? null,
        views: traffic?.count ?? null,
        uniques: traffic?.uniques ?? null,
    };
}

export function formatCount(n: number): string {
    return n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n);
}
