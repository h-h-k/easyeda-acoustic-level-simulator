import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// 使用 Node 内置测试运行器，SDK 未依赖 Vitest。
// eslint-disable-next-line test/no-import-node-test
import nodeTest from 'node:test';
import vm from 'node:vm';
import JSZip from 'jszip';

const base = { splDb: 60, sensitivityMvPa: 5, micSnrDb: 70, gainDb: 40, maxOutputVrms: 1, outputMode: 'single-ended' };
async function loadPackage() {
	const data = await readFile('build/dist/noise-level-simulator_v2.3.2.eext');
	const zip = await JSZip.loadAsync(data, { checkCRC32: true });
	const config = JSON.parse(await zip.file('extension.json').async('string'));
	const api = {};
	const eda = {
		sys_MessageBus: { rpcService(topic, fn) {
			assert.equal(topic, 'noise-panel.consent.v2.3.2');
			this.consent = fn;
		}, rpcServicePublic(topic, fn) {
			assert.equal(topic, 'noise-level-simulator.v2.3.2');
			assert.equal(this.call, undefined);
			this.call = fn;
		} },
		sys_ExternalApi: { register(ns, name, fn, help) {
			assert.equal(ns, 'noise2');
			assert.ok(help.example.includes(name));
			assert.equal(api[name], undefined);
			api[name] = fn;
		} },
		sys_IFrame: { isIFrameAlreadyExist: async () => true, async openIFrame(path) {
			assert.ok(zip.file(path.slice(1)));
			return true;
		} },
	};
	const ctx = vm.createContext({ eda });
	vm.runInContext(await zip.file('dist/index.js').async('string'), ctx);
	const app = ctx.edaEsbuildExportName;
	app.activate();
	await app.openSimulator();
	return { config, api, zip, app, eda };
}

