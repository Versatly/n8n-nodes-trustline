import type { IDataObject, IHttpRequestOptions, INode } from 'n8n-workflow';

export type Transport = (o: IHttpRequestOptions) => Promise<unknown>;
export type Creds = { apiKey: string; baseUrl: string };

export class HttpError extends Error {
	constructor(
		public statusCode: number,
		public body: unknown,
	) {
		super((body as { msg?: string })?.msg ?? `HTTP ${statusCode}`);
	}
	get httpCode() {
		return String(this.statusCode);
	}
}

export const fetchTransport: Transport = async (o) => {
	const url = new URL(String(o.url));
	for (const [k, v] of Object.entries((o.qs ?? {}) as IDataObject)) url.searchParams.set(k, String(v));
	const res = await fetch(url, {
		method: o.method ?? 'GET',
		headers: { 'content-type': 'application/json', ...(o.headers as Record<string, string>) },
		body: o.body ? JSON.stringify(o.body) : undefined,
	});
	const text = await res.text();
	const body = text ? JSON.parse(text) : {};
	if (!res.ok) throw new HttpError(res.status, body);
	return body;
};

export type Call = { method: string; url: string; qs?: IDataObject; body?: IDataObject; auth?: string };

export function makeContext(opts: {
	creds: Creds;
	params: Record<string, unknown>;
	transport: Transport;
	items?: IDataObject[];
	binary?: Record<string, Buffer>;
	staticData?: IDataObject;
	webhookUrl?: string;
	request?: { rawBody?: Buffer; body?: unknown; headers?: IDataObject };
}) {
	const calls: Call[] = [];
	const staticData = opts.staticData ?? {};
	const response = { code: 200, sent: '' as unknown };
	const node: INode = { id: '1', name: 'Trustline', type: 'n8n-nodes-trustline.trustline', typeVersion: 1, position: [0, 0], parameters: {} };
	const get = (path: string, fallback?: unknown) => {
		let cur: unknown = opts.params;
		for (const k of path.split('.')) cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[k] : undefined;
		return cur === undefined ? fallback : cur;
	};
	const ctx = {
		calls,
		response,
		staticData,
		getNode: () => node,
		getInputData: () => (opts.items ?? [{}]).map((json) => ({ json })),
		getNodeParameter: (name: string, _i?: number | unknown, fallback?: unknown) => get(name, typeof _i === 'number' ? fallback : _i),
		continueOnFail: () => false,
		getCredentials: async () => opts.creds,
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => opts.webhookUrl,
		getRequestObject: () => opts.request ?? {},
		getHeaderData: () => opts.request?.headers ?? {},
		getBodyData: () => opts.request?.body ?? {},
		getResponseObject: () => ({
			status(c: number) {
				response.code = c;
				return this;
			},
			send(b: unknown) {
				response.sent = b;
				return this;
			},
		}),
		helpers: {
			async httpRequestWithAuthentication(this: unknown, cred: string, o: IHttpRequestOptions) {
				if (cred !== 'trustlineApi') throw new Error(`unexpected credential ${cred}`);
				const auth = `Bearer ${opts.creds.apiKey}`;
				calls.push({ method: String(o.method ?? 'GET'), url: String(o.url), qs: o.qs as IDataObject, body: o.body as IDataObject, auth });
				return opts.transport({ ...o, headers: { ...(o.headers as Record<string, string>), Authorization: auth } });
			},
			assertBinaryData: (_i: number, prop: string) => {
				if (!opts.binary?.[prop]) throw new Error(`no binary field ${prop}`);
			},
			getBinaryDataBuffer: async (_i: number, prop: string) => opts.binary![prop]!,
			returnJsonArray: (rows: IDataObject[]) => rows.map((json) => ({ json })),
		},
	};
	return ctx;
}
