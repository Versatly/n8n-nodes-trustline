import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { CREDENTIAL, trustlineRequest, verifySignature } from './shared';

type Hook = { id: string; url: string; events?: string[] };
type StaticData = { webhookId?: string; secret?: string };

export const EVENTS = [
	{ name: 'Document Completed', value: 'envelope.completed', description: 'Every signer has signed; the signed PDF and audit certificate are ready' },
	{ name: 'Document Declined', value: 'envelope.declined' },
	{ name: 'Document Sent', value: 'envelope.sent' },
	{ name: 'Document Voided', value: 'envelope.voided' },
	{ name: 'Signer Signed', value: 'signer.signed' },
	{ name: 'Signer Viewed', value: 'signer.viewed' },
];

export class TrustlineTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Trustline Trigger',
		name: 'trustlineTrigger',
		icon: { light: 'file:trustline.svg', dark: 'file:trustline.dark.svg' },
		group: ['trigger'],
		version: [1],
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when a Trustline document is completed, signed, declined or voided',
		defaults: { name: 'Trustline Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: CREDENTIAL, required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['envelope.completed'],
				options: EVENTS,
			},
			{
				displayName: 'Include Download Links',
				name: 'includeDownloads',
				type: 'boolean',
				default: true,
				description: 'Whether to add 1-hour links to the signed PDF and audit certificate on Document Completed',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as StaticData;
				if (!data.webhookId) return false;
				const hooks = (await trustlineRequest(this, 'GET', '/webhooks')) as Hook[];
				const url = this.getNodeWebhookUrl('default');
				if (hooks.some((h) => h.id === data.webhookId && h.url === url)) return true;
				delete data.webhookId;
				delete data.secret;
				return false;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default') as string;
				const events = this.getNodeParameter('events') as string[];
				const res = (await trustlineRequest(this, 'POST', '/webhooks', { url, events })) as { id: string; secret: string };
				const data = this.getWorkflowStaticData('node') as StaticData;
				data.webhookId = res.id;
				data.secret = res.secret;
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as StaticData;
				if (data.webhookId) {
					try {
						await trustlineRequest(this, 'DELETE', `/webhooks/${encodeURIComponent(data.webhookId)}`);
					} catch (error) {
						const status = (error as { httpCode?: string; statusCode?: number }).httpCode ?? (error as { statusCode?: number }).statusCode;
						if (String(status) !== '404') return false;
					}
				}
				delete data.webhookId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as unknown as { rawBody?: Buffer; body?: unknown };
		const headers = this.getHeaderData() as IDataObject;
		const data = this.getWorkflowStaticData('node') as StaticData;
		const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body ?? {});
		if (!data.secret || !verifySignature(data.secret, headers['trustline-signature'] as string | undefined, raw, Math.floor(Date.now() / 1000))) {
			const res = this.getResponseObject();
			res.status(401).send('invalid signature');
			return { noWebhookResponse: true };
		}
		const event = this.getBodyData() as IDataObject & { type?: string; envelope?: { id?: string } };
		const events = this.getNodeParameter('events') as string[];
		if (!event.type || !events.includes(event.type)) return { webhookResponse: 'ignored' };
		const out: IDataObject = { ...event };
		const id = event.envelope?.id;
		if (id && event.type === 'envelope.completed' && this.getNodeParameter('includeDownloads', true)) {
			out.downloads = (await trustlineRequest(this, 'GET', `/envelopes/${encodeURIComponent(id)}/download`)) as IDataObject;
		}
		return { workflowData: [this.helpers.returnJsonArray([out])] };
	}
}