nodeTest('扩展包、菜单、面板和六个接口', async () => {
	const { config, api, zip, app } = await loadPackage();
	assert.match(config.uuid, /^[a-f0-9]{32}$/);
	assert.deepEqual(Object.keys(api).sort(), ['analyzeSchematic', 'getSchematicComponents', 'resistorGain', 'sampleAdc', 'simulate', 'sweep']);
	assert.deepEqual(Object.keys(zip.files).filter(f => !f.endsWith('/')).sort(), ['AI_API.md', 'CHANGELOG.md', 'LICENSE', 'README.md', 'dist/index.js', 'extension.json', 'iframe/index.html', 'images/logo.png']);
	for (const f of ['iframe/index.html', 'AI_API.md', 'build/dist/noise-rpc.js', 'dist/index.js'])
		assert.ok((await readFile(f, 'utf8')).includes(`noise-level-simulator.v${config.version}`));
	for (const menu of Object.values(config.headerMenus))
		assert.equal(app[menu[0].menuItems[0].registerFn], app.openSimulator);
	for (const file of ['dist/index.js', 'iframe/index.html', 'images/logo.png', 'extension.json'])
		assert.deepEqual(await zip.file(file).async('nodebuffer'), await readFile(file));
	assert.ok(!Object.keys(zip.files).some(p => /^(?:src|node_modules|tmp|build|\.git)\//.test(p)));
});
nodeTest('无外声、零声级、单端、差分、ADC、噪声和削顶', async () => {
	const { api } = await loadPackage();
	const [quiet, zero, normal, loud] = api.sweep({ ...base, levels: [null, 0, 60, 114] });
	assert.equal(quiet.estimatedSplDb, 24);
	assert.ok(zero.estimatedSplDb > quiet.estimatedSplDb);
	assert.equal(normal.outputVrms, 0.01);
	assert.equal(loud.estimatedSplDb, null);
	assert.ok(loud.clipped);
	assert.equal(api.simulate({ ...base, outputMode: 'differential' }).outputVrms, 0.02);
	assert.ok(api.simulate({ ...base, opAmpNoiseNv: 100 }).systemFloorDbSpl > 24);
	assert.ok(api.simulate({ ...base, outputMode: 'adc', adcVref: 0.02 }).clipped);
	assert.ok(Math.abs(api.simulate({ ...base, outputMode: 'adc' }).adcRmsCounts - 3.103) < 0.001);
});
nodeTest('拒绝无效参数与错误图页，解析电阻', async () => {
	const { api, eda } = await loadPackage();
	eda.dmt_Project = { getCurrentProjectInfo: async () => ({}) };
	eda.dmt_SelectControl = { getCurrentDocumentInfo: async () => ({ documentType: 3 }) };
	await assert.rejects(api.getSchematicComponents(), /未授权/);
	assert.throws(() => api.simulate({ ...base, splDb: Infinity }));
	assert.throws(() => api.sweep({ ...base, levels: [] }));
	assert.throws(() => api.simulate({ ...base, outputMode: 'adc', adcBits: 2.5 }));
	assert.throws(() => api.resistorGain({ rf: '1k', rg: '0', topology: 'inverting' }));
	assert.equal(api.resistorGain({ rf: '27kΩ', rg: '9k', topology: 'inverting' }).gainLinear, 3);
	assert.equal(api.resistorGain({ rf: '4K7', rg: '100', topology: 'non-inverting' }).gainLinear, 48);
});

nodeTest('跨扩展 RPC 仅允许六项只读操作，并报告参数错误', async () => {
	const { eda } = await loadPackage();
	const call = eda.sys_MessageBus.call;
	assert.equal((await call({ method: 'simulate', input: base })).result.outputVrms, 0.01);
	assert.equal((await call({ method: 'sweep', input: { ...base, levels: [null, 114] } })).result[1].clipped, true);
	assert.equal((await call({ method: 'resistorGain', input: { rf: '27k', rg: '9k', topology: 'inverting' } })).result.gainLinear, 3);
	eda.dmt_Project = { getCurrentProjectInfo: async () => null };
	assert.match((await call({ method: 'getSchematicComponents' })).error, /未授权/);
	assert.equal((await call({ method: 'constructor' })).ok, false);
	assert.equal((await call({ method: 'simulate', input: {} })).ok, false);
});

nodeTest('通用计权、声谱积分、频响表和校准本底', async () => {
	const { api } = await loadPackage();
	const at = data => api.simulate({ ...base, ...data });
	assert.ok(Math.abs(at({ frequencyHz: 100, weighting: 'A' }).responseDb + 19.14) < 0.06);
	assert.ok(Math.abs(at({ frequencyHz: 100, weighting: 'C' }).responseDb + 0.3) < 0.05);
	assert.ok(Math.abs(at({ weighting: 'A', snrWeighting: 'A' }).systemFloorDbSpl - 24) < 1e-8);
	const shaped = { micResponse: [[100, -6], [1000, 0]], frequencyHz: 100 };
	assert.ok(Math.abs(at(shaped).micVrms - 0.0001 * 10 ** -0.3) < 1e-12);
	assert.ok(Math.abs(at(shaped).responseDb + 6) < 1e-9);
	const mixed = at({ ...shaped, spectrum: 'custom', bands: [[100, 54], [1000, 54]] });
	assert.ok(Math.abs(mixed.outputVrms - 0.01 * Math.sqrt((1 + 10 ** -0.6) / 2)) < 1e-9);
	assert.ok(at({ spectrum: 'pink', lowPassHz: 1000 }).outputVrms > at({ spectrum: 'white', lowPassHz: 1000 }).outputVrms);
	const cal = { measuredNoiseMv: 2, referenceMv: 20, referenceSplDb: 60 };
	assert.ok(Math.abs(at(cal).totalVrms - 0.02) < 1e-12);
	assert.equal(at({ ...cal, splDb: null, opAmpNoiseNv: 180 }).totalVrms, 0.002);
	assert.throws(() => at({ ...cal, referenceMv: 1 }));
	assert.throws(() => at({ spectrum: 'custom', bands: [[100, 60], [90, 50]] }));
});
nodeTest('级联、ADC 偏置、过载位置与噪声增益', async () => {
	const { api } = await loadPackage();
	const at = data => api.simulate({ ...base, ...data });
	const r = at({ stages: [{ gainDb: 20 }, { gainDb: -20 }], stageLimitVrms: 0.005 });
	assert.equal(r.limitingNode, '第 1 级');
	assert.equal(r.clipped, true);
	assert.equal(r.estimatedSplDb, null);
	assert.ok(Math.abs(r.outputVrms - 0.01) < 1e-9);
	assert.equal(at({ outputMode: 'adc', adcBiasV: 0.01 }).limitingNode, 'ADC');
	assert.equal(at({ micAopDb: 55 }).limitingNode, '咪头');
	assert.ok(at({ crest: 4 }).clipSplDb < at({}).clipSplDb);
	assert.ok(at({ parallelOhm: 5000 }).noise.electronicsVrms > 0);
	assert.ok(Math.abs(at({ noiseGain: 2, opAmpNoiseNv: 10 }).noise.electronicsVrms - 2e-8 * Math.sqrt(20000)) < 1e-12);
	assert.throws(() => at({ adcBiasV: 3.3, outputMode: 'adc' }));
	assert.throws(() => at({ stages: Array.from({ length: 8 }).fill({ gainDb: 0 }) }));
});
nodeTest('独立于板卡的低频噪声解析积分和源阻抗', async () => {
	const { api } = await loadPackage();
	const at = data => api.simulate({ ...base, gainDb: 0, bandwidthHz: 10000, noiseMinHz: 10, ...data });
	const n = at({ opAmpNoiseNv: 20, flickerHz: 100 });
	assert.ok(Math.abs(n.noise.electronicsVrms / (20e-9 * Math.sqrt(9990 + 100 * Math.log(1000))) - 1) < 1e-10);
	const s = at({ sourceOhm: 2000, currentNoisePa: 3 });
	assert.ok(Math.abs(s.noise.electronicsVrms ** 2 / ((4 * 1.380649e-23 * 298.15 * 2000 + (3e-12 * 2000) ** 2) * 9990) - 1) < 1e-10);
	assert.throws(() => at({ noiseMinHz: 0, opAmpNoiseNv: 1, flickerHz: 50 }));
	assert.throws(() => at({ noiseMinHz: 10000 }));
});

nodeTest('显式导入独立方案与校准，跨请求无状态且拒绝不兼容参数', async () => {
	const { api, eda } = await loadPackage();
	const profile = { version: 2, input: { ...base, gainDb: 20 } };
	const cal = { version: 2, outputMode: 'single-ended', gainDb: 40, calibration: { referenceSplDb: 60, referenceMv: 20, measuredNoiseMv: 2 } };
	assert.equal(api.simulate({ profile }).outputVrms, 0.001);
	assert.equal(api.simulate({ profile, splDb: null }).outputVrms, 0);
	assert.ok(Math.abs(api.simulate({ ...base, profile: cal }).totalVrms - 0.02) < 1e-10);
	assert.equal(api.sweep({ profile, levels: [60, 80] })[1].outputVrms, 0.01);
	assert.equal(api.simulate(base).calibrated, false);
	assert.throws(() => api.simulate({ ...base, profile: { ...cal, gainDb: 20 } }));
	assert.throws(() => api.simulate({ ...base, profile: { ...cal, outputMode: 'adc' } }));
	assert.throws(() => api.simulate({ ...base, profile: { ...cal, calibration: { referenceSplDb: 60 } } }));
	assert.throws(() => api.simulate({ ...base, profile: { ...cal, calibration: { measuredNoiseMv: 1, code: 'x' } } }));
	assert.throws(() => api.simulate({ profile: { version: 1, input: base } }));
	assert.throws(() => api.simulate({ profile, gainDb: 3 }));
	assert.throws(() => api.simulate({ ...base, profile: 'file.json' }));
	const rpc = eda.sys_MessageBus.call;
	assert.equal((await rpc({ method: 'simulate', input: { profile } })).result.gainLinear, 10);
	assert.equal((await rpc({ method: 'getProfile' })).ok, false);
});
nodeTest('原理图查询仅返回指定字段', async () => {
	const { eda, api } = await loadPackage();
	eda.dmt_Project = { getCurrentProjectInfo: async () => ({}) };
	eda.dmt_SelectControl = { getCurrentDocumentInfo: async () => ({ documentType: 1, parentProjectUuid: 'project', uuid: 'page' }) };
	eda.sch_PrimitiveComponent = { getAll: async () => [{
		getState_OtherProperty: () => ({ Value: '4K7', note: 'excluded' }),
		getState_Component: () => ({}),
		getState_Name: () => 'R',
		getState_PrimitiveId: () => 'id',
		getState_Designator: () => 'R1',
		getState_Manufacturer: () => '',
	}] };
	await eda.sys_MessageBus.consent({ action: 'grant', scope: JSON.stringify(['project', 'page']) });
	const [part] = await api.getSchematicComponents();
	assert.deepEqual(Object.keys(part).sort(), ['id', 'manufacturer', 'name', 'reference', 'value']);
	assert.equal(part.value, '4K7');
});
function graph() {
	const components = {};
	function device(ref, model, pins, props = {}) {
		components[ref] = { props: { 'Designator': ref, 'Value': model, 'Manufacturer Part': model, 'privateProperty': 'NEVER_EXPORT', ...props }, pinInfoMap: Object.fromEntries(Object.entries(pins).map(([name, net]) => [name, { name, net }])) };
	}
	device('MK22', 'CAPSULE', { signal: 'start', ref: 'AGND' });
	device('U81', 'LM358BDR', { 'IN1+': 'start', 'IN1-': 'neg', 'OUT1': 'drive' }, { Manufacturer: 'TI' });
	device('R91', '9k', { 1: 'neg', 2: 'drive' });
	device('R92', '1k', { 1: 'neg', 2: 'GND' });
	device('R93', '2k', { 1: 'drive', 2: 'AIN2' });
	device('C71', '10nF', { 1: 'AIN2', 2: 'GND' });
	device('IC77', 'CONVERTER', { AIN2: 'AIN2' });
	return { components, device };
}
function mockDrawing(eda, components) {
	eda.dmt_SelectControl = { getCurrentDocumentInfo: async () => ({ documentType: 1, parentProjectUuid: 'project', uuid: 'pageX' }) };
	eda.sch_ManufactureData = { getNetlistFile: async () => ({ text: async () => JSON.stringify({ components }) }) };
}
nodeTest('网表同相级、末端 RC、ADC 及来源优先级', async () => {
	const { eda, api } = await loadPackage();
	const { components } = graph();
	mockDrawing(eda, components);
	await eda.sys_MessageBus.consent({ action: 'grant', scope: JSON.stringify(['project', 'pageX']) });
	const r = await api.analyzeSchematic();
	assert.equal(r.paths.length, 1);
	const p = r.paths[0];
	assert.equal(p.end, 'AIN2');
	assert.equal(p.input.gainDb, 20);
	assert.equal(p.input.noiseGain, 10);
	assert.equal(p.input.parallelOhm, 900);
	assert.equal(p.input.opAmpNoiseNv, 40);
	assert.equal(p.input.gbwHz, 1.2e6);
	assert.equal(p.input.outputMode, 'adc');
	assert.ok(!p.input.micSnrDb);
	assert.equal(p.input.adcBits, undefined);
	assert.ok(Math.abs(p.input.stages[0].lowPassHz - 7957.747) < 0.01);
	assert.doesNotMatch(JSON.stringify(r), /NEVER_EXPORT/);
	components.U81.props.opAmpNoiseNv = '17';
	const library = { CAPSULE: { sensitivityMvPa: 7, micSnrDb: 68 }, LM358BDR: { opAmpNoiseNv: 3, gbwHz: 4e6 }, CONVERTER: { adcBits: 12, adcVref: 2.5 } };
	const response = await eda.sys_MessageBus.call({ method: 'analyzeSchematic', input: { library } });
	const cfg = response.result.paths[0].input;
	assert.equal(cfg.opAmpNoiseNv, 17);
	assert.equal(cfg.gbwHz, 4e6);
	assert.equal(cfg.adcBits, 12);
	assert.equal(cfg.micSnrDb, 68);
	const test = api.simulate({ ...cfg, splDb: null, maxOutputVrms: 1 });
	assert.ok(test.systemFloorDbSpl > 26);
	assert.equal((await api.analyzeSchematic()).paths[0].input.micSnrDb, undefined);
	await assert.rejects(api.analyzeSchematic({ library: { EXAMPLE: { invalid: 1 } } }));
});
nodeTest('反相、跨级耦合、二阶低通及歧义保护', async () => {
	const { eda, api } = await loadPackage();
	const { components, device } = graph();
	delete components.C71;
	delete components.R93;
	device('IC8', 'AMP', { '-INA': 'back', '+INA': 'tap', 'OUTA': 'bus' });
	components.IC8.pinInfoMap['-INA'].net = 'bus';
	device('R22', '4K7', { 1: 'drive', 2: 'joint' });
	device('R23', '4K7', { 1: 'joint', 2: 'tap' });
	device('C24', '2nF', { 1: 'joint', 2: 'bus' });
	device('C25', '1nF', { 1: 'tap', 2: 'AGND' });
	device('U55', 'A', { 'VIN+': 'AGND', 'VIN-': 'fb', 'VOUT': 'line' });
	device('R11', '22k', { 1: 'fb', 2: 'line' });
	device('R12', '2k', { 1: 'isolated', 2: 'fb' });
	device('C13', '1uF', { 1: 'bus', 2: 'isolated' });
	mockDrawing(eda, components);
	await eda.sys_MessageBus.consent({ action: 'grant', scope: JSON.stringify(['project', 'pageX']) });
	const r = await api.analyzeSchematic();
	assert.equal(r.paths.length, 1);
	const p = r.paths[0];
	assert.equal(p.blocks.length, 3);
	assert.ok(Math.abs(p.gain - 110) < 1e-8);
	assert.ok(Math.abs(p.input.stages[0].lowPassQ - Math.SQRT1_2) < 1e-9);
	assert.ok(Math.abs(p.input.stages[1].highPassHz - 79.577) < 0.001);
	const q = api.simulate({ ...base, frequencyHz: 1000, lowPassHz: 1000, lowPassQ: 0.5 });
	assert.ok(Math.abs(q.signalGain - 50) < 1e-8);
	device('R33', '1k', { 1: 'other', 2: 'fb' });
	const bad = await api.analyzeSchematic();
	assert.ok(bad.warnings.length);
	assert.ok(!bad.paths.some(x => x.end === 'line'));
	let i = 0;
	eda.dmt_SelectControl.getCurrentDocumentInfo = async () => ({ uuid: String(++i), parentProjectUuid: 'project', documentType: 1 });
	await assert.rejects(api.analyzeSchematic(), /切换|未授权/);
});

nodeTest('噪声分解、位数对比与过采样不改变模拟端', async () => {
	const { api } = await loadPackage();
	const a = { ...base, outputMode: 'adc', adcBits: 10, adcVref: 3.3, splDb: null, gainDb: 10, opAmpNoiseNv: 9 };
	const raw = api.simulate(a);
	const d = raw.diagnostics;
	assert.ok(d.lowSignal);
	assert.equal(d.contributions[0].source, 'adc');
	assert.ok(Math.abs(d.contributions.reduce((n, c) => n + c.percent, 0) - 100) < 1e-9);
	assert.equal(d.comparison.find(row => row.bits === 10).floorDb, raw.systemFloorDbSpl);
	const os = api.simulate({ ...a, oversamplingRatio: 4 });
	assert.equal(os.estimatedNoiseOutVrms, raw.estimatedNoiseOutVrms);
	assert.ok(Math.abs(os.systemFloorDbSpl - api.simulate({ ...a, adcBits: 11 }).systemFloorDbSpl) < 1e-10);
	assert.equal(os.clipSplDb, raw.clipSplDb);
	const measured = api.simulate({ ...a, measuredNoiseMv: 1, adcNoiseCounts: 0.12 });
	assert.equal(measured.diagnostics.comparison.length, 0);
	assert.ok(measured.diagnostics.contributions.every(c => ['adc', 'measured'].includes(c.source)));
	assert.equal(measured.diagnostics.lowSignal, false);
	assert.throws(() => api.simulate({ ...a, oversamplingRatio: 1.5 }));
	assert.throws(() => api.simulate({ ...a, digitalLowPassHz: 500 }));
	assert.throws(() => api.simulate({ ...a, digitalLowPassHz: 21000 }));
});

nodeTest('数字带宽积分、通带外信号和模拟过载判断', async () => {
	const { api } = await loadPackage();
	const a = { ...base, outputMode: 'adc', frequencyHz: 8000, bandwidthHz: 20000 };
	const raw = api.simulate(a);
	const input = { ...a, digitalLowPassHz: 5000 };
	const low = api.simulate({ profile: { version: 2, input } });
	assert.equal(low.responseDb, null);
	assert.equal(low.estimatedSplDb, low.systemFloorDbSpl);
	assert.ok(Math.abs(raw.systemFloorDbSpl - low.systemFloorDbSpl - 20 * Math.log10(2)) < 1e-9);
	assert.equal(raw.totalVrms, low.totalVrms);
	assert.equal(low.clipSplDb, raw.clipSplDb);
	const c = api.simulate({ ...input, weighting: 'A', opAmpNoiseNv: 12 });
	assert.ok(Math.abs(c.diagnostics.contributions.reduce((sum, v) => sum + 10 ** (v.equivalentDb / 10), 0) / 10 ** (c.systemFloorDbSpl / 10) - 1) < 1e-10);
	assert.ok(api.simulate({ ...input, splDb: 120 }).clipped);
	const plain = api.simulate(base);
	assert.equal(plain.diagnostics.comparison.length, 0);
	assert.equal(plain.diagnostics.analogFloorDb, plain.systemFloorDbSpl);
});

nodeTest('按图页授权、撤销与跨页拒绝', async () => {
	const { eda, api } = await loadPackage();
	const rpc = eda.sys_MessageBus.call;
	await rpc({ method: 'revokeReadAccess' });
	mockDrawing(eda, graph().components);
	const grant = () => eda.sys_MessageBus.consent({ action: 'grant', scope: JSON.stringify(['project', 'pageX']) });
	let reads = 0;
	const source = eda.sch_ManufactureData.getNetlistFile;
	eda.sch_ManufactureData.getNetlistFile = async (...args) => {
		reads++;
		return source(...args);
	};
	await assert.rejects(api.analyzeSchematic(), /未授权/);
	assert.equal((await rpc({ method: 'grant' })).ok, false);
	assert.equal((await rpc({ method: 'analyzeSchematic', input: { allowed: true } })).ok, false);
	assert.equal(reads, 0);
	await grant();
	const q = await api.analyzeSchematic();
	assert.equal(q.paths[0].recognition.activeStages, 1);
	assert.equal(q.paths[0].recognition.missingCount, q.paths[0].missing.length);
	assert.equal(reads, 1);
	eda.dmt_SelectControl.getCurrentDocumentInfo = async () => ({ parentProjectUuid: 'other', uuid: 'pageX', documentType: 1 });
	await assert.rejects(api.analyzeSchematic(), /未授权/);
	assert.equal(reads, 1);
	mockDrawing(eda, graph().components);
	await grant();
	eda.sch_ManufactureData.getNetlistFile = async () => {
		await rpc({ method: 'revokeReadAccess' });
		return { text: async () => JSON.stringify({ components: graph().components }) };
	};
	await assert.rejects(api.analyzeSchematic(), /未授权/);
	await grant();
	eda.sys_IFrame.isIFrameAlreadyExist = async () => false;
	eda.dmt_Project = { getCurrentProjectInfo: async () => true };
	eda.sch_PrimitiveComponent = { getAll: async () => [] };
	assert.deepEqual(await api.getSchematicComponents(), []);
});

nodeTest('逐点量化无跳码、半码转换、种子与削顶', async () => {
	const { api, eda } = await loadPackage();
	const a = { ...base, gainDb: 0, outputMode: 'adc', splDb: null, measuredNoiseMv: 0.001 };
	const flat = api.sampleAdc(a);
	assert.equal(flat.distinct, 1);
	assert.equal(flat.readingDbZ, null);
	assert.equal(flat.rmsCounts, 0);
	const edge = api.sampleAdc({ ...a, sampling: { offsetCounts: 0.5 } });
	assert.equal(edge.distinct, 2);
	assert.ok(edge.rmsCounts > 0.49 && edge.rmsCounts <= 0.501);
	assert.equal(edge.trace.length, 128);
	assert.equal(edge.bins.reduce((n, x) => n + x, 0), 4096);
	assert.deepEqual(api.sampleAdc({ ...a, sampling: { offsetCounts: 0.5 } }).trace, edge.trace);
	const wave = api.sampleAdc({ ...base, outputMode: 'adc', adcBits: 16, sampling: { sampleCount: 4800 } });
	assert.ok(Math.abs(wave.readingDbZ - 60) < 0.05);
	assert.ok(api.sampleAdc({ ...a, splDb: 155 }).clipped);
	assert.throws(() => api.sampleAdc({ ...a, sampling: { sampleCount: 1000000 } }));
	assert.throws(() => api.sampleAdc({ ...a, splDb: 70, frequencyHz: 24000 }));
	assert.throws(() => api.sampleAdc(base));
	const request = JSON.parse(await readFile('ai/sampling.json', 'utf8'));
	const reply = await eda.sys_MessageBus.call(request);
	assert.ok(reply.ok);
	assert.equal(reply.result.sampleCount, 4096);
});
