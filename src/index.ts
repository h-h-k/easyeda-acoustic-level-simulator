import { manageConsent, queryNetwork, queryParts, registerNoiseApis, resistorGain, sample, simulate, sweep } from './noise-api';

let serving = false;
function registerServices(): void {
	if (!serving && typeof eda.sys_MessageBus?.rpcServicePublic === 'function') {
		const handle = async (request: { method?: string; input?: any }) => {
			try {
				let result;
				switch (request?.method) {
					case 'readAccessStatus':
						result = await manageConsent({ action: 'status' });
						break;
					case 'revokeReadAccess':
						result = await manageConsent({ action: 'revoke' });
						break;
					case 'analyzeSchematic':
						result = await queryNetwork(request.input);
						break;
					case 'getSchematicComponents':
						result = await queryParts();
						break;
					case 'resistorGain':
						result = resistorGain(request.input);
						break;
					case 'simulate':
						result = simulate(request.input);
						break;
					case 'sampleAdc':
						result = sample(request.input);
						break;
					case 'sweep':
						result = sweep(request.input);
						break;
					default:
						throw new Error('未知的声级模拟方法');
				}
				return { ok: true, result };
			}
			catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
		};
		// 4.1.140 热升级后，旧主题的回调可能在本窗口中继续响应。
		eda.sys_MessageBus.rpcServicePublic('noise-level-simulator.v2.3.2', handle);
		eda.sys_MessageBus.rpcService?.('noise-panel.consent.v2.3.2', manageConsent);
		serving = true;
	}
	registerNoiseApis();
}

// eslint-disable-next-line unused-imports/no-unused-vars
export function activate(status?: 'onStartupFinished', arg?: string): void {
	registerServices();
}

export async function openSimulator(): Promise<void> {
	registerServices();
	if (!await eda.sys_IFrame.isIFrameAlreadyExist('noise-level-simulator-2-3-1'))
		stopReading();
	const opened = await eda.sys_IFrame.openIFrame('/iframe/index.html', 1080, 760, 'noise-level-simulator-2-3-1', {
		title: '声学前端与声级模拟器',
		minimizeButton: true,
		maximizeButton: true,
		grayscaleMask: false,
	});
	if (!opened)
		await eda.sys_IFrame.showIFrame('noise-level-simulator-2-3-1');
}

// A native menu action is available on clients without private iframe RPC support.
export async function allowReading(): Promise<void> {
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!doc?.uuid || !doc.parentProjectUuid || doc.documentType !== 1)
		return;
	const scope = JSON.stringify([doc.parentProjectUuid, doc.uuid]);
	eda.sys_Dialog.showConfirmationMessage(
		'允许本窗口脚本和扩展在 10 分钟内查询本页器件和所属原理图跨页信号链。仅在信任调用方时允许。可在模拟器内关闭。',
		'声级模拟器 · AI 读图',
		'允许 10 分钟',
		'取消',
		async (ok) => {
			if (ok)
				await manageConsent({ action: 'grant', scope });
		},
	);
}
export function stopReading(): void {
	void manageConsent({ action: 'revoke' });
}
