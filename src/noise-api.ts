import type { Profile } from './profile';
import type { Sampling } from './sampling';
import type { SimulationInput } from './universal';
import { resistorGain } from './gain';
import { analyzeSchematic } from './network';
import { resolveProfile } from './profile';
import { sampleAdc } from './sampling';
import { prepare } from './universal';

export { analyzeSchematic, resistorGain };

interface SchematicComponent {
	id: string;
	reference: string;
	name: string;
	value: string;
	manufacturer: string;
}

function readTextProperty(properties: Record<string, string | number | boolean>, names: string[]): string {
	for (const key of names) {
		const matchedKey = Object.keys(properties).find(candidate => candidate.toLowerCase() === key.toLowerCase());
		if (matchedKey && properties[matchedKey] !== '')
			return String(properties[matchedKey]);
	}
	return '';
}

export async function getSchematicComponents(): Promise<SchematicComponent[]> {
	if (!await eda.dmt_Project.getCurrentProjectInfo())
		throw new Error('请先打开工程');
	const documentInfo = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!documentInfo || documentInfo.documentType !== 1) {
		throw new Error('请先在嘉立创EDA中激活一张原理图图页');
	}

	const components = await eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType);
	if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== documentInfo.uuid)
		throw new Error('图页已切换，请重新读取');
	return components.map((component) => {
		const properties = component.getState_OtherProperty() ?? {};
		const componentInfo = component.getState_Component() as { name?: string } | undefined;
		const label = component.getState_Name() || '';
		const name = !label || label.startsWith('={') ? (component.getState_ManufacturerId() || componentInfo?.name || '') : label;
		return {
			id: component.getState_PrimitiveId(),
			reference: component.getState_Designator() ?? '',
			name,
			value: readTextProperty(properties, ['value', '阻值', '参数', 'comment']) || name,
			manufacturer: component.getState_Manufacturer() ?? '',
		};
	});
}

type RequestInput = Partial<SimulationInput> & { profile?: Profile };
export function simulate(input: RequestInput) {
	const { profile, ...direct } = input;
	const { splDb, ...config } = resolveProfile(direct, profile);
	return prepare(config)(splDb);
}

export function sweep(input: Omit<RequestInput, 'splDb'> & { levels: (number | null)[] }) {
	const { levels, profile, ...args } = input;
	const common = resolveProfile(args, profile);
	if (!Array.isArray(levels) || !levels.length || levels.length > 321)
		throw new Error('levels 需要 1～321 个声级');
	return levels.map(prepare(common));
}

export function sample(input: RequestInput & { sampling?: Sampling }) {
	const { sampling, profile, ...direct } = input;
	return sampleAdc(resolveProfile(direct, profile), sampling);
}

// Authorization lives in the extension instance. A public RPC request cannot grant access.
let grant: { scope: string; deadline: number } | undefined;
let revision = 0;
async function pageScope() {
	const doc = await eda.dmt_SelectControl?.getCurrentDocumentInfo();
	return doc?.documentType === 1 && doc.uuid && doc.parentProjectUuid ? JSON.stringify([doc.parentProjectUuid, doc.uuid]) : '';
}
export async function manageConsent(request: { action: string; scope?: string }) {
	if (request?.action === 'revoke') {
		revision++;
		grant = undefined;
		return { deadline: 0 };
	}
	const token = revision;
	if (request?.action === 'grant') {
		const scope = await pageScope();
		// 嘉立创 4.1.140 对已打开 iframe 的 isIFrameAlreadyExist 可能始终返回 false。
		// 授权只能由面板私有 RPC 或宿主菜单触发，因此以工程、图页和 revision 约束作为有效性判断。
		if (!scope || request.scope !== scope || token !== revision)
			return { deadline: 0 };
		revision++;
		grant = { scope, deadline: Date.now() + 600000 };
	}
	return { deadline: grant && Date.now() < grant.deadline ? grant.deadline : 0 };
}
async function approvedPage() {
	const denial = new Error('AI 读图未授权。请在目标原理图打开 v2.3.2 面板并限时允许读图。');
	const active = grant;
	if (!active || Date.now() >= active.deadline)
		throw denial;
	if (active.scope !== await pageScope() || active !== grant || Date.now() >= active.deadline)
		throw denial;
	return active;
}

async function guarded<T>(read: () => Promise<T>) {
	const active = await approvedPage();
	const data = await read();
	if (await approvedPage() !== active)
		throw new Error('图页已切换，请重新授权');
	return data;
}
export const queryParts = () => guarded(getSchematicComponents);
export const queryNetwork = (input?: Parameters<typeof analyzeSchematic>[0]) => guarded(() => analyzeSchematic(input));

const sampleArgs = '{sensitivityMvPa:5,micSnrDb:70,gainDb:40,maxOutputVrms:1,outputMode:\'single-ended\'';
const registered = new Set<string>();
export function registerNoiseApis(): boolean {
	if (typeof eda.sys_ExternalApi?.register !== 'function')
		return false;
	const entries = [
		['analyzeSchematic', queryNetwork, '分析当前原理图全页网表', '可传入本地型号参数库 library，返回候选路径、部分参数及待确认项', '{}', 'SchematicAnalysis'],
		['getSchematicComponents', queryParts, '只读当前原理图图页器件', '', '', 'SchematicComponent[]'],
		['resistorGain', resistorGain, '计算运放闭环增益幅值', 'rf、rg 填阻值字符串，topology 取 inverting 或 non-inverting', '{rf:\'47kΩ\',rg:\'10kΩ\',topology:\'inverting\'}', 'GainResult'],
		['simulate', simulate, '估算输出电压、含噪示值和过载', 'splDb 为数值或 null 静音，另需 sensitivityMvPa、micSnrDb、gainDb、maxOutputVrms、outputMode，可选 stages、spectrum、weighting、频响、校准和 ADC，详见完整包 AI_API.md', `${sampleArgs},splDb:60}`, 'SimulationResult'],
		['sampleAdc', sample, 'ADC 逐点采样', '支持无外声和单频，选填 sampling', `${sampleArgs.replace('single-ended', 'adc')},splDb:null}`, 'SamplingResult'],
		['sweep', sweep, '批量声级扫描', '与 simulate 相同，用 levels 数组代替 splDb，最多 321 项', `${sampleArgs},levels:[null,0,40,60,94,114]}`, 'SimulationResult[]'],
	] as const;
	for (const [name, fn, title, description, args, type] of entries) {
		if (registered.has(name))
			continue;
		eda.sys_ExternalApi.register('noise2', name, fn, {
			title,
			description: description || title,
			params: args ? [{ name: 'input', type: 'object', description, required: true }] : [],
			returns: { type, description: title },
			example: `await external.noise2.${name}(${args})`,
		});
		registered.add(name);
	}
	return true;
}
