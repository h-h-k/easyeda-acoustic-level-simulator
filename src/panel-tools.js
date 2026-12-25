import { sampleAdc } from './sampling';
import { prepare } from './universal';

const $ = id => document.getElementById(id);
function text(id, value) {
	$(id).textContent = value;
}
const examples = [
	{ gainDb: 20, noiseGain: 10, parallelOhm: 900, outputMode: 'single-ended' },
	{ gainDb: 14, noiseGain: 6, parallelOhm: 1800, outputMode: 'differential' },
	{ gainDb: 20, noiseGain: 10, parallelOhm: 900, outputMode: 'adc', adcBits: 10, adcVref: 3.3, stages: [{ gainDb: 14, noiseGain: 6, parallelOhm: 2000, lowPassHz: 9000, opAmpNoiseNv: 10 }] },
];
function permission() {
	let deadline = 0;
	let timer;
	let revision = 0;
	const bus = () => globalThis.eda?.sys_MessageBus;
	const control = async (action, scope) => {
		if (!bus())
			throw new Error('请在嘉立创中打开模拟器。');
		if (action === 'grant')
			return bus().rpcCall('noise-panel.consent.v2.3.2', { action, scope }, 2500);
		const reply = await bus().rpcCallPublic('noise-level-simulator.v2.3.2', { method: action === 'status' ? 'readAccessStatus' : 'revokeReadAccess' }, 2500);
		if (!reply?.ok)
			throw new Error('未收到扩展确认');
		return reply.result;
	};
	const display = (until) => {
		clearTimeout(timer);
		deadline = until > Date.now() ? until : 0;
		$('grant').setAttribute('aria-pressed', String(!!deadline));
		text('grant', deadline ? '立即关闭' : '允许 10 分钟');
		text('grantTitle', deadline ? 'AI 读图 · 限时开启' : 'AI 读图 · 已关闭');
		text('grantStatus', deadline ? `仅授权原图页，${new Date(deadline).toLocaleTimeString()} 到期。收起面板期间仍有效。` : '手动读图和纯计算无需授权。');
		if (deadline)
			timer = setTimeout(() => display(0), deadline - Date.now());
	};
	const sync = async (action) => {
		const token = ++revision;
		$('grant').disabled = true;
		try {
			let scope;
			if (action === 'grant') {
				const doc = await globalThis.eda?.dmt_SelectControl?.getCurrentDocumentInfo();
				if (token !== revision)
					return;
				if (!doc?.parentProjectUuid || !doc.uuid || doc.documentType !== 1) {
					text('grantStatus', '请先在嘉立创中激活目标原理图图页。');
					return;
				}
				scope = JSON.stringify([doc.parentProjectUuid, doc.uuid]);
			}
			const reply = await control(action, scope);
			if (token !== revision)
				return;
			if (!Number.isFinite(reply?.deadline) || (action === 'grant' && reply.deadline <= Date.now()))
				throw new Error('授权未生效');
			display(reply.deadline);
		}
		catch {
			if (token === revision) {
				text('grantTitle', 'AI 读图 · 待核实');
				text('grantStatus', '未收到扩展确认。请用原理图菜单「声级模拟器」允许或关闭 AI 读图，再刷新状态。');
			}
		}
		finally {
			if (token === revision)
				$('grant').disabled = false;
		}
	};
	$('grant').onclick = () => sync(deadline ? 'revoke' : 'grant');
	$('syncGrant').onclick = () => sync('status');
	window.addEventListener('pagehide', () => {
		if (bus())
			void control('revoke').catch(() => {});
	});
	if (bus())
		void sync('status');
	return () => {
		if (bus())
			void sync('revoke');
		else display(0);
	};
}

async function save(name, contents, mime) {
	const blob = new Blob([contents], { type: mime });
	if (globalThis.eda?.sys_FileSystem?.saveFile) {
		await globalThis.eda.sys_FileSystem.saveFile(blob, name);
		return;
	}
	const link = document.createElement('a');
	link.href = URL.createObjectURL(blob);
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}

