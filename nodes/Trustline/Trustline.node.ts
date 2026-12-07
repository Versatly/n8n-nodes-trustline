import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { buildCreateBody, CREDENTIAL, type SignerInput, trustlineRequest } from './shared';

export class Trustline implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Trustline',
		name: 'trustline',
		icon: { light: 'file:trustline.svg', dark: 'file:trustline.dark.svg' },
		group: ['output'],
		version: [1],
		subtitle: '={{$parameter["operation"]}}',
		description: 'Send documents for e-signature and track them with Trustline',
		defaults: { name: 'Trustline' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: CREDENTIAL, required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Document', value: 'document' }],
				default: 'document',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['document'] } },
				options: [
					{
						name: 'Get Download Links',
						value: 'download',
						action: 'Get download links for a document',
						description: 'Get 1-hour links to the signed PDF and audit certificate, or the original before completion',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many documents',
						description: 'List documents, optionally by status',
					},
					{
						name: 'Get Status',
						value: 'get',
						action: 'Get the status of a document',
						description: 'Get a document and each signer’s status',
					},
					{
						name: 'Send for Signature',
						value: 'send',
						action: 'Send a document for signature',
						description: 'Create a document from text or a PDF and email each signer',
					},
				],
				default: 'send',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				required: true,
				default: '',
				displayOptions: { show: { operation: ['send'] } },
				description: 'Shown to signers and in the audit certificate',
			},
			{
				displayName: 'Source',
				name: 'source',
				type: 'options',
				default: 'text',
				displayOptions: { show: { operation: ['send'] } },
				options: [
					{ name: 'Text', value: 'text', description: 'Trustline turns the text into a PDF with a signature and date line per signer' },
					{ name: 'PDF (Binary)', value: 'pdf', description: 'A PDF from a previous node, up to 20 MB' },
				],
			},
			{
				displayName: 'Document Text',
				name: 'text',
				type: 'string',
				typeOptions: { rows: 6 },
				required: true,
				default: '',
				displayOptions: { show: { operation: ['send'], source: ['text'] } },
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				required: true,
				default: 'data',
				displayOptions: { show: { operation: ['send'], source: ['pdf'] } },
				hint: 'The name of the input binary field containing the PDF',
			},
			{
				displayName: 'Signers',
				name: 'signers',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				required: true,
				default: {},
				placeholder: 'Add Signer',
				displayOptions: { show: { operation: ['send'] } },
				options: [
					{
						displayName: 'Signer',
						name: 'signer',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '', required: true },
							{ displayName: 'Email', name: 'email', type: 'string', placeholder: 'name@email.com', default: '', required: true },
							{
								displayName: 'Signing Order',
								name: 'order',
								type: 'number',
								default: 0,
								description: '1 signs first. Leave at 0 to invite everyone at once.',
							},
						],
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['send'] } },
				options: [
					{ displayName: 'Message to Signers', name: 'message', type: 'string', typeOptions: { rows: 3 }, default: '' },
					{ displayName: 'Expires In (Days)', name: 'expiresInDays', type: 'number', typeOptions: { minValue: 1, maxValue: 365 }, default: 30 },
					{
						displayName: 'Save as Draft',
						name: 'draft',
						type: 'boolean',
						default: false,
						description: 'Whether to save a draft instead of emailing the signers now',
					},
				],
			},
			{
				displayName: 'Document ID',
				name: 'documentId',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'env_...',
				displayOptions: { show: { operation: ['get', 'download'] } },
			},
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				default: '',
				displayOptions: { show: { operation: ['getAll'] } },
				options: [
					{ name: 'Any', value: '' },
					{ name: 'Awaiting Approval', value: 'awaiting_approval' },
					{ name: 'Completed', value: 'completed' },
					{ name: 'Declined', value: 'declined' },
					{ name: 'Draft', value: 'draft' },
					{ name: 'Sent', value: 'sent' },
					{ name: 'Voided', value: 'voided' },
				],
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 200 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { operation: ['getAll'] } },
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				let data: unknown;
				if (operation === 'send') {
					const source = this.getNodeParameter('source', i) as string;
					const signers = (this.getNodeParameter('signers.signer', i, []) as SignerInput[]).map((s) => ({
						name: s.name,
						email: s.email,
						order: s.order && s.order > 0 ? s.order : undefined,
					}));
					const options = this.getNodeParameter('options', i, {}) as {
						message?: string;
						expiresInDays?: number;
						draft?: boolean;
					};
					let pdfBase64: string | undefined;
					let text: string | undefined;
					if (source === 'pdf') {
						const prop = this.getNodeParameter('binaryPropertyName', i) as string;
						this.helpers.assertBinaryData(i, prop);
						pdfBase64 = (await this.helpers.getBinaryDataBuffer(i, prop)).toString('base64');
					} else {
						text = this.getNodeParameter('text', i) as string;
					}
					let body: IDataObject;
					try {
						body = buildCreateBody({
							title: this.getNodeParameter('title', i) as string,
							text,
							pdfBase64,
							signers,
							message: options.message,
							expiresInDays: options.expiresInDays,
							send: !options.draft,
						});
					} catch (e) {
						throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex: i });
					}
					data = await trustlineRequest(this, 'POST', '/envelopes', body);
				} else if (operation === 'get') {
					const id = encodeURIComponent((this.getNodeParameter('documentId', i) as string).trim());
					data = await trustlineRequest(this, 'GET', `/envelopes/${id}`);
				} else if (operation === 'download') {
					const id = encodeURIComponent((this.getNodeParameter('documentId', i) as string).trim());
					data = await trustlineRequest(this, 'GET', `/envelopes/${id}/download`);
				} else if (operation === 'getAll') {
					const status = this.getNodeParameter('status', i, '') as string;
					const limit = this.getNodeParameter('limit', i, 50) as number;
					data = await trustlineRequest(this, 'GET', '/envelopes', undefined, status ? { status, limit } : { limit });
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, { itemIndex: i });
				}
				const rows = Array.isArray(data) ? (data as IDataObject[]) : [data as IDataObject];
				for (const json of rows) out.push({ json, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				if (error instanceof NodeOperationError) throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}
		return [out];
	}
}
