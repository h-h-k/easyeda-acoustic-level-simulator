import { analyzeSchematic, getSchematicComponents, resistorGain } from './noise-api';
import { panelTools } from './panel-tools';
import { resolveProfile } from './profile';
import { prepare } from './universal';

const $ = id => document.getElementById(id);
function show(id, v) {
	$(id).textContent = v;
}
const num = id => $(id).valueAsNumber;
const opt = id => $(id).value === '' ? undefined : num(id);
const refs = new Map();
let silent = false;
let currentInput;
let features;
const fmt = x => x == null ? '—' : Number(x.toPrecision(4)).toString();
const metrics = ['reading', 'output', 'floor', 'mic', 'extra', 'margin'];
let pageToken = 0;
let analysis;
let applied;
let editedChain = false;
let origin = '演示';
const supplied = new Map();
const required = { sensitivity: '灵敏度', snr: 'SNR', bits: 'ADC 位数', vref: '参考电压', maxOutput: '摆幅' };
const libraryInput = $('library');
const fields = Array.from(document.querySelectorAll('#params input[id],#params select[id],#bands,#response,#spl'));
const mapping = {
	sensitivityMvPa: 'sensitivity',
	micSnrDb: 'snr',
	gainDb: 'gain',
	parallelOhm: 'req',
	noiseGain: 'ng',
	maxOutputVrms: 'maxOutput',
	opAmpNoiseNv: 'en',
	bandwidthHz: 'bw',
	outputMode: 'outputMode',
	adcBits: 'bits',
	adcVref: 'vref',
	adcBiasV: 'bias',
	adcNoiseCounts: 'counts',
	oversamplingRatio: 'osr',
	digitalLowPassHz: 'digitalLp',
	temperatureC: 'temp',
	sourceOhm: 'rs',
	flickerHz: 'flicker',
	noiseMinHz: 'noiseMin',
	currentNoisePa: 'current',
	highPassHz: 'hp',
	lowPassHz: 'lp',
	lowPassQ: 'q',
	spectrum: 'spectrum',
	weighting: 'weighting',
	snrWeighting: 'snrWeight',
	crest: 'crest',
	frequencyHz: 'frequency',
	minHz: 'minHz',
	maxHz: 'maxHz',
	micAopDb: 'aop',
	stageLimitVrms: 'stageLimit',
	measuredNoiseMv: 'blank',
	referenceSplDb: 'refSpl',
	referenceMv: 'refMv',
};
const stageFields = [
	['gainDb', '增益 · dB', 0],
	['opAmpNoiseNv', '电压噪声 · nV/√Hz', 0],
	['highPassHz', '高通 · Hz', 0],
	['lowPassHz', '低通 · Hz', 0],
	['lowPassQ', '二阶低通 Q', ''],
	['gbwHz', '带宽积 · Hz', 0],
	['stageLimitVrms', '级上限 · Vrms', ''],
	['noiseGain', '噪声增益 · 倍', ''],
	['parallelOhm', 'Rf ∥ Rg · Ω', 0],
	['currentNoisePa', '电流噪声 · pA/√Hz', 0],
	['sourceOhm', '同相端源电阻 · Ω', 0],
	['flickerHz', '电压 1/f 拐点 · Hz', 0],
];
function stages() {
	return Array.from($('stages').children, row => Object.fromEntries(Array.from(row.querySelectorAll('input[data-field]')).filter(v => v.value !== '').map(v => [v.dataset.field, v.valueAsNumber])));
}
function addStage(values = {}) {
	if ($('stages').childElementCount >= 7)
		return;
	const row = document.createElement('div');
	const grid = document.createElement('div');
	grid.className = 'grid';
	for (const [k, title, v] of stageFields) {
		const label = document.createElement('label');
		label.textContent = title;
		const el = document.createElement('input');
		el.type = 'number';
		el.step = 'any';
		el.dataset.field = k;
		el.value = values[k] ?? v;
		el.placeholder = '可选';
		label.append(el);
		grid.append(label);
	}
	const remove = document.createElement('button');
	remove.textContent = '移除此级';
	remove.onclick = () => {
		editedChain = true;
		row.remove();
		clearCal();
		refresh();
	};
	const helper = document.createElement('details');
	helper.innerHTML = '<summary>用电阻计算本级参数</summary><select aria-label="本级接法"><option value="non-inverting">同相放大</option><option value="inverting">反相放大</option></select><div class="grid"><label>Rf 位号或阻值<input list="refs"></label><label>Rg 位号或阻值<input list="refs"></label></div><button>填入本级</button><p class="hint">一次填入增益、噪声增益和并联阻值。换图后请重新选择。</p>';
	const [rf, rg] = helper.querySelectorAll('input');
	helper.querySelector('button').onclick = () => {
		const note = helper.querySelector('p');
		try {
			editedChain = true;
			const gain = fromPair(rf.value.trim(), rg.value.trim(), helper.querySelector('select').value);
			const values = { gainDb: gain.gainDb, noiseGain: gain.noiseGain, parallelOhm: gain.rfOhm * gain.rgOhm / (gain.rfOhm + gain.rgOhm) };
			for (const el of grid.querySelectorAll('input')) {
				if (el.dataset.field in values)
					el.value = values[el.dataset.field];
			}
			clearCal();
			note.textContent = `已填入 ${fmt(gain.gainLinear)} 倍，修改电阻后需再次填入。`;
			refresh();
		}
		catch (error) {
			note.textContent = error.message;
		}
	};
	row.append(document.createElement('strong'), grid, remove, helper);
	$('stages').append(row);
	renumber();
}
function renumber() {
	show('firstStage', applied ? `第 1 级 · ${applied.blocks[0].label} ${applied.blocks[0].model}` : '');
	Array.from($('stages').children).forEach((row, i) => {
		row.querySelector('button').textContent = `移除第 ${i + 2} 级`;
		row.querySelector('strong').textContent = `第 ${i + 2} 级${row.dataset.caption || ''}`;
	});
	$('add').disabled = $('stages').childElementCount >= 7;
}
function clearCal() {
	for (const id of ['refSpl', 'refMv', 'blank']) $(id).value = '';
}
function rows(id) {
	return $(id).value.trim().split(/\n/).map(line => line.trim().split(/\s*[,，]\s*|\s+/).map(v => v === '' ? Number.NaN : Number(v)));
}
$('bandTotal').onclick = () => {
	const levels = rows('bands');
	if (levels.some(pair => pair.length !== 2 || !pair.every(Number.isFinite)))
		return show('message', '请先填入各带频率与声级。');
	const total = 10 * Math.log10(levels.reduce((p, [, v]) => p + 10 ** (v / 10), 0));
	if (total < 0 || total > 140)
		return show('message', '各带声级合计超出滑块的 0～140 dB 范围。');
	setLevel(total.toFixed(1));
};
function fromPair(rf, rg, topology) {
	if (refs.has(rf) && rf === rg)
		throw new Error('Rf 和 Rg 请选择不同的电阻');
	return resistorGain({ rf: refs.get(rf) ?? rf, rg: refs.get(rg) ?? rg, topology });
}
function readInput() {
	const splDb = silent ? null : num('spl');
	const topology = $('topology').value;
	const mapped = topology !== 'manual';
	const mode = $('outputMode').value;
	const tone = $('spectrum').value === 'tone';
	const custom = $('spectrum').value === 'custom';
	$('band').hidden = tone || custom;
	$('customBand').hidden = !custom;
	$('toneLabel').hidden = !tone;
	$('resistors').hidden = !mapped;
	$('gain').readOnly = mapped;
	$('adc').hidden = mode !== 'adc';
	show('modeHint', mode === 'adc' ? '以偏置到最近电源轨的距离限制交流峰值。' : mode === 'differential' ? '增益按单臂填写，两臂等幅反相。上限按差分值填写。' : '线性上限填正弦交流有效值。峰值系数会影响可用余量。');
	show('gainInfo', '');
	let gainDb = num('gain');
	$('resLabel').hidden = mapped;
	$('noiseLabel').hidden = mapped;
	let feedback = { parallelOhm: num('req'), noiseGain: opt('ng') };
	if (mapped) {
		$('gain').value = '';
		const rf = $('rf').value.trim();
		const rg = $('rg').value.trim();
		const gain = fromPair(rf, rg, topology);
		gainDb = gain.gainDb;
		feedback = { noiseGain: gain.noiseGain, parallelOhm: gain.rfOhm * gain.rgOhm / (gain.rfOhm + gain.rgOhm) };
		$('gain').value = gainDb.toFixed(3);
		show('gainInfo', `Rf ${fmt(gain.rfOhm)} Ω · Rg ${fmt(gain.rgOhm)} Ω · ${fmt(gain.gainLinear)} 倍`);
	}
	return { splDb, sensitivityMvPa: $('units').value === 'mV/Pa' ? num('sensitivity') : 1000 * 10 ** (num('sensitivity') / 20), micSnrDb: num('snr'), gainDb, ...feedback, maxOutputVrms: num('maxOutput'), opAmpNoiseNv: num('en'), bandwidthHz: num('bw'), outputMode: mode, ...(mode === 'adc' ? { adcBits: num('bits'), adcVref: num('vref'), adcBiasV: opt('bias'), adcNoiseCounts: opt('counts'), oversamplingRatio: num('osr'), digitalLowPassHz: opt('digitalLp') } : {}), temperatureC: num('temp'), sourceOhm: num('rs'), flickerHz: num('flicker'), noiseMinHz: opt('noiseMin'), currentNoisePa: num('current'), highPassHz: num('hp'), lowPassHz: num('lp'), lowPassQ: opt('q'), gbwHz: num('gbw') * 1e6, spectrum: $('spectrum').value, weighting: $('weighting').value, snrWeighting: $('snrWeight').value, crest: opt('crest'), ...(tone ? { frequencyHz: num('frequency') } : custom ? { bands: rows('bands') } : { minHz: num('minHz'), maxHz: num('maxHz') }), micResponse: $('response').value.trim() ? rows('response') : undefined, micAopDb: opt('aop'), stageLimitVrms: opt('stageLimit'), measuredNoiseMv: opt('blank'), referenceSplDb: opt('refSpl'), referenceMv: opt('refMv'), stages: stages() };
}
let lastKey = '';
let curve = [];
function plot(input, r, calc) {
	const x = v => 42 + v * 3.6;
	const y = v => 172 - Math.max(0, Math.min(140, v)) * 1.1;
	const key = JSON.stringify({ ...input, splDb: undefined });
	if (key !== lastKey) {
		curve = Array.from({ length: 141 }, (_, i) => {
			const p = calc(i);
			return p.estimatedSplDb;
		});
		lastKey = key;
	}
	const cut = curve.findIndex(v => v === null);
	let svg = '<g font-size="11" fill="#536279" font-family="Segoe UI,Microsoft YaHei">';
	if (cut >= 0)
		svg += `<rect x="${x(cut)}" y="18" width="${546 - x(cut)}" height="154" fill="#fff1e3"/>`;
	for (let v = 0; v <= 140; v += 20) {
		svg += `<path d="M42 ${y(v)}H546 M${x(v)} 18V172" stroke="#dce2eb"/><text x="34" y="${y(v) + 4}" text-anchor="end">${v}</text><text x="${x(v)}" y="190" text-anchor="middle">${v}</text>`;
	}
	svg += '<text x="4" y="10">示值 / dB</text><text x="546" y="10" text-anchor="end">输入 / dB SPL</text><path d="M42 172L546 18" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="5 4"/>';
	const line = curve.map((v, i) => v === null ? '' : `${curve[i - 1] == null ? 'M' : 'L'}${x(i)} ${y(v)}`).join(' ');
	svg += `<path d="${line}" fill="none" stroke="#1d58c5" stroke-width="3"/>`;
	if (input.splDb !== null) {
		const px = x(input.splDb);
		svg += `<path d="M${px} 18V172" stroke="${r.clipped ? '#bf6329' : '#1d58c5'}" stroke-dasharray="3 3"/>`;
		if (!r.clipped)
			svg += `<circle cx="${px}" cy="${y(r.estimatedSplDb)}" r="5" fill="#1d58c5" stroke="white" stroke-width="2"/>`;
	}
	$('plot').innerHTML = `${svg}</g>`;
}
function explainNoise(input, result) {
	const d = result.diagnostics;
	const names = { mic: '咪头', electronics: '模拟电路', measured: '实测模拟端', adc: 'ADC' };
	const unit = `dB${input.weighting}`;
	const top = d.contributions[0];
	const prefix = input.digitalLowPassHz ? '通带内模拟本底' : '模拟端底噪';
	show('diagnosis', `${prefix} ${d.analogFloorDb.toFixed(2)} ${unit} · ${names[top.source]} 占噪声功率 ${top.percent.toFixed(1)}%`);
	budget(d.contributions.map(c => [`${names[c.source]} · ${c.percent.toFixed(1)}%`, `${fmt(c.vrms * 1e6)} µVrms`, c.vrms]));
	const adc = input.outputMode === 'adc';
	const alert = d.lowSignal ? `模拟本底仅 ${fmt(d.analogInputLsb)} LSB，低于半码。理想量化模型可能失准，请用实测噪声复核。` : '';
	show('samplingAlert', alert);
	$('precision').replaceChildren();
	for (const item of d.comparison) {
		const card = document.createElement('span');
		const value = document.createElement('b');
		card.className = item.bits === input.adcBits ? 'active' : '';
		value.textContent = item.floorDb.toFixed(2);
		card.append(`${item.bits} 位${item.lowSignal ? ' *' : ''}`, value);
		$('precision').append(card);
	}
	const hint = d.comparison.length ? `各位数的系统底噪（${unit}），* 表示模拟本底低于半码。` : '已使用手填 ADC 噪声，暂停理想位数对比。';
	show('precisionNote', adc ? `${hint}过采样 ×${d.oversamplingRatio}${d.digitalLowPassHz ? ` · 数字低通 ${d.digitalLowPassHz} Hz` : ''}` : '');
}
function budget(items) {
	$('budget').replaceChildren();
	const total = items.reduce((t, [, , val]) => t + val ** 2, 0);
	for (const [name, text, val] of items) {
		const div = document.createElement('div');
		const b = document.createElement('b');
		b.textContent = text;
		div.append(name, b);
		if (total > 0) {
			const bar = document.createElement('i');
			const width = document.createElement('em');
			width.style.width = `${100 * val ** 2 / total}%`;
			bar.append(width);
			div.append(bar);
		}
		$('budget').append(div);
	}
}
function refresh() {
	features.clear();
	$('samplePane').hidden = $('outputMode').value !== 'adc';
	renumber();
	show('splValue', silent ? '无外声' : num('spl'));
	$('splUnit').hidden = silent;
	$('spl').style.opacity = silent ? 0.45 : 1;
	document.querySelectorAll('[data-spl]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.spl === (silent ? 'off' : $('spl').value))));
	const adc = $('outputMode').value === 'adc';
	show('readLabel', `含噪示值 · dB${$('weighting').value}`);
	show('floorLabel', `等效底噪 · dB${$('weighting').value}`);
	show('micLabel', '咪头信号 · mVrms');
	show('marginLabel', '输出余量 · dB');
	show('extraTitle', adc ? 'ADC 信号 · 码 RMS' : '信号峰峰值 · Vpp');
	show('caption', '点击曲线设置输入。虚线为理想响应，橙色表示过载。噪声条按当前计权和数字滤波后的功率占比绘制。');
	try {
		const input = readInput();
		const calc = prepare(input);
		const r = calc(input.splDb);
		show('output', fmt(r.outputVrms));
		show('reading', r.clipped ? '超量程' : r.estimatedSplDb.toFixed(2));
		provenance(input, r);
		show('mic', fmt(r.micVrms * 1000));
		show('margin', r.headroomDb.toFixed(2));
		show('extra', fmt(adc ? (r.clipped ? null : r.outputVrms * 2 ** input.adcBits / input.adcVref) : r.outputVpp));
		show('state', r.clipped ? '预计削顶' : silent ? '仅底噪' : r.belowFloor ? '底噪主导' : '线性范围内');
		$('state').className = r.clipped || r.belowFloor ? 'warn' : '';
		show('message', `${r.clipped ? '电压仅为需求值。' : `总输出 ${fmt(1000 * r.totalVrms)} mVrms。`}${r.limitingNode}先受限，${r.clipSplDb === null ? '本底已达上限' : `约 ${r.clipSplDb.toFixed(1)} dB SPL 过载`}。`);
		explainNoise(input, r);
		show('details', `${r.calibrated ? '实测反推' : '灵敏度'} ${fmt(r.effectiveMvPa)} mV/Pa · 信号增益 ${fmt(r.signalGain)} 倍 · 计权响应 ${r.responseDb === null ? '通带外' : `${r.responseDb.toFixed(2)} dB`}`);
		show('notes', r.warnings.filter(w => !w.startsWith('模拟本底低于') && !passive(Number(w.match(/^第 (\d+) 级运放/)?.[1]) - 1)).join(' '));
		$('checks').hidden = !$('notes').textContent;
		currentInput = input;
		if ($('api').textContent)
			show('api', '');
		plot(input, r, calc);
	}
	catch (e) {
		[...metrics, 'diagnosis', 'precision', 'precisionNote', 'samplingAlert', 'budget', 'details', 'notes', 'plot'].forEach(id => show(id, ''));
		$('checks').hidden = true;
		show('quality', '请检查参数');
		show('explain', '');
		show('state', '参数有误');
		$('state').className = 'warn';
		show('message', e.message);
		currentInput = undefined;
		show('api', '请先检查参数。');
	}
}
function setLevel(spl) {
	silent = spl === 'off';
	if (!silent)
		$('spl').value = spl;
	refresh();
}
function chooseRole(id, ref) {
	editedChain = true;
	clearCal();
	if ($('topology').value === 'manual')
		$('topology').value = 'non-inverting';
	$(id).value = ref;
	refresh();
}
function populate(parts) {
	for (const id of ['rf', 'rg']) {
		if (refs.has($(id).value))
			$(id).value = refs.get($(id).value);
	}
	for (const el of document.querySelectorAll('#stages details input'))
		el.value = '';
	refs.clear();
	$('refs').replaceChildren();
	$('parts').replaceChildren();
	const counts = new Map();
	for (const p of parts)counts.set(p.reference, (counts.get(p.reference) || 0) + 1);
	for (const p of parts) {
		const row = document.createElement('div');
		row.textContent = [p.reference, p.value, p.name !== p.value ? p.name : ''].join('  ');
		$('parts').append(row);
		if (!/^R(?:\d|[A-Z_\-].*\d)/i.test(p.reference) || counts.get(p.reference) !== 1)
			continue;
		try {
			resistorGain({ rf: p.value, rg: '1', topology: 'inverting' });
		}
		catch {
			continue;
		}
		refs.set(p.reference, p.value);
		$('refs').append(new Option(p.value, p.reference));
		for (const id of ['rf', 'rg']) {
			const b = document.createElement('button');
			b.textContent = id === 'rf' ? '作 Rf' : '作 Rg';
			b.onclick = () => chooseRole(id, p.reference);
			row.append(' ', b);
		}
	}
	$('partsArea').hidden = false;
	$('partsArea').open = true;
	show('count', `${parts.length} 个器件 · ${refs.size} 个可选电阻`);
	show('source', '仅本页。按 Value 取值，选择 Rf、Rg 后请核对放大方式。换图页后请重新读取。');
	refresh();
}
function passive(i) {
	return i > 0 && $('stages').children[i - 1]?.dataset.passive === 'true';
}
function provenance(input, r) {
	const missing = [];
	const need = (id) => {
		if (!supplied.has(id))
			missing.push(required[id]);
	};
	if (!r.calibrated)
		need('sensitivity');
	if (input.measuredNoiseMv === undefined) {
		need('snr');
		const absent = [input, ...input.stages].flatMap((s, i) => s.opAmpNoiseNv || passive(i) ? [] : [i + 1]);
		if (absent.length)
			missing.push(`第 ${absent.join('/')} 级运放噪声`);
	}
	if (input.outputMode === 'adc') {
		need('bits');
		need('vref');
	}
	const incomplete = missing.length > 0;
	need('maxOutput');
	const pending = !!analysis && !applied && analysis.paths.length > 0;
	const condition = pending ? '尚未应用路径' : applied && analysis?.paths[Number($('route').value)] !== applied ? `当前 ${applied.end} · 新选择尚未应用` : applied ? applied.end + (editedChain ? ' · 已手改' : ' · 网表推算') : origin;
	const defaultMic = !supplied.has('snr') && input.measuredNoiseMv === undefined;
	const onlyMic = input.weighting === 'Z' && input.snrWeighting === 'Z' && Math.abs(r.systemFloorDbSpl - r.noiseFloorDbSpl) < 0.005 && input.measuredNoiseMv === undefined && r.noise.electronicsVrms === 0 && r.noise.adcVrms === 0;
	show('floorLabel', `${pending ? '原参数底噪' : incomplete ? '底噪估算' : '等效底噪'} · dB${input.weighting}`);
	show('floor', r.systemFloorDbSpl.toFixed(2));
	const status = $('confidence');
	status.className = missing.length || pending ? 'pending' : '';
	show('quality', `${condition + (!applied && analysis && !analysis.paths.length ? ' · 未识别路径' : '')} · ${missing.length ? `待核对 ${missing.join('、')}` : '请核对工作条件'}`);
	show('explain', pending ? '当前数值沿用原参数。请在信号链中选定输出并应用。' : onlyMic ? `仅含咪头假设值，94 − ${input.micSnrDb} = ${fmt(94 - input.micSnrDb)} dB。未计入放大器与 ADC 噪声。` : (incomplete ? '参数不完整，结果仅供比较。' : '') + (defaultMic ? '咪头信噪比使用演示值。' : '') + (input.measuredNoiseMv !== undefined ? '已用实测本底替代理论模拟噪声。' : '') + (input.outputMode === 'adc' && input.adcNoiseCounts === undefined ? 'ADC 按理想量化噪声估计。' : ''));
	for (const id of Object.keys(required)) {
		const tag = $(`tag-${id}`);
		tag.textContent = supplied.get(id) || '默认';
		tag.dataset.set = String(supplied.has(id));
	}
}
function previewPath() {
	const path = analysis?.paths[Number($('route').value)];
	$('applyRoute').disabled = !path;
	$('pathDetails').replaceChildren();
	if (!path)
		return;
	const add = (line, style = '') => {
		const el = document.createElement('div');
		el.textContent = line;
		el.className = style;
		$('pathDetails').append(el);
	};
	const active = path.blocks.filter(b => b.kind !== 'RC 低通');
	const known = active.filter(b => b.params.opAmpNoiseNv).length;
	const mic = path.microphone ? '已识别咪头' : '输入待核对';
	show('routeStatus', `${mic} · 图纸或库提供 ${known}/${active.length} 级运放噪声 · 初始缺 ${path.missing.length} 项`);
	add([path.microphone || '起点待确认', path.start, '→', path.end, path.adcCandidate ? '· ADC 候选' : '· 单端候选'].join(' '), 'pathHead');
	if (path.receiver)
		add(`接收端 ${path.receiver} ${path.receiverSource}`);
	if (path.micSource)
		add(path.micSource, 'spec');
	for (const [i, b] of path.blocks.entries()) {
		const p = b.params;
		add(`${i + 1}  ${b.label} ${b.kind} ×${fmt(10 ** (p.gainDb / 20))} → ${b.end}`, 'step');
		add([b.model, b.parts.join(' / '), p.highPassHz ? `高通 ${fmt(p.highPassHz)} Hz` : '', p.lowPassHz ? `低通 ${fmt(p.lowPassHz)} Hz` : '', p.lowPassQ ? `Q ${fmt(p.lowPassQ)}` : ''].filter(Boolean).join(' · '));
		if (b.source)
			add(b.source, 'spec');
	}
}
// Keep only explicit overrides in memory, scoped to the actual block, not its position.
const overrides = new Map();
let sheetKey;
const editable = { opAmpNoiseNv: 'en', currentNoisePa: 'current', flickerHz: 'flicker', gbwHz: 'gbw', stageLimitVrms: 'stageLimit', sourceOhm: 'rs' };
function blockKey(b) {
	return JSON.stringify([sheetKey, b.label, b.model, b.kind, b.start, b.end, b.parts]);
}
function rememberStage(el) {
	if (!applied)
		return;
	const key = el.dataset.field;
	const field = key || Object.keys(editable).find(k => editable[k] === el.id);
	if (!Object.hasOwn(editable, field))
		return;
	const id = key ? el.closest('#stages > div')?.dataset.identity : blockKey(applied.blocks[0]);
	if (!id)
		return;
	const values = overrides.get(id) ?? {};
	if (el.value === '')
		delete values[field];
	else if (Number.isFinite(el.valueAsNumber))
		values[field] = el.id === 'gbw' ? el.valueAsNumber * 1e6 : el.valueAsNumber;
	overrides.set(id, values);
}
function applyRoute() {
	const path = analysis?.paths[Number($('route').value)];
	if (!path)
		return;
	const edits = path.blocks.map(b => overrides.get(blockKey(b)) ?? {});
	const restored = edits.reduce((n, edit) => n + Object.keys(edit).length, 0);
	const input = { ...path.input, ...edits[0], stages: path.input.stages.map((stage, i) => ({ ...stage, ...edits[i + 1] })) };
	try {
		prepare({ ...input, micSnrDb: input.micSnrDb ?? 70, sensitivityMvPa: input.sensitivityMvPa ?? 5, maxOutputVrms: 1 })(60);
	}
	catch (e) {
		show('actionNote', `无法应用，保留当前参数。${e.message}`);
		return;
	}
	const keep = {};
	const saved = new Map();
	for (const [id, kind] of supplied) {
		if (kind === '手填' && id in required) {
			keep[id] = $(id).value;
			saved.set(id, kind);
		}
	}
	const unit = $('units').value;
	const prior = Object.fromEntries(['spl', 'spectrum', 'frequency', 'minHz', 'maxHz', 'bands', 'crest', 'weighting', 'snrWeight', 'bw', 'noiseMin', 'temp', 'osr', 'digitalLp', 'counts', 'bias'].map(id => [id, $(id).value]));
	const isSilent = silent;
	defaults();
	supplied.clear();
	for (const [key, id] of Object.entries(mapping)) {
		if (input[key] === undefined)
			continue;
		$(id).value = input[key];
		if (id in required) {
			const source = id === 'snr' || id === 'sensitivity' ? path.micSource : path.receiverSource;
			supplied.set(id, source.includes(`${key} 本地参数库`) ? '参数库' : '图纸');
		}
	}
	for (const [id, value] of Object.entries(keep)) {
		if (id === 'sensitivity')
			$('units').value = unit;
		$(id).value = value;
		supplied.set(id, saved.get(id));
	}
	for (const [id, value] of Object.entries(prior))$(id).value = value;
	$('gbw').value = (input.gbwHz ?? 0) / 1e6;
	for (const [i, stage] of input.stages.entries()) {
		addStage(stage);
		const b = path.blocks[i + 1];
		const row = $('stages').lastElementChild;
		row.dataset.identity = blockKey(b);
		row.dataset.caption = ` · ${b.label} ${b.model} · ${b.kind}`;
		row.dataset.passive = String(b.kind === 'RC 低通');
	}
	applied = path;
	editedChain = false;
	origin = '网表';
	$('partsArea').open = false;
	show('actionNote', `已应用 ${path.end} · ${path.blocks.length} 级，校准已清空。${restored ? `已恢复 ${restored} 项手填器件参数。` : ''}请核对 ADC、噪声与摆幅。`);
	silent = isSilent;
	refresh();
}
$('route').onchange = () => {
	previewPath();
	show('actionNote', '仅预览，应用后替换各级参数并清空旧校准。保留手填咪头、ADC 设置、输出上限和同图页匹配的运放参数。');
	refresh();
};
$('applyRoute').onclick = applyRoute;
$('forgetAmps').onclick = () => {
	overrides.clear();
	show('actionNote', '已清除记忆。当前数值未变，再次应用将使用图纸或参数库中的器件参数。');
};
function clearAnalysis() {
	analysis = undefined;
	applied = undefined;
	editedChain = false;
	$('routes').hidden = true;
	$('route').replaceChildren();
	$('pathDetails').replaceChildren();
	show('actionNote', '');
	show('scanMessage', '');
}
$('readParts').onclick = async () => {
	const token = ++pageToken;
	if (typeof eda === 'undefined')
		return show('scanMessage', '浏览器预览可手填参数。请在嘉立创原理图页读取。');
	$('readParts').disabled = true;
	show('scanMessage', '正在分析当前原理图的跨页网表…');
	try {
		const library = libraryInput.value.trim() ? JSON.parse(libraryInput.value) : {};
		const before = await globalThis.eda.dmt_SelectControl.getCurrentDocumentInfo();
		const list = await getSchematicComponents();
		let result;
		let reason = '';
		try {
			result = await analyzeSchematic({ library });
		}
		catch (e) {
			reason = `网表分析未完成，已回退到本页器件。${e.message}`;
		}
		const after = await globalThis.eda.dmt_SelectControl.getCurrentDocumentInfo();
		if (token !== pageToken)
			return;
		if (before?.uuid !== after?.uuid || before?.parentProjectUuid !== after?.parentProjectUuid)
			throw new Error('图页已切换，请重新读取');
		if (applied || editedChain)
			origin = '沿用上次参数';
		const scope = JSON.stringify([before?.parentProjectUuid, before?.uuid]);
		if (scope !== sheetKey)
			overrides.clear();
		sheetKey = scope;
		clearAnalysis();
		populate(list);
		analysis = result ?? { paths: [], warnings: [reason] };
		show('scanMessage', [(result ? `整张原理图 ${result.componentCount} 件 · ${result.paths.length} 条候选路径` : `仅本页 ${list.length} 件`), ...analysis.warnings.slice(0, 3)].join(' · '));
		if (analysis.paths.length) {
			$('routes').hidden = false;
			analysis.paths.forEach((p, i) => $('route').append(new Option(`${p.end}  ·  ×${fmt(p.gain)}  ·  ${p.blocks.length} 级`, String(i))));
			$('route').onchange();
			$('partsArea').open = false;
			if (analysis.paths.length === 1 && analysis.paths[0].microphone && origin === '演示' && !supplied.size && !editedChain && !$('blank').value && !$('refMv').value)
				applyRoute();
		}
		refresh();
	}
	catch (e) {
		if (token === pageToken)
			show('scanMessage', e instanceof SyntaxError ? '本地参数库 JSON 格式无效，已保留原参数。' : `读取失败，保留原参数。${e.message}`);
	}
	finally {
		if (token === pageToken)
			$('readParts').disabled = false;
	}
};
function defaults() {
	for (const el of fields) {
		if (el.tagName === 'SELECT')
			el.selectedIndex = 0;
		else el.value = el.defaultValue;
	}
	$('stages').replaceChildren();
}
function renderProfile(input) {
	overrides.clear();
	clearAnalysis();
	supplied.clear();
	origin = '本地方案';
	for (const [k, id] of Object.entries(mapping)) {
		if (id in required && input[k] !== undefined)
			supplied.set(id, '方案');
	}
	defaults();
	for (const [k, el] of Object.entries(mapping)) {
		if (input[k] !== undefined)
			$(el).value = input[k];
	}
	$('gbw').value = (input.gbwHz ?? 0) / 1e6;
	const tableText = pairs => pairs.map(pair => pair.join(', ')).join('\n');
	if (input.spectrum === 'custom')
		$('bands').value = tableText(input.bands);
	if (input.micResponse)
		$('response').value = tableText(input.micResponse);
	for (const stage of input.stages ?? [])
		addStage(stage);
	setLevel(input.splDb ?? 'off');
}
function applyProfile(p) {
	const calibrationOnly = p?.version === 2 && 'calibration' in p;
	const base = calibrationOnly ? readInput() : {};
	if (calibrationOnly) {
		delete base.measuredNoiseMv;
		delete base.referenceMv;
		delete base.referenceSplDb;
	}
	const input = resolveProfile(base, p);
	prepare(input)(input.splDb);
	if (input.splDb !== null && (input.splDb > 140 || Math.abs(Math.round(input.splDb * 10) - input.splDb * 10) > 1e-8))
		throw new Error('面板声级支持 0～140 dB，步进 0.1 dB');
	if (calibrationOnly) {
		$('blank').value = input.measuredNoiseMv ?? '';
		$('refSpl').value = input.referenceSplDb ?? '';
		$('refMv').value = input.referenceMv ?? '';
		refresh();
	}
	else {
		renderProfile(input);
	}
	$('json').value = '';
	show('profileStatus', calibrationOnly ? '已替换校准数据，请核对测量条件。' : '已载入本地方案，增益与阻值按数值保存。');
}
function profileText() {
	if (!currentInput)
		throw new Error('请先修正面板参数');
	return JSON.stringify({ version: 2, input: currentInput }, null, 2);
}
$('makeApi').onclick = () => {
	if (currentInput)
		show('api', `await eda.sys_MessageBus.rpcCallPublic('noise-level-simulator.v2.3.2', ${JSON.stringify({ method: 'simulate', input: currentInput }, null, 2)}, 5000)`);
};
$('export').onclick = () => {
	try {
		$('json').value = profileText();
		$('json').select();
		show('profileStatus', '已选中当前方案，复制后请妥善保管。');
	}
	catch (error) {
		show('profileStatus', error.message);
	}
};
$('saveFile').onclick = () => {
	try {
		const link = document.createElement('a');
		link.href = URL.createObjectURL(new Blob([profileText()], { type: 'application/json' }));
		link.download = 'noise-profile.json';
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 2000);
		show('profileStatus', '已请求保存当前方案。若客户端拦截，请点生成配置并复制保存。');
	}
	catch (error) {
		show('profileStatus', error.message);
	}
};
let fileToken = 0;
$('pick').onclick = () => $('localFile').click();
$('localFile').onchange = async () => {
	const file = $('localFile').files[0];
	if (!file)
		return;
	const token = ++fileToken;
	$('localFile').value = '';
	$('json').value = '';
	try {
		if (file.size > 256 * 1024)
			throw new Error('文件请控制在 256 KB 以内');
		const data = await file.text();
		if (token === fileToken) {
			$('json').value = data;
			show('profileStatus', '已读取本地文件，核对内容后请点应用配置。');
		}
	}
	catch (error) {
		if (token === fileToken)
			show('profileStatus', error.message);
	}
};
$('json').oninput = () => {
	fileToken++;
	show('profileStatus', '');
};
$('load').onclick = () => {
	try {
		const data = $('json').value.trim();
		if (data.length > 256 * 1024)
			throw new Error('配置内容过长');
		applyProfile(JSON.parse(data));
	}
	catch (error) {
		show('profileStatus', error instanceof SyntaxError ? '请核对 JSON 格式。' : error.message);
	}
};
$('clearCal').onclick = () => {
	clearCal();
	fileToken++;
	$('json').value = '';
	show('profileStatus', '');
	refresh();
};
$('add').onclick = () => {
	editedChain = true;
	addStage();
	clearCal();
	refresh();
};
document.addEventListener('input', (e) => {
	const el = e.target;
	if (el.closest('#guide'))
		return;
	if (el.closest('#stages details') || el.type === 'file' || !el.matches('input,select,#bands,#response'))
		return;
	rememberStage(el);
	if (Object.hasOwn(required, el.id))
		supplied.set(el.id, '手填');
	if (el.closest('#params') && !el.closest('#calibration')) {
		if (origin === '演示')
			origin = '手填';
		if (el.closest('#stages') || ['gain', 'topology', 'rf', 'rg', 'hp', 'lp', 'q', 'outputMode', 'en', 'current', 'req', 'ng', 'gbw'].includes(el.id))
			editedChain = true;
	}
	if (el.id === 'spl')
		silent = false;
	if (el.id === 'units') {
		const v = num('sensitivity');
		if (Number.isFinite(v))
			$('sensitivity').value = Number(($('units').value === 'mV/Pa' ? 1000 * 10 ** (v / 20) : 20 * Math.log10(v / 1000)).toPrecision(8));
	}
	if (el.closest('#params') && !el.closest('#calibration') && !['units', 'spectrum', 'weighting', 'minHz', 'maxHz', 'frequency', 'crest', 'bands', 'response', 'osr', 'digitalLp', 'counts'].includes(el.id))
		clearCal();
	refresh();
});
document.querySelectorAll('[data-spl]').forEach(b => b.onclick = () => setLevel(b.dataset.spl));
$('plot').onclick = (e) => {
	const point = new DOMPoint(e.clientX, e.clientY).matrixTransform($('plot').getScreenCTM().inverse());
	setLevel(Math.round((point.x - 42) / 3.6 * 10) / 10);
};
features = panelTools(() => currentInput, (input) => {
	const example = $('example').selectedIndex;
	$('reset').click();
	$('example').selectedIndex = example;
	renderProfile(input);
	origin = '通用示例';
	for (const id of supplied.keys())supplied.set(id, '示例');
	refresh();
});
$('reset').onclick = () => {
	features.reset();
	overrides.clear();
	fileToken++;
	pageToken++;
	clearAnalysis();
	origin = '演示';
	libraryInput.value = '';
	supplied.clear();
	defaults();
	refs.clear();
	$('refs').replaceChildren();
	$('parts').replaceChildren();
	$('partsArea').hidden = true;
	$('readParts').disabled = false;
	show('count', '');
	show('source', '读取图页后，选择 Rf 和 Rg 可计算单级增益。');
	$('json').value = '';
	$('localFile').value = '';
	for (const el of document.querySelectorAll('details'))
		el.open = false;
	show('profileStatus', '');
	setLevel(60);
};
refresh();
