// The guest's only network: http://proxy.lab/<host><path>, which lp-net-proxy
// (in the guest) uses to reach lp's online services. The page fetch()es the
// real https:// URL; only these hosts, which allow cross-origin requests.
// Pure TS (no DOM), so the headless test uses the same routes.
import type { FetchRoute } from "unkernel";

export const ONLINE_HOSTS = new Set(["lrclib.net", "itunes.apple.com", ...[1, 2, 3, 4, 5].map((n) => `is${n}-ssl.mzstatic.com`)]);

export function onlineRoutes(fetcher: typeof fetch = fetch): Record<string, FetchRoute> {
	return {
		"proxy.lab": async (req: Request) => {
			const url = new URL(req.url);
			const slash = url.pathname.indexOf("/", 1);
			const host = url.pathname.slice(1, slash < 0 ? undefined : slash);
			const path = slash < 0 ? "/" : url.pathname.slice(slash);
			if (!ONLINE_HOSTS.has(host)) return new Response(`not allowed: ${host}\n`, { status: 403 });
			try {
				const res = await fetcher(`https://${host}${path}${url.search}`, { method: req.method, headers: { accept: req.headers.get("accept") ?? "*/*" } });
				const type = res.headers.get("content-type");
				return new Response(req.method === "HEAD" ? null : await res.arrayBuffer(), { status: res.status, headers: type ? { "content-type": type } : {} });
			} catch (e) {
				return new Response(`fetch failed: ${e}\n`, { status: 502 });
			}
		},
	};
}