export function panelTools(current, load) {
	const revoke = permission();
	let seed = 17;
	let sampled;
	const clear = () => {
		sampled = undefined;
		text('sampleMsg', '');
		text('sampleHint', '');
		$('hist').replaceChildren();
		$('reportText').hidden = true;
		$('reportText').value = '';
		text('exportNote', '导出包含计算参数，请妥善保管。');
	};
	$('useExample').onclick = () => {
		const example = examples[$('example').selectedIndex];
		if (example) {
			revoke();
			load({ sensitivityMvPa: 8, micSnrDb: 68, opAmpNoiseNv: 8, maxOutputVrms: 1, splDb: 60, ...example });
		}
	};
	const run = () => {
		clear();
		try {
			if (!current())
				throw new Error('请先修正面板参数');
			const options = { seed, sampleRateHz: $('rate').valueAsNumber, sampleCount: $('samples').valueAsNumber, offsetCounts: $('offset').valueAsNumber, transitionNoiseCounts: $('jitter').valueAsNumber };
			const r = sampleAdc(current(), options);
			sampled = r;
			const value = r.clipped ? '可能过载' : r.readingDbZ === null ? '窗口内无跳码，无法推断声级' : `${r.readingDbZ.toFixed(2)} dBZ`;
			text('sampleMsg', `${value} · ${r.rmsCounts.toPrecision(4)} 码 RMS · ${r.distinct} 个不同码 · ${r.railHits} 个端点样本`);
			const peak = Math.max(...r.bins);
			for (const count of r.bins) {
				const bar = document.createElement('i');
				bar.style.height = `${100 * count / peak}%`;
				bar.title = `${count} 点`;
				$('hist').append(bar);
			}
			text('sampleHint', `码值 ${r.min}～${r.max} · ${r.bins.length} 组 · 种子 ${seed}。可比较偏移 0 和 0.5 码。无跳码不代表零底噪。`);
		}
		catch (error) {
			text('sampleMsg', error.message);
		}
	};
	$('sampleNow').onclick = run;
	$('sampleAgain').onclick = () => {
		seed = seed % 2147483646 + 1;
		run();
	};
	for (const id of ['saveCsv', 'saveReport', 'copyReport']) {
		$(id).onclick = async () => {
			try {
				const input = current();
				if (!input)
					throw new Error('请先修正面板参数');
				const calc = prepare(input);
				if (id === 'saveCsv') {
					const rows = [`输入 dB SPL,示值 dB${input.weighting},系统底噪 dB${input.weighting},线性需求 Vrms,预计削顶`];
					for (const level of [null, ...Array.from({ length: 141 }, (_, i) => i)]) {
						const r = calc(level);
						rows.push([level ?? '无外声', r.estimatedSplDb ?? '', r.systemFloorDbSpl, r.outputVrms, r.clipped ? '是' : '否'].join(','));
					}
					await save('noise-sweep.csv', `\uFEFF${rows.join('\r\n')}`, 'text/csv;charset=utf-8');
				}
				else {
					const json = JSON.stringify({ version: '2.3.2', status: $('quality').textContent, result: calc(input.splDb), sampled }, null, 2);
					if (id === 'copyReport') {
						$('reportText').hidden = false;
						$('reportText').value = json;
						$('reportText').select();
						text('exportNote', '结果已选中，复制前请核对参数和输出网络名称。');
						return;
					}
					await save('noise-result.json', json, 'application/json');
				}
				text('exportNote', '已请求保存。请检查下载位置。');
			}
			catch (error) {
				text('exportNote', error.message);
			}
		};
	}
	return { clear, reset: () => {
		revoke();
		clear();
		seed = 17;
		for (const id of ['rate', 'samples', 'offset', 'jitter'])
			$(id).value = $(id).defaultValue;
	} };
}
